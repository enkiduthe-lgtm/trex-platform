import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { RequestUser } from '../auth/auth.types';
import { SaveMarketplaceConnectionDto } from './dto/save-marketplace-connection.dto';

const providers = ['HEPSIBURADA', 'N11'] as const;
type Provider = (typeof providers)[number];
type ConnectionRow = {
  provider: Provider;
  environment: 'sandbox' | 'production' | null;
  credentials_ciphertext: string | null;
  credential_fields: string[];
  connection_status: ConnectionStatus;
  connection_checked_at: Date | null;
  connection_http_status: number | null;
  updated_at: Date;
};
type ConnectionStatus = 'NOT_TESTED' | 'CONNECTED' | 'INVALID_CREDENTIALS' | 'RATE_LIMITED' | 'PROVIDER_ERROR' | 'REQUEST_REJECTED' | 'TIMEOUT';

const requiredFields: Record<Provider, string[]> = {
  HEPSIBURADA: ['merchantId', 'username', 'password'],
  N11: ['apiKey', 'apiSecret'],
};
const allowedFields: Record<Provider, string[]> = {
  HEPSIBURADA: ['merchantId', 'username', 'password', 'userAgent', 'integratorServiceKey', 'clientId', 'clientSecret'],
  N11: ['apiKey', 'apiSecret'],
};

@Injectable()
export class MarketplaceConnectionsService {
  constructor(private readonly db: DatabaseService, private readonly config: ConfigService) {}

  private key() {
    const encoded = this.config.get<string>('MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY');
    if (!encoded) throw new ServiceUnavailableException('Pazaryeri kimlik bilgileri için güvenli şifreleme anahtarı yapılandırılmamış.');
    const key = /^[a-f0-9]{64}$/i.test(encoded)
      ? Buffer.from(encoded, 'hex')
      : /^[A-Za-z0-9+/]{43}=$/.test(encoded)
        ? Buffer.from(encoded, 'base64')
        : Buffer.alloc(0);
    if (key.length !== 32) throw new ServiceUnavailableException('Pazaryeri şifreleme anahtarı geçersiz biçimde yapılandırılmış.');
    return key;
  }

