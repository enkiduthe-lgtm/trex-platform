import {Body,ConflictException,Controller,Get,Header,NotFoundException,Param,ParseUUIDPipe,Post,Req,UseGuards} from '@nestjs/common';
import {IsBoolean} from 'class-validator';
import type {PoolClient} from 'pg';
import {DatabaseService} from '../database/database.service';
import {JwtAuthGuard} from '../auth/jwt-auth.guard';
import {RequireRoles} from '../auth/roles.decorator';
import {Roles} from '../auth/roles';
import {RolesGuard} from '../auth/roles.guard';
import type {RequestUser} from '../auth/auth.types';
import {codFee,formatCents} from '../orders/order-pricing';
import {ownDealer,requireActiveBranch} from './dealer-network';

class SwitchStore { @IsBoolean() enabled!:boolean; }
type Signed={user:RequestUser};

export async function activeStore(client:PoolClient,token:string,lock=false) {
  const {rows:[store]}=await client.query<{dealer_id:string;code:string}>(`SELECT s.dealer_id,d.code
    FROM dealer_storefronts s JOIN dealers d ON d.id=s.dealer_id
    JOIN dealer_user_accounts a ON a.dealer_id=d.id AND a.user_id=s.owner_id
    JOIN users u ON u.id=s.owner_id AND u.is_active AND u.role='DEALER'
    WHERE s.token=$1 AND s.enabled AND d.status='ACTIVE' AND d.archived_at IS NULL
    AND EXISTS (SELECT 1 FROM legal_acceptances la JOIN legal_documents l ON la.document_id=l.id
      WHERE la.user_id=u.id AND l.code='bayilik-sozlesmesi' AND l.is_active AND l.published_at IS NOT NULL)
    ${lock?'FOR SHARE OF s,d':''}`,[token]);
  if(!store) throw new NotFoundException('Bu mağaza bağlantısı kullanımda değil.');
  await requireActiveBranch(client,store.dealer_id);
  return store;
}

const listing=`SELECT p.id,p.name,p.sku,price.amount::text AS amount
 FROM products p JOIN LATERAL (
   SELECT pp.amount,pp.currency FROM product_prices pp WHERE pp.product_id=p.id AND pp.pack_size=1
    AND pp.starts_at<=now() AND (pp.ends_at IS NULL OR pp.ends_at>now())
    AND ((pp.scope='CHANNEL' AND pp.channel='PUBLIC_WEB') OR pp.scope='GLOBAL')
   ORDER BY CASE WHEN pp.scope='CHANNEL' THEN 0 ELSE 1 END,pp.starts_at DESC,pp.created_at DESC,pp.id DESC LIMIT 1
 ) price ON price.amount>0 AND price.currency='TRY'
 WHERE p.status='ACTIVE' ORDER BY p.name,p.id`;

@Controller('dealer-portal/shop')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.DEALER)
export class ShopController {
  constructor(private readonly db:DatabaseService){}
  @Post()
  toggle(@Req() req:Signed,@Body() dto:SwitchStore){
    return this.db.transaction(async c=>{
      const {id}=await ownDealer(c,req.user,dto.enabled);
      if(dto.enabled)await requireActiveBranch(c,id);
      if(dto.enabled)await c.query(`INSERT INTO dealer_storefronts(dealer_id,owner_id) VALUES($1,$2)
        ON CONFLICT(dealer_id) DO UPDATE SET token=gen_random_uuid(),enabled=true,updated_at=now(),owner_id=$2
        WHERE NOT dealer_storefronts.enabled`,[id,req.user.id]);
      else await c.query('UPDATE dealer_storefronts SET enabled=false,updated_at=now() WHERE dealer_id=$1',[id]);
      await c.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,'dealer',$3)`,
        [req.user.id,dto.enabled?'dealer.shop.open':'dealer.shop.close',id]);
      return {enabled:dto.enabled};
    });
  }
  @Get()
  info(@Req() req:Signed){
    return this.db.transaction(async c=>{
      const {id,accepted}=await ownDealer(c,req.user);
      const {rows:[stats]}=await c.query(`SELECT (SELECT token FROM dealer_storefronts WHERE dealer_id=$1 AND enabled) AS token,
        (SELECT COALESCE(sum(visits),0) FROM dealer_store_visits WHERE dealer_id=$1) AS visits,
        count(*)::int AS orders,count(*) FILTER(WHERE o.status='DELIVERED')::int AS delivered
        FROM orders o JOIN checkout_sessions cs ON cs.id=o.checkout_id WHERE cs.referral_dealer_id=$1 AND o.archived_at IS NULL`,[id]);
      const sales=await c.query(`SELECT o.order_number,o.status,o.created_at FROM orders o JOIN checkout_sessions cs ON cs.id=o.checkout_id
        WHERE cs.referral_dealer_id=$1 AND o.archived_at IS NULL ORDER BY o.created_at DESC,o.id LIMIT 25`,[id]);
      return {...stats,accepted,sales:sales.rows,products:stats.token?(await c.query(listing)).rows:[]};
    });
  }
}

@Controller('shops')
export class StorefrontController {
  constructor(private readonly db:DatabaseService){}
  @Get(':token') @Header('Cache-Control','no-store')
  catalog(@Param('token',ParseUUIDPipe) token:string){
    return this.db.transaction(async c=>{
      const store=await activeStore(c,token);
      const products=await c.query(listing);
      const legal=await c.query(`SELECT code,version,title,body FROM legal_documents
        WHERE is_active AND published_at IS NOT NULL AND code<>'bayilik-sozlesmesi' ORDER BY code`);
      const warehouse=await c.query(`SELECT id FROM warehouses WHERE is_active
        ORDER BY CASE WHEN code='GENEL_STOK' THEN 0 ELSE 1 END, name,id LIMIT 1`);
      if(!warehouse.rows[0])throw new ConflictException('Teslimat şu an kullanılamıyor.');
      return {code:store.code,products:products.rows,legal:legal.rows,warehouse:warehouse.rows[0].id,
        cod:formatCents(codFee('COD_CASH')),card:process.env.PAYMENT_PROVIDER==='paytr'};
    });
  }
  @Post(':token/visit')
  async visit(@Param('token',ParseUUIDPipe) token:string){
    await this.db.query(`INSERT INTO dealer_store_visits(dealer_id)
      SELECT dealer_id FROM dealer_storefronts WHERE token=$1 AND enabled
      ON CONFLICT(dealer_id,day) DO UPDATE SET visits=dealer_store_visits.visits+1`,[token]);
    return {ok:true};
  }
}
