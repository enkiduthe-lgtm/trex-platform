import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { IsBoolean, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { MarketplaceConnectionsService } from './marketplace-connections.service';

type Store=Awaited<ReturnType<MarketplaceConnectionsService['getConnection']>>;
type Result='QUEUED'|'SUCCEEDED'|'FAILED'|'UNKNOWN';
type Run={id:string;external_sku:string;status:Result|'SENDING'|'REVIEWED';task_id:string|null;quantity:number|null;list_price:string|null;sale_price:string|null;detail:string|null;created_at:string};
type Target={external_sku:string;product_id:string;name:string;quantity:number|null};

export class N11ListingUpdateDto {
  @IsString() @Length(1,200) sku!:string;
  @IsOptional() @IsBoolean() syncStock?:boolean;
  @IsOptional() @IsInt() @Min(0) expectedQuantity?:number;
  @IsOptional() @IsNumber({maxDecimalPlaces:2}) @Min(0.01) @Max(9999999999.99) salePrice?:number;
  @IsOptional() @IsNumber({maxDecimalPlaces:2}) @Min(0.01) @Max(9999999999.99) listPrice?:number;
}

const targetQuery=`SELECT m.external_sku,p.id AS product_id,p.name,
  i.physical_quantity-i.reserved_quantity AS quantity
  FROM marketplace_product_matches m JOIN products p ON p.id=m.product_id AND p.status='ACTIVE'
  LEFT JOIN inventory i ON i.product_id=p.id AND i.warehouse_id=(
    SELECT id FROM warehouses WHERE is_active=true ORDER BY (code='GENEL_STOK') DESC,name,id LIMIT 1
  )
  WHERE m.provider='N11' AND m.environment='production' AND m.account_key=$1`;
const cols='id,external_sku,status,task_id,quantity,list_price,sale_price,detail,created_at';

@Injectable()
export class N11ListingSyncService {
  constructor(private readonly db:DatabaseService,private readonly connections:MarketplaceConnectionsService) {}

  private async assertStore(client:PoolClient,store:Store) {
    const current=await client.query("SELECT 1 FROM marketplace_connections WHERE provider='N11' AND environment='production' AND credentials_ciphertext=$1 FOR SHARE",[store.ciphertext]);
    if(!current.rowCount)throw new ConflictException('n11 bağlantısı değişti. Ekranı yenileyin.');
  }

  async list() {
    const store=await this.connections.getConnection('N11');
    return this.db.transaction(async client=>{
      await this.assertStore(client,store);
      await client.query("UPDATE n11_listing_sync_runs SET status='UNKNOWN',detail='Mağaza yanıtı kaydedilemedi. Satıcı panelinden kontrol edin.',updated_at=now() WHERE account_key=$1 AND status='SENDING' AND created_at<now()-interval '1 minute'",[store.accountKey]);
      const targets=await client.query<Target>(targetQuery+' ORDER BY p.name,m.external_sku',[store.accountKey]);
      const history=await client.query<Run>('SELECT '+cols+' FROM n11_listing_sync_runs WHERE account_key=$1 ORDER BY created_at DESC,id DESC LIMIT 30',[store.accountKey]);
      return {targets:targets.rows,history:history.rows};
    });
  }

  async send(dto:N11ListingUpdateDto,actorId:string) {
    const sale=dto.salePrice,list=dto.listPrice;
    if((sale==null)!==(list==null)||sale!=null&&list!=null&&list<sale||(!dto.syncStock&&sale==null)){
      throw new BadRequestException('Stok eşitlemeyi veya geçerli liste ve satış fiyatlarını seçin.');
    }
    const store=await this.connections.getConnection('N11');
    const sku=dto.sku.trim();
    const row=await this.db.transaction(async client=>{
      await this.assertStore(client,store);
      const {rows:[target]}=await client.query<Target>(targetQuery+' AND m.external_sku=$2 FOR SHARE OF m,p',[store.accountKey,sku]);
      if(!target)throw new NotFoundException('Etkin bir TREX ürünüyle eşleşen n11 SKU’su bulunamadı.');
      if(dto.syncStock&&target.quantity===null)throw new ConflictException('Bu ürün için sevk deposunda stok kaydı bulunamadı.');
      if(dto.syncStock&&target.quantity!==dto.expectedQuantity)throw new ConflictException('Stok değişti. Güncel miktarı yükleyip yeniden seçin.');
      const saved=await client.query<Run>(`INSERT INTO n11_listing_sync_runs(account_key,external_sku,product_id,quantity,list_price,sale_price,status,requested_by)
        VALUES($1,$2,$3,$4,$5,$6,'SENDING',$7) ON CONFLICT DO NOTHING RETURNING `+cols,
      [store.accountKey,sku,target.product_id,dto.syncStock?target.quantity:null,list??null,sale??null,actorId]);
      if(!saved.rowCount)throw new ConflictException('Bu SKU için sonuç bekleyen işlem var. Önce işlem geçmişini kontrol edin.');
      return saved.rows[0];
    });
    const body={payload:{integrator:'TREX',skus:[{stockCode:sku,
      ...(row.quantity===null?{}:{quantity:row.quantity}),...(sale==null?{}:{listPrice:list,salePrice:sale,currencyType:'TL'})}]}};
    const response=await this.call(store,'price-stock-update',body);
    const taskId=String(response.data?.id??'');
    const accepted=response.data?.status==='IN_QUEUE'&&/^[0-9]{1,15}$/.test(taskId);
    return this.finish(row.id,store,accepted?'QUEUED':response.state==='UNKNOWN'?'UNKNOWN':
      response.data?.status==='REJECT'||response.state==='FAILED'?'FAILED':'UNKNOWN',
    accepted?taskId:null,response.detail??(accepted?null:'n11 işleme alma sonucunu doğrulamadı.'));
  }

  async check(id:string) {
    const store=await this.connections.getConnection('N11');
    const {rows:[run]}=await this.db.query<Run>('SELECT '+cols+' FROM n11_listing_sync_runs WHERE id=$1 AND account_key=$2',[id,store.accountKey]);
    if(!run)throw new NotFoundException('n11 işlemi bulunamadı.');
    if(run.status!=='QUEUED'||!run.task_id)return run;
    const response=await this.call(store,'details',{taskId:Number(run.task_id),pageable:{page:0,size:10}});
    if(response.state)return run;
    const data=response.data, lines=data?.skus?.content;
    if(data?.taskId!=null&&String(data.taskId)!==run.task_id)throw new ConflictException('n11 farklı bir işlem numarası döndürdü.');
    if(data?.status==='IN_QUEUE')return run;
    const result=Array.isArray(lines)?lines.find((row:{itemCode?:unknown})=>row?.itemCode===run.external_sku):null;
    const success=data?.status==='PROCESSED'&&result?.status==='SUCCESS';
    const failed=data?.status==='REJECT'||data?.status==='PROCESSED'&&result?.status==='FAIL';
    const status=success?'SUCCEEDED':failed?'FAILED':'UNKNOWN';
    return this.finish(run.id,store,status,run.task_id,success?null:failed?'n11 SKU değişikliğini reddetti.':'n11 SKU sonucunu doğrulamadı.');
  }

  async confirmReview(id:string,actorId:string) {
    const store=await this.connections.getConnection('N11');
    return this.db.transaction(async client=>{
      await this.assertStore(client,store);
      const updated=await client.query(`UPDATE n11_listing_sync_runs SET status='REVIEWED',detail='Müdür, mağaza kaydını kontrol etti.',updated_at=now()
        WHERE id=$1 AND account_key=$2 AND status='UNKNOWN' RETURNING id`,[id,store.accountKey]);
      if(!updated.rowCount)throw new ConflictException('Kontrol bekleyen n11 işlemi bulunamadı.');
      await client.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,'marketplace.n11_listing.reviewed','marketplace_listing_run',$2)",[actorId,id]);
      return {id};
    });
  }

  private async finish(id:string,store:Store,status:Result,taskId:string|null,detail:string|null) {
    const {rows:[result]}=await this.db.query<Run>(`UPDATE n11_listing_sync_runs SET status=$3,task_id=$4,detail=$5,updated_at=now()
      WHERE id=$1 AND account_key=$2 AND status IN ('SENDING','QUEUED','UNKNOWN') RETURNING `+cols,
    [id,store.accountKey,status,taskId,detail]);
    if(result)return result;
    return (await this.db.query<Run>('SELECT '+cols+' FROM n11_listing_sync_runs WHERE id=$1 AND account_key=$2',[id,store.accountKey])).rows[0];
  }

  private async call(store:Store,operation:'price-stock-update'|'details',body:unknown) {
    const path=operation==='details'?'task-details/page-query':'tasks/price-stock-update';
    try {
      const response=await fetch('https://api.n11.com/ms/product/'+path,{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
        headers:{appKey:store.credentials.apiKey.trim(),appSecret:store.credentials.apiSecret.trim(),'Content-Type':'application/json'},
        body:JSON.stringify(body),
      });
      if(!response.ok){
        await response.body?.cancel().catch(()=>{});
        return {state:response.status>=500?'UNKNOWN':'FAILED',detail:'n11 HTTP '+response.status};
      }
      return {data:await response.json()};
    }catch{
      return {state:'UNKNOWN',detail:'n11 yanıtı alınamadı. Mağaza işlem geçmişini kontrol edin.'};
    }
  }
}