  private encrypt(provider: Provider, value: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    cipher.setAAD(Buffer.from(`trex.marketplace:${provider}:v1`));
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${body.toString('base64url')}`;
  }

  private decrypt(provider: Provider, value: string) {
    const [version, iv, tag, body] = value.split('.');
    if (version !== 'v1' || !iv || !tag || body === undefined) throw new ServiceUnavailableException('Pazaryeri kimlik bilgileri çözümlenemedi.');
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key(), Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(`trex.marketplace:${provider}:v1`));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      throw new ServiceUnavailableException('Pazaryeri kimlik bilgileri çözümlenemedi. Şifreleme anahtarını değiştirmeyin.');
    }
  }

  private validate(provider: Provider, dto: SaveMarketplaceConnectionDto) {
    if (!dto.credentials || typeof dto.credentials !== 'object' || Array.isArray(dto.credentials)) {
      throw new BadRequestException('Mağaza kimlik bilgileri geçersiz.');
    }
    const credentials: Record<string, string> = {};
    for (const [field, value] of Object.entries(dto.credentials)) {
      if (!allowedFields[provider].includes(field)) throw new BadRequestException('Bu mağaza için tanınmayan bir kimlik alanı gönderildi.');
      if (typeof value !== 'string' || value.length > 1000 || !value.trim()) throw new BadRequestException('Kimlik alanları boş olamaz ve 1000 karakteri aşamaz.');
      credentials[field] = value;
    }
    for (const field of requiredFields[provider]) {
      if (!credentials[field]) throw new BadRequestException('Bu mağaza için gerekli kimlik alanları eksik.');
    }
    return credentials;
  }

  private async audit(client: PoolClient, user: RequestUser, action: string, provider: Provider, metadata: Record<string, unknown>) {
    await client.query(
      'INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',
      [user.id, action, 'marketplace_connection', provider, JSON.stringify(metadata)],
    );
  }

  async list() {
    const rows = (await this.db.query<ConnectionRow>(
      'SELECT provider,environment,credentials_ciphertext,credential_fields,connection_status,connection_checked_at,connection_http_status,updated_at FROM marketplace_connections ORDER BY provider',
    )).rows;
    return providers.map((provider) => {
      const row = rows.find((item) => item.provider === provider);
      const configured = Boolean(row?.credentials_ciphertext);
      return {
        provider,
        status: configured
          ? row?.connection_status && row.connection_status !== 'NOT_TESTED' ? row.connection_status : 'CREDENTIALS_SAVED_UNVERIFIED'
          : 'NOT_CONFIGURED',
        environment: row?.environment ?? null,
        configuredFields: configured ? row?.credential_fields ?? [] : [],
        updatedAt: configured ? row?.updated_at ?? null : null,
        checkedAt: configured ? row?.connection_checked_at ?? null : null,
        httpStatus: configured ? row?.connection_http_status ?? null : null,
        connected: configured && row?.connection_status === 'CONNECTED',
      };
    });
  }

  async save(provider: string, dto: SaveMarketplaceConnectionDto, user: RequestUser) {
    if (!providers.includes(provider as Provider)) throw new BadRequestException('Pazaryeri sağlayıcısı desteklenmiyor.');
    const selected = provider as Provider;
    if (selected === 'N11' && dto.environment !== 'production') throw new BadRequestException('n11 için şu anda yalnızca canlı API ortamı destekleniyor.');
    const credentials = this.validate(selected, dto);
    const ciphertext = this.encrypt(selected, JSON.stringify(credentials));
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO marketplace_connections(provider,environment,credentials_ciphertext,credential_fields,configured_by,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,now(),now())
         ON CONFLICT(provider) DO UPDATE SET environment=EXCLUDED.environment,credentials_ciphertext=EXCLUDED.credentials_ciphertext,
           credential_fields=EXCLUDED.credential_fields,configured_by=EXCLUDED.configured_by,connection_status='NOT_TESTED',
           connection_checked_at=NULL,connection_http_status=NULL,updated_at=now()`,
        [selected, dto.environment, ciphertext, Object.keys(credentials).sort(), user.id],
      );
      await this.audit(client, user, 'marketplace.credentials.saved', selected, {
        environment: dto.environment,
        fields: Object.keys(credentials).sort(),
        secretsIncluded: true,
        connectionVerified: false,
      });
    });
    return {
      provider: selected,
      status: 'CREDENTIALS_SAVED_UNVERIFIED',
      environment: dto.environment,
      configuredFields: Object.keys(credentials).sort(),
      checkedAt: null,
      httpStatus: null,
      connected: false,
    };
  }

  private statusForHttp(status: number): ConnectionStatus {
    if (status >= 200 && status < 300) return 'CONNECTED';
    if (status === 401 || status === 403) return 'INVALID_CREDENTIALS';
    if (status === 429) return 'RATE_LIMITED';
    if (status >= 500) return 'PROVIDER_ERROR';
    return 'REQUEST_REJECTED';
  }

  async getConnection(provider: string) {
    if (!providers.includes(provider as Provider)) throw new BadRequestException('Pazaryeri sağlayıcısı desteklenmiyor.');
    const selected = provider as Provider;
    const row = (await this.db.query<Pick<ConnectionRow, 'environment' | 'credentials_ciphertext'>>(
      'SELECT environment,credentials_ciphertext FROM marketplace_connections WHERE provider=$1', [selected],
    )).rows[0];
    if (!row?.credentials_ciphertext || !row.environment) throw new BadRequestException('Önce mağazanın API bilgilerini kaydedin.');
    const credentials = JSON.parse(this.decrypt(selected, row.credentials_ciphertext)) as Record<string, string>;
    const accountKey = createHash('sha256').update(selected === 'HEPSIBURADA' ? credentials.merchantId.trim().toLowerCase() : credentials.apiKey.trim()).digest('hex');
    const revision = createHash('sha256').update(row.credentials_ciphertext).digest('hex');
    return { provider: selected, environment: row.environment, ciphertext: row.credentials_ciphertext, credentials, accountKey, revision };
  }

  private async fetchProducts(connection: Awaited<ReturnType<MarketplaceConnectionsService['getConnection']>>, page: number, size: number, sku?: string) {
    const signal = AbortSignal.timeout(8000);
    if (!sku || connection.provider !== 'HEPSIBURADA' || connection.environment !== 'sandbox') {
      return this.fetchProductPage(connection,page,size,signal,sku);
    }
    // SIT catalog pagination has no merchant-SKU filter. Inspect the returned rows for an exact match.
    for (let catalogPage=0;;catalogPage++) {
      const result=await this.fetchProductPage(connection,catalogPage,100,signal);
      const products=result.products.filter(product=>product.sku===sku);
      if (result.status!=='CONNECTED' || products.length || !result.hasNext) return {...result,products,hasNext:false};
    }
  }

  private async fetchProductPage(connection: Awaited<ReturnType<MarketplaceConnectionsService['getConnection']>>, page: number, size: number, signal: AbortSignal, sku?: string, listing=false) {
    const {provider, environment, credentials} = connection;
    const hb = provider === 'HEPSIBURADA';
    const testCatalog = hb && environment === 'sandbox' && !listing;
    const headers: Record<string, string> = { Accept: 'application/json' };
    let url: URL;
    if (hb) {
      const merchantId=credentials.merchantId.trim();
      if (testCatalog) {
        url=new URL('https://mpop-sit.hepsiburada.com/product/api/products/products-by-merchant-and-status');
        url.search=new URLSearchParams({merchantId,productStatus:'MATCHED',version:'1',page:String(page),size:String(size)}).toString();
      } else {
        url=new URL(`https://listing-external${environment==='sandbox'?'-sit':''}.hepsiburada.com/listings/merchantid/${encodeURIComponent(merchantId)}`);
        url.searchParams.set('limit',String(size));
        url.searchParams.set('offset',String(page*size));
        if (sku) url.searchParams.set('merchantSkuList',sku);
      }
      headers.Authorization = 'Basic ' + Buffer.from(`${credentials.username.trim()}:${credentials.password}`).toString('base64');
      headers['User-Agent'] = credentials.userAgent?.trim() || 'TREX-Admin/1.0 marketplace-connection-check';
    } else {
      url = new URL('https://api.n11.com/ms/product-query');
      url.searchParams.set('page', String(page));
      url.searchParams.set('size', String(size));
      if (sku) url.searchParams.set('stockCode', sku);
      headers.appKey = credentials.apiKey.trim();
      headers.appSecret = credentials.apiSecret.trim();
    }
    try {
      const response = await fetch(url, {headers, redirect: 'manual', signal});
      const httpStatus = response.status;
      if (!response.ok) {
        await response.body?.cancel();
        return {status: this.statusForHttp(httpStatus), httpStatus, products: [], hasNext: false};
      }
      const data: unknown = await response.json();
      const body = data && typeof data === 'object' ? data as Record<string, unknown> : {};
      const rows = testCatalog ? body.data : hb ? body.listings ?? body.Listings ?? data : body.content;
      if (!Array.isArray(rows) || (testCatalog && body.success===false)) return {status: 'PROVIDER_ERROR' as const, httpStatus, products: [], hasNext: false};
      const products = rows.flatMap((value: unknown) => {
        if (!value || typeof value !== 'object') return [];
        const row = value as Record<string, unknown>;
        const code = hb ? row.merchantSku ?? row.MerchantSku : row.stockCode;
        if (typeof code !== 'string' || !code.trim() || code.length > 200) return [];
        const id = hb ? row.hepsiburadaSku ?? row.HepsiburadaSku ?? row.hbSku : row.n11ProductId ?? row.id;
        const name = hb ? row.productName ?? row.ProductName : row.title;
        const barcode = row.barcode ?? row.Barcode;
        const stock=row.availableStock??row.AvailableStock,price=row.price??row.Price;
        const storeListing=hb&&!testCatalog?{
          stock:typeof stock==='number'&&Number.isSafeInteger(stock)&&stock>=0?stock:null,
          price:typeof price==='number'&&Number.isFinite(price)&&price>=0?price:null,
        }:undefined;
        return [{sku: code.trim(), externalId: typeof id === 'string' || typeof id === 'number' ? String(id).slice(0,200) : null,
          name: typeof name === 'string' ? name.slice(0,300) : code.trim(), barcode: typeof barcode === 'string' ? barcode : null,
          ...(storeListing?{storeListing}:{})}];
      });
      const count = hb && !testCatalog ? body.totalCount ?? body.TotalCount : body.totalElements;
      return {status: 'CONNECTED' as const, httpStatus, products, hasNext: typeof count === 'number' ? (page + 1) * size < count : rows.length >= size};
    } catch (error) {
      return {status: error instanceof Error && error.name === 'TimeoutError' ? 'TIMEOUT' as const : 'PROVIDER_ERROR' as const,
        httpStatus: null, products: [], hasNext: false};
    }
  }

  private requireProducts(result: Awaited<ReturnType<MarketplaceConnectionsService['fetchProducts']>>, environment: string) {
    if (result.status === 'CONNECTED') return;
    const reasons: Record<Exclude<ConnectionStatus, 'CONNECTED'>, string> = {
      INVALID_CREDENTIALS: 'Mağaza erişimi reddetti. API bilgilerini, ortamı ve Hepsiburada için Developer Username alanını kontrol edin.',
      RATE_LIMITED: 'Mağaza istek sınırına ulaştı. Biraz sonra tekrar deneyin.',
      PROVIDER_ERROR: 'Mağazadan geçerli ürün listesi alınamadı.',
      REQUEST_REJECTED: 'Mağaza ürün sorgusunu kabul etmedi.',
      TIMEOUT: 'Mağaza zamanında yanıt vermedi.',
      NOT_TESTED: 'Bağlantı doğrulanamadı.',
    };
    const details = [environment === 'sandbox' ? 'test' : 'canlı', result.httpStatus ? `HTTP ${result.httpStatus}` : null].filter(Boolean).join(' · ');
    throw new ServiceUnavailableException(`${reasons[result.status]} (${details})`);
  }

  async catalog(provider: string, page: number, sku?: string, listing=false) {
    if (page < 0 || page > 100000) throw new BadRequestException('Sayfa numarası geçersiz.');
    const connection = await this.getConnection(provider);
    const lookup = typeof sku === 'string' ? sku.trim() : undefined;
    if (sku !== undefined && (!lookup || lookup.length > 200)) throw new BadRequestException('Geçerli bir satıcı stok kodu girin.');
    if(listing&&connection.provider!=='HEPSIBURADA')throw new BadRequestException('Listeleme yalnız Hepsiburada için kullanılabilir.');
    const result = listing ? await this.fetchProductPage(connection,page,50,AbortSignal.timeout(8000),lookup,true) : await this.fetchProducts(connection, page, 50, lookup);
    this.requireProducts(result, connection.environment);
    const storeProducts = lookup ? result.products.filter(product => product.sku === lookup) : result.products;
    const [products, matches] = await Promise.all([
      this.db.query<{id:string;name:string;sku:string;barcode:string|null;available_quantity:number|null}>(`SELECT p.id,p.name,p.sku,p.barcode,
          (i.physical_quantity-i.reserved_quantity)::int AS available_quantity FROM products p
        LEFT JOIN inventory i ON i.product_id=p.id AND i.warehouse_id=(
          SELECT id FROM warehouses WHERE is_active=true ORDER BY (code='GENEL_STOK') DESC,name,id LIMIT 1
        ) WHERE p.status='ACTIVE' ORDER BY p.name,p.id`),
      this.db.query<{external_sku:string;product_id:string}>(`SELECT external_sku,product_id FROM marketplace_product_matches
        WHERE provider=$1 AND environment=$2 AND account_key=$3 AND external_sku = ANY($4::text[])`,
        [connection.provider, connection.environment, connection.accountKey, storeProducts.map(product => product.sku)]),
    ]);
    return { environment: connection.environment, revision: connection.revision, products: storeProducts, hasNext: result.hasNext,
      localProducts: products.rows, matches: Object.fromEntries(matches.rows.map(row => [row.external_sku,row.product_id])) };
  }

  async listMatches(provider: string, page: number) {
    if (page < 0 || page > 100000) throw new BadRequestException('Sayfa numarası geçersiz.');
    const connection = await this.getConnection(provider);
    const pageSize = 50;
    const { rows } = await this.db.query<{sku: string; productId: string; name: string; localSku: string; status: string}>(
      `SELECT m.external_sku AS sku, p.id AS "productId", p.name, p.sku AS "localSku", p.status
        FROM marketplace_product_matches m JOIN products p ON p.id=m.product_id
        WHERE m.provider=$1 AND m.environment=$2 AND m.account_key=$3
        ORDER BY m.external_sku LIMIT $4 OFFSET $5`,
      [connection.provider, connection.environment, connection.accountKey, pageSize + 1, page * pageSize],
    );
    return {environment: connection.environment, revision: connection.revision, matches: rows.slice(0,pageSize), hasNext: rows.length > pageSize};
  }

  async saveMatch(provider: string, sku: string, productId: string, revision: string, user: RequestUser, listing=false, previousProductId?:string) {
    const connection = await this.getConnection(provider);
    if (revision !== connection.revision) throw new ConflictException('Mağaza ayarları değişti. Ürün listesini yeniden yükleyin.');
    const result = listing&&connection.provider==='HEPSIBURADA' ? await this.fetchProductPage(connection,0,50,AbortSignal.timeout(8000),sku,true) : await this.fetchProducts(connection, 0, 50, sku);
    this.requireProducts(result, connection.environment);
    const candidates=result.products.filter(product=>product.sku===sku);
    if(candidates.length>1)throw new ConflictException('Mağazada bu stok kodu birden fazla ürün için kullanılıyor. Eşleştirme yapılmadı.');
    const external=candidates[0];
    if (!external) throw new BadRequestException('Bu stok kodu seçili mağazanın ürün listesinde bulunamadı.');
    return this.db.transaction(async client => {
      await this.assertCurrentConnection(client, connection);
      const product = await client.query("SELECT 1 FROM products WHERE id=$1 AND status='ACTIVE' FOR SHARE", [productId]);
      if (!product.rowCount) throw new BadRequestException('Aktif TREX ürünü bulunamadı.');
      const args=[connection.provider,connection.environment,connection.accountKey,external.sku,productId];
      const saved=previousProductId
        ? await client.query(`UPDATE marketplace_product_matches SET product_id=$5,updated_at=now()
            WHERE provider=$1 AND environment=$2 AND account_key=$3 AND external_sku=$4 AND product_id=$6`,[...args,previousProductId])
        : await client.query(`INSERT INTO marketplace_product_matches(provider,environment,account_key,external_sku,product_id)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(provider,environment,account_key,external_sku) DO NOTHING`,args);
      if(saved.rowCount!==1)throw new ConflictException('Eşleştirme başka bir oturumda değişti. Listeyi yenileyip tekrar kontrol edin.');
      await this.audit(client, user, 'marketplace.product.matched', connection.provider,
        { environment: connection.environment, sku: external.sku, productId,previousProductId:previousProductId??null });
      return {sku: external.sku, productId};
    });
  }

  private async assertCurrentConnection(client: PoolClient, connection: Awaited<ReturnType<MarketplaceConnectionsService['getConnection']>>) {
    const current = await client.query(
      'SELECT 1 FROM marketplace_connections WHERE provider=$1 AND credentials_ciphertext=$2 FOR UPDATE',
      [connection.provider, connection.ciphertext],
    );
    if (!current.rowCount) throw new ConflictException('Mağaza ayarları değişti. Ürün listesini yeniden yükleyin.');
  }

  async removeMatch(provider: string, sku: string, productId: string, revision: string, user: RequestUser) {
    const connection = await this.getConnection(provider);
    if (revision !== connection.revision) throw new ConflictException('Mağaza ayarları değişti. Ürün listesini yeniden yükleyin.');
    await this.db.transaction(async client => {
      await this.assertCurrentConnection(client, connection);
      const deleted = await client.query(`DELETE FROM marketplace_product_matches
        WHERE provider=$1 AND environment=$2 AND account_key=$3 AND external_sku=$4 AND product_id=$5`,
        [connection.provider, connection.environment, connection.accountKey, sku, productId]);
      if (!deleted.rowCount) throw new ConflictException('Bu eşleştirme değişmiş veya kaldırılmış. Listeyi yenileyin.');
      await this.audit(client, user, 'marketplace.product.unmatched', connection.provider,
        {environment: connection.environment, sku, productId});
    });
    return {sku};
  }

  async check(provider: string, user: RequestUser) {
    const connection = await this.getConnection(provider);
    const selected = connection.provider;
    const result = await this.fetchProducts(connection, 0, 1);

    const checkedAt = new Date();
    await this.db.transaction(async (client) => {
      await client.query(
        'UPDATE marketplace_connections SET connection_status=$2,connection_checked_at=$3,connection_http_status=$4,updated_at=now() WHERE provider=$1 AND credentials_ciphertext=$5',
        [selected, result.status, checkedAt, result.httpStatus, connection.ciphertext],
      );
      await this.audit(client, user, 'marketplace.connection.checked', selected, {
        environment: connection.environment,
        result: result.status,
        httpStatus: result.httpStatus,
        readOnly: true,
        orderPayloadStored: false,
      });
    });
    return {
      provider: selected,
      status: result.status,
      environment: connection.environment,
      checkedAt,
      httpStatus: result.httpStatus,
      connected: result.status === 'CONNECTED',
      readOnly: true,
    };
  }

  async remove(provider: string, user: RequestUser) {
    if (!providers.includes(provider as Provider)) throw new BadRequestException('Pazaryeri sağlayıcısı desteklenmiyor.');
    const selected = provider as Provider;
    await this.db.transaction(async (client) => {
      await client.query(
        "UPDATE marketplace_connections SET credentials_ciphertext=NULL,credential_fields='{}',environment=NULL,connection_status='NOT_TESTED',connection_checked_at=NULL,connection_http_status=NULL,configured_by=$2,updated_at=now() WHERE provider=$1",
        [selected, user.id],
      );
      await this.audit(client, user, 'marketplace.credentials.removed', selected, { credentialsRemoved: true });
    });
    return { provider: selected, status: 'NOT_CONFIGURED', connected: false };
  }

  async credentialsForProvider(provider: Provider) {
    const row = (await this.db.query<Pick<ConnectionRow, 'credentials_ciphertext'>>(
      'SELECT credentials_ciphertext FROM marketplace_connections WHERE provider=$1',
      [provider],
    )).rows[0];
    if (!row?.credentials_ciphertext) return null;
    try {
      return JSON.parse(this.decrypt(provider, row.credentials_ciphertext)) as Record<string, string>;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('Pazaryeri kimlik bilgileri çözümlenemedi.');
    }
  }
}
