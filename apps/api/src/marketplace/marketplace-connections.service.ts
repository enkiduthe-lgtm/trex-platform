import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'crypto';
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

  private async checkHepsiburada(environment: 'sandbox' | 'production', credentials: Record<string, string>) {
    const host = environment === 'sandbox' ? 'mpop-sit.hepsiburada.com' : 'mpop.hepsiburada.com';
    const url = new URL(`https://${host}/product/api/products/products-by-merchant-and-status`);
    url.searchParams.set('merchantId', credentials.merchantId);
    url.searchParams.set('productStatus', 'WAITING');
    url.searchParams.set('version', '1');
    url.searchParams.set('page', '0');
    url.searchParams.set('size', '1');
    const authorization = Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64');
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Basic ${authorization}`,
        Accept: 'application/json',
        'User-Agent': credentials.userAgent || 'TREX-Admin/1.0 marketplace-connection-check',
      },
    });
    const result = { status: this.statusForHttp(response.status), httpStatus: response.status };
    await response.body?.cancel();
    return result;
  }

  private xml(value: string) {
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
  }

  private async checkN11(environment: 'sandbox' | 'production', credentials: Record<string, string>) {
    if (environment !== 'production') throw new BadRequestException('n11 için bu bağlantı kontrolünde yalnızca canlı API adresi destekleniyor.');
    const wsdlResponse = await fetch('https://api.n11.com/ws/OrderService.wsdl', {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { Accept: 'text/xml, application/xml' },
    });
    if (!wsdlResponse.ok) return { status: this.statusForHttp(wsdlResponse.status), httpStatus: wsdlResponse.status };
    const wsdl = await wsdlResponse.text();
    const serviceAddress = wsdl.match(/<(?:\w+:)?address\b[^>]*\blocation=["']([^"']+)["'][^>]*\/?\s*>/i)?.[1];
    if (!serviceAddress) return { status: 'PROVIDER_ERROR' as const, httpStatus: wsdlResponse.status };
    const bindingOperations = [...wsdl.matchAll(/<(?:\w+:)?operation\b(?=[^>]*\bname=["']DetailedOrderList["'])[^>]*>([\s\S]*?)<\/(?:\w+:)?operation\s*>/gi)];
    const soapAction = bindingOperations
      .map((operation) => operation[1].match(/<(?:\w+:)?operation\b[^>]*\bsoapAction=["']([^"']*)["']/i)?.[1])
      .find((action) => action !== undefined) ?? '';
    let endpoint: URL;
    try { endpoint = new URL(serviceAddress); } catch { return { status: 'PROVIDER_ERROR' as const, httpStatus: wsdlResponse.status }; }
    if (endpoint.protocol !== 'https:' || endpoint.hostname !== 'api.n11.com' || !endpoint.pathname.startsWith('/ws/')) {
      return { status: 'PROVIDER_ERROR' as const, httpStatus: wsdlResponse.status };
    }
    const impossibleOrderNumber = `TREX-CONNECTION-CHECK-${randomUUID()}`;
    const body = `<?xml version="1.0" encoding="UTF-8"?>
      <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sch="http://www.n11.com/ws/schemas">
        <soapenv:Header/><soapenv:Body><sch:DetailedOrderListRequest>
          <auth><appKey>${this.xml(credentials.apiKey)}</appKey><appSecret>${this.xml(credentials.apiSecret)}</appSecret></auth>
          <searchData><productId></productId><status></status><buyerName></buyerName><orderNumber>${impossibleOrderNumber}</orderNumber><productSellerCode></productSellerCode><recipient></recipient></searchData>
          <pagingData><currentPage>0</currentPage><pageSize>1</pageSize></pagingData>
        </sch:DetailedOrderListRequest></soapenv:Body>
      </soapenv:Envelope>`;
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${soapAction}"`, Accept: 'text/xml' },
      body,
    });
    const responseBody = await response.text();
    if (!response.ok) return { status: this.statusForHttp(response.status), httpStatus: response.status };
    const result = responseBody.match(/<(?:[\w.-]+:)?result\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?result\s*>/i)?.[1];
    const operationStatus = result?.match(/<(?:[\w.-]+:)?status\b[^>]*>\s*([^<\s]+)\s*</i)?.[1];
    return { status: operationStatus?.toLowerCase() === 'success' ? 'CONNECTED' as const : 'REQUEST_REJECTED' as const, httpStatus: response.status };
  }

  async check(provider: string, user: RequestUser) {
    if (!providers.includes(provider as Provider)) throw new BadRequestException('Pazaryeri sağlayıcısı desteklenmiyor.');
    const selected = provider as Provider;
    const row = (await this.db.query<Pick<ConnectionRow, 'environment' | 'credentials_ciphertext'>>(
      'SELECT environment,credentials_ciphertext FROM marketplace_connections WHERE provider=$1', [selected],
    )).rows[0];
    if (!row?.credentials_ciphertext || !row.environment) throw new BadRequestException('Önce mağaza API kimlik bilgilerini kaydedin.');

    let result: { status: ConnectionStatus; httpStatus: number | null };
    try {
      const credentials = JSON.parse(this.decrypt(selected, row.credentials_ciphertext)) as Record<string, string>;
      result = selected === 'HEPSIBURADA'
        ? await this.checkHepsiburada(row.environment, credentials)
        : await this.checkN11(row.environment, credentials);
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) throw error;
      result = { status: error instanceof Error && error.name === 'TimeoutError' ? 'TIMEOUT' : 'PROVIDER_ERROR', httpStatus: null };
    }

    const checkedAt = new Date();
    await this.db.transaction(async (client) => {
      await client.query(
        'UPDATE marketplace_connections SET connection_status=$2,connection_checked_at=$3,connection_http_status=$4,updated_at=now() WHERE provider=$1',
        [selected, result.status, checkedAt, result.httpStatus],
      );
      await this.audit(client, user, 'marketplace.connection.checked', selected, {
        environment: row.environment,
        result: result.status,
        httpStatus: result.httpStatus,
        readOnly: true,
        orderPayloadStored: false,
      });
    });
    return {
      provider: selected,
      status: result.status,
      environment: row.environment,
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
