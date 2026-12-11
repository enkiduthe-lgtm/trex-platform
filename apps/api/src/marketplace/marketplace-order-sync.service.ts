import { BadRequestException, ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { MarketplaceConnectionsService } from './marketplace-connections.service';
import { getMarketplaceOrderPage, prepareN11OrderLine, type OrderLine } from './marketplace-order-provider';

import { importMarketplaceOrders } from './marketplace-order-import';

type Connection = Awaited<ReturnType<MarketplaceConnectionsService['getConnection']>>;
type Source = 'MANUAL' | 'AUTOMATIC';
type RunStatus = 'SUCCEEDED' | 'PARTIAL' | 'FAILED';

const providers = ['HEPSIBURADA','N11'];
const storeFilter = 'provider=$1 AND environment=$2 AND account_key=$3';
const MAX_PAGES = 20;
const storeKey = (connection:Connection) => [connection.provider,connection.environment,connection.accountKey];

@Injectable()
export class MarketplaceOrderSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketplaceOrderSyncService.name);
  private timer?: NodeJS.Timeout;
  private checking = false;

  constructor(private readonly db:DatabaseService, private readonly connections:MarketplaceConnectionsService) {}

  onModuleInit() {
    this.timer = setInterval(()=>void this.runScheduled(),60_000);
    this.timer.unref();
  }

  onModuleDestroy() { if(this.timer)clearInterval(this.timer); }

  async n11Label(packageNumber:string, pdf?:Buffer) {
    if (!/^[0-9]{15}$/.test(packageNumber)) throw new BadRequestException('15 haneli n11 kargo kampanya kodu gerekli.');
    if (pdf && (pdf.length>2*1024*1024 || pdf.subarray(0,5).toString()!=='%PDF-' ||
      !pdf.subarray(-1024).includes(Buffer.from('%%EOF')))) {
      throw new BadRequestException('2 MB sınırında geçerli bir PDF dosyası gerekli.');
    }
    const connection=await this.connections.getConnection('N11');
    return this.db.transaction(async client=>{
      await this.assertCurrentStore(client,connection);
      const key=[...storeKey(connection),packageNumber];
      const match=await client.query(`SELECT 1 FROM marketplace_order_inbox WHERE ${storeFilter} AND (package_number=$4 OR carrier_barcode=$4) LIMIT 1`,key);
      if (!match.rowCount || connection.environment!=='production') throw new BadRequestException('Kampanya kodu bu mağazanın çekilmiş paketleriyle eşleşmedi.');
      if (pdf) {
        await client.query("INSERT INTO marketplace_n11_labels(account_key,package_number,pdf) VALUES($1,$2,$3) ON CONFLICT(account_key,package_number) DO UPDATE SET pdf=EXCLUDED.pdf,uploaded_at=now()",[connection.accountKey,packageNumber,pdf]);
        return {saved:true};
      }
      const {rows:[label]}=await client.query<{pdf:Buffer}>('SELECT pdf FROM marketplace_n11_labels WHERE account_key=$1 AND package_number=$2',[connection.accountKey,packageNumber]);
      return {pdf: label?.pdf.toString('base64') ?? null};
    });
  }

  async history(provider:string,before?:string){
    if(before!==undefined&&(!/^[1-9][0-9]{0,18}$/.test(before)||BigInt(before)>9223372036854775807n)){
      throw new BadRequestException('Geçersiz işlem geçmişi sayfası.');
    }
    const connection=await this.connections.getConnection(provider);
    return this.db.transaction(async client=>{
      await this.assertCurrentStore(client,connection);
      const key=storeKey(connection);
      if(before&&!(await client.query('SELECT id FROM marketplace_order_sync_runs WHERE '+storeFilter+' AND id=$4',[...key,before])).rowCount){
        throw new ConflictException('Mağaza işlem geçmişi değişti. Ekranı yenileyin.');
      }
      const {rows}=await client.query<{id:string}>(`SELECT id::text,source,operation,status,imported_count,message,finished_at
        FROM marketplace_order_sync_runs WHERE ${storeFilter} AND ($4::bigint IS NULL OR marketplace_order_sync_runs.id<$4)
        ORDER BY marketplace_order_sync_runs.id DESC LIMIT 21`,[...key,before??null]);
      const history=rows.slice(0,20);
      return {history,next:rows.length>20?history[19].id:null};
    });
  }

  async list(provider:string,page:number,search?:unknown,match?:unknown) {
    if(!Number.isSafeInteger(page)||page<0||page>10000)throw new BadRequestException('Geçersiz sayfa.');
    if(search!==undefined&&typeof search!=='string')throw new BadRequestException('Geçersiz arama.');
    const query=search?.trim()??'';
    if(query.length>200)throw new BadRequestException('Arama en fazla 200 karakter olabilir.');
    if(match!==undefined&&match!=='needs-match'&&match!=='matched')throw new BadRequestException('Geçersiz eşleşme filtresi.');
    const connection=await this.connections.getConnection(provider);
    const key=storeKey(connection);
    const pageSize=25;
    return this.db.transaction(async client=>{
      await this.assertCurrentStore(client,connection);
      const [settings,orders,history]=await Promise.all([
        client.query('SELECT interval_minutes,last_attempt_at,last_success_at FROM marketplace_order_sync_settings WHERE '+storeFilter,key),
        client.query<{order_number:string}>(`WITH selected AS (
          SELECT inbox.order_number,max(inbox.ordered_at) AS ordered_at
          FROM marketplace_order_inbox inbox
          LEFT JOIN marketplace_product_matches candidate
            ON candidate.provider=inbox.provider AND candidate.environment=inbox.environment
              AND candidate.account_key=inbox.account_key AND candidate.external_sku=inbox.sku
          LEFT JOIN products product ON product.id=candidate.product_id
          WHERE inbox.provider=$1 AND inbox.environment=$2 AND inbox.account_key=$3
          GROUP BY inbox.order_number
          HAVING ($4='' OR bool_or(strpos(lower(inbox.order_number),lower($4))>0
            OR strpos(lower(coalesce(inbox.package_number,'')),lower($4))>0
            OR strpos(lower(coalesce(inbox.tracking_code,'')),lower($4))>0
            OR strpos(lower(coalesce(inbox.carrier_barcode,'')),lower($4))>0
            OR strpos(lower(coalesce(inbox.sku,'')),lower($4))>0))
            AND ($7::text IS NULL OR bool_or(product.status IS DISTINCT FROM 'ACTIVE')=($7='needs-match'))
          ORDER BY max(inbox.ordered_at) DESC NULLS LAST,inbox.order_number DESC
          LIMIT $5 OFFSET $6
        ) SELECT i.*,p.name AS matched_product,p.status AS matched_product_status,t.order_id AS trex_order_id
          FROM selected JOIN marketplace_order_inbox i ON i.order_number=selected.order_number
            AND i.provider=$1 AND i.environment=$2 AND i.account_key=$3
          LEFT JOIN marketplace_product_matches m
            ON m.provider=i.provider AND m.environment=i.environment AND m.account_key=i.account_key AND m.external_sku=i.sku
          LEFT JOIN marketplace_trex_orders t ON i.environment='production' AND t.provider=i.provider
            AND t.account_key=i.account_key AND t.external_order_number=i.order_number
          LEFT JOIN products p ON p.id=m.product_id
          ORDER BY selected.ordered_at DESC NULLS LAST,i.order_number DESC,i.package_number NULLS LAST,i.external_id`,
          [...key,query,pageSize+1,page*pageSize,match??null]),
        client.query('SELECT id,source,operation,status,imported_count,message,finished_at FROM marketplace_order_sync_runs WHERE '+storeFilter+' ORDER BY id DESC LIMIT 20',key),
      ]);
      const orderNumbers=[...new Set(orders.rows.map(row=>row.order_number))];
      const overflowOrder=orderNumbers[pageSize];
      return {environment:connection.environment,settings:settings.rows[0]??{interval_minutes:0,last_attempt_at:null,last_success_at:null},
        orders:orders.rows.filter(row=>row.order_number!==overflowOrder),hasNext:overflowOrder!==undefined,history:history.rows};
    });
  }

  async settings(provider:string,minutes:number) {
    if(![0,5,15,30,60].includes(minutes))throw new BadRequestException('Geçersiz kontrol aralığı.');
    const connection=await this.connections.getConnection(provider);
    return this.db.transaction(async client=>{
      await this.assertCurrentStore(client,connection);
      await client.query(`INSERT INTO marketplace_order_sync_settings(provider,environment,account_key,interval_minutes)
        VALUES($1,$2,$3,$4) ON CONFLICT(provider,environment,account_key)
        DO UPDATE SET interval_minutes=EXCLUDED.interval_minutes`,[...storeKey(connection),minutes]);
      return {interval_minutes:minutes};
    });
  }

  async sync(provider:string) { return this.run(await this.connections.getConnection(provider),'MANUAL'); }

  async prepare(provider:string,externalId:string) {
    if(provider!=='N11'||!/^[A-Za-z0-9-]{1,100}:[0-9]{1,15}$/.test(externalId)){
      throw new BadRequestException('Onaylanacak n11 sipariş kalemi geçerli değil.');
    }
    const connection=await this.connections.getConnection(provider);
    const key=storeKey(connection),lineId=Number(externalId.split(':')[1]);
    const lease='trex.marketplace.orders.'+connection.provider, owner=randomUUID();
    return this.db.transaction(async client=>{
      await this.assertCurrentStore(client,connection);
      const claimed=await client.query(`INSERT INTO background_job_leases(name,owner_token,lease_until)
        VALUES($1,$2,clock_timestamp()+interval '60 seconds') ON CONFLICT(name) DO UPDATE
        SET owner_token=EXCLUDED.owner_token,lease_until=EXCLUDED.lease_until
        WHERE background_job_leases.lease_until<=clock_timestamp() RETURNING owner_token`,[lease,owner]);
      if(!claimed.rowCount)throw new ConflictException('Bu mağazanın sipariş kontrolü sürüyor.');
      const {rows:[row]}=await client.query<{remote_status:string|null}>(`SELECT remote_status FROM marketplace_order_inbox
        WHERE ${storeFilter} AND external_id=$4 FOR UPDATE`,[...key,externalId]);
      if(!row||row.remote_status!=='Created')throw new ConflictException('Yalnızca n11’de yeni görünen sipariş kalemleri onaylanabilir. Önce siparişleri çekin.');
      let message:string|null=null;
      try { await prepareN11OrderLine(connection,lineId); }
      catch(error){
        if(!(error instanceof ServiceUnavailableException))throw error;
        message=error.message;
      }
      if(message) {
        await client.query('UPDATE marketplace_order_inbox SET remote_status=NULL WHERE '+storeFilter+' AND external_id=$4',[...key,externalId]);
      } else {
        await client.query("UPDATE marketplace_order_inbox SET remote_status='Picking' WHERE "+storeFilter+' AND external_id=$4',[...key,externalId]);
      }
      const {rows:[run]}=await client.query(`INSERT INTO marketplace_order_sync_runs(provider,environment,account_key,source,operation,status,imported_count,message)
        VALUES($1,$2,$3,'MANUAL','PREPARE',$4,$5,$6) RETURNING id,source,operation,status,imported_count,message,finished_at`,
      [...key,message?'FAILED':'SUCCEEDED',message?0:1,message]);
      await client.query('DELETE FROM background_job_leases WHERE name=$1 AND owner_token=$2',[lease,owner]);
      return run;
    });
  }

  private async runScheduled() {
    if(this.checking)return;
    this.checking=true;
    try {
      for(const provider of providers){
        const active=(await this.db.query('SELECT 1 FROM marketplace_order_sync_settings WHERE provider=$1 AND interval_minutes>0 LIMIT 1',[provider])).rowCount;
        if(!active)continue;
        const connection=await this.connections.getConnection(provider).catch(()=>null);
        if(connection)await this.run(connection,'AUTOMATIC');
      }
    }catch{ this.logger.warn('Otomatik pazaryeri sipariş kontrolü tamamlanamadı.'); }
    finally{ this.checking=false; }
  }

  private async assertCurrentStore(client:PoolClient,connection:Connection) {
    if(!(await client.query(`SELECT 1 FROM marketplace_connections
      WHERE provider=$1 AND environment=$2 AND credentials_ciphertext=$3 FOR SHARE`,
    [connection.provider,connection.environment,connection.ciphertext])).rowCount){
      throw new ConflictException('Mağaza ayarları değişti. Ekranı yeniden yükleyin.');
    }
  }

  private async run(connection:Connection,source:Source) {
    const key=storeKey(connection), lease='trex.marketplace.orders.'+connection.provider, owner=randomUUID();
    const claimed=await this.db.query(`INSERT INTO background_job_leases(name,owner_token,lease_until)
      VALUES($1,$2,clock_timestamp()+interval '60 seconds') ON CONFLICT(name) DO UPDATE
      SET owner_token=EXCLUDED.owner_token,lease_until=EXCLUDED.lease_until
      WHERE background_job_leases.lease_until<=clock_timestamp() RETURNING owner_token`,[lease,owner]);
    if(!claimed.rowCount){
      if(source==='AUTOMATIC')return null;
      throw new ConflictException('Bu mağazanın sipariş kontrolü sürüyor.');
    }

    try {
      const due=await this.db.transaction(async client=>{
        await this.assertCurrentStore(client,connection);
        if(source==='MANUAL'){
          await client.query(`INSERT INTO marketplace_order_sync_settings(provider,environment,account_key)
            VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,key);
        }
        return (await client.query(`UPDATE marketplace_order_sync_settings SET last_attempt_at=now()
          WHERE `+storeFilter+` AND ($4='MANUAL' OR (interval_minutes>0 AND
            (last_attempt_at IS NULL OR last_attempt_at+make_interval(mins=>interval_minutes)<=now()))) RETURNING provider`,[...key,source])).rowCount;
      });
      if(!due)return null;
      const batch=await this.pull(connection);
      return await this.db.transaction(async client=>{
        await this.assertCurrentStore(client,connection);
        if(!(await client.query('SELECT 1 FROM background_job_leases WHERE name=$1 AND owner_token=$2 AND lease_until>clock_timestamp() FOR UPDATE',[lease,owner])).rowCount){
          throw new ConflictException('Kontrol süresi doldu. Siparişleri yeniden çekin.');
        }
        if(batch.lines.length) {
          await client.query(`INSERT INTO marketplace_order_inbox(provider,environment,account_key,
              external_id,order_number,package_number,remote_status,ordered_at,sku,product_name,quantity,tracking_code,carrier_barcode)
            SELECT $1,$2,$3,external_id,order_number,package_number,remote_status,ordered_at,sku,product_name,quantity,tracking_code,carrier_barcode
            FROM jsonb_to_recordset($4::jsonb) AS lines(external_id text,order_number text,package_number text,remote_status text,
              ordered_at timestamptz,sku text,product_name text,quantity integer,tracking_code text,carrier_barcode text)
            ON CONFLICT(provider,environment,account_key,external_id) DO UPDATE SET
              order_number=EXCLUDED.order_number,package_number=EXCLUDED.package_number,remote_status=EXCLUDED.remote_status,
              ordered_at=EXCLUDED.ordered_at,sku=EXCLUDED.sku,product_name=EXCLUDED.product_name,quantity=EXCLUDED.quantity,
              tracking_code=EXCLUDED.tracking_code,carrier_barcode=EXCLUDED.carrier_barcode,received_at=now()`,[...key,JSON.stringify(batch.lines.map(({delivery,unit_cents,line_cents,...line})=>line))]);
        }
        const imported=connection.environment==='production' && batch.status==='SUCCEEDED'
          ? await importMarketplaceOrders(client,connection.provider,connection.accountKey,batch.lines) : null;
        const summary=imported?`${imported.created} TREX siparişi oluşturuldu · ${imported.pending} mağaza siparişi inceleme bekliyor.`:batch.message;
        const {rows:[result]}=await client.query(`INSERT INTO marketplace_order_sync_runs(provider,environment,account_key,source,status,imported_count,message)
          VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,source,status,imported_count,message,finished_at`,
        [...key,source,batch.status,batch.lines.length,summary]);
        if(batch.status==='SUCCEEDED'){
          await client.query('UPDATE marketplace_order_sync_settings SET last_success_at=now() WHERE '+storeFilter,key);
        }
        return result;
      });
    }finally{
      await this.db.query('DELETE FROM background_job_leases WHERE name=$1 AND owner_token=$2',[lease,owner]).catch(()=>this.logger.warn('Pazaryeri sipariş kontrolü kilidi bırakılamadı.'));
    }
  }

  private async pull(connection:Connection):Promise<{lines:OrderLine[];status:RunStatus;message:string|null}> {
    const rows=new Map<string,OrderLine>();
    const signal=AbortSignal.timeout(20_000);
    let rejected=0;
    try {
      for(let page=0;page<MAX_PAGES;page++){
        const result=await getMarketplaceOrderPage(connection,page,signal);
        for(const line of result.lines)rows.set(line.external_id,line);
        rejected+=result.rejected;
        if(!result.hasNext){
          return {lines:[...rows.values()],status:rejected?'PARTIAL':'SUCCEEDED',
            message:rejected?rejected+' kayıt tanınan sipariş biçiminde dönmedi.':null};
        }
      }
      return {lines:[...rows.values()],status:'PARTIAL',message:'İlk 20 sayfa alındı. Mağaza daha fazla kayıt bildirdi.'};
    }catch(error){
      return {lines:[...rows.values()],status:rows.size?'PARTIAL':'FAILED',
        message:error instanceof ServiceUnavailableException?error.message:'Mağaza sipariş yanıtı doğrulanamadı.'};
    }
  }
}
