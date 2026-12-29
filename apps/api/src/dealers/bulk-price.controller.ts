import {BadRequestException,Body,ConflictException,Controller,Get,Param,ParseUUIDPipe,Patch,Post,Req,UseGuards} from '@nestjs/common';
import {IsIn,IsInt,IsUUID,Matches,Max,Min} from 'class-validator';
import type {RequestUser} from '../auth/auth.types';
import {JwtAuthGuard} from '../auth/jwt-auth.guard';
import {RequireRoles} from '../auth/roles.decorator';
import {Roles} from '../auth/roles';
import {RolesGuard} from '../auth/roles.guard';
import {DatabaseService} from '../database/database.service';
import {checkPriceAccess} from './bulk-price';
import {moneyPattern,unitCents} from './share-calculator';

class BulkDto{
  @IsUUID() productId!:string;
  @IsIn(['TIER','QUOTE']) kind!:'TIER'|'QUOTE';
  @IsInt() @Min(2) @Max(100000) quantity!:number;
  @Matches(moneyPattern) amount!:string;
  @IsInt() @Min(1) @Max(365) days!:number;
}
type Signed={user:RequestUser};

@Controller('admin/prices/dealer-bulk/:dealer')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN,Roles.ADMIN)
export class BulkPriceController{
  constructor(private readonly db:DatabaseService){}
  @Get()
  list(@Req() req:Signed,@Param('dealer',ParseUUIDPipe) dealer:string){
    return this.db.transaction(async client=>{
      await checkPriceAccess(client,req.user,'VIEW');
      return (await client.query(`SELECT b.id,b.decision,p.name,b.kind,b.quantity,b.amount,b.expires_at
        FROM dealer_bulk_prices b JOIN products p ON p.id=b.product_id
        WHERE b.dealer_id=$1 AND b.withdrawn_at IS NULL AND b.used_order_id IS NULL
        AND b.expires_at>now() ORDER BY p.name,b.quantity`,[dealer])).rows;
    });
  }
  @Post()
  create(@Req() req:Signed,@Param('dealer',ParseUUIDPipe) dealer:string,@Body() dto:BulkDto){
    return this.db.transaction(async client=>{
      await checkPriceAccess(client,req.user,'CREATE');
      const cents=unitCents(dto.amount);
      if(!cents)throw new BadRequestException('Birim fiyat sıfır olamaz.');
      const {rows:[base]}=await client.query(`SELECT pp.amount FROM dealers d
        JOIN product_prices pp ON pp.dealer_level_id=d.dealer_level_id
        JOIN products p ON p.id=pp.product_id AND p.status='ACTIVE'
        WHERE d.id=$1 AND d.status='ACTIVE' AND d.archived_at IS NULL AND pp.product_id=$2
        AND pp.scope='DEALER_LEVEL' AND pp.currency='TRY' AND pp.pack_size=1
        AND pp.starts_at<=now() AND (pp.ends_at IS NULL OR pp.ends_at>now())
        ORDER BY pp.starts_at DESC,pp.id DESC LIMIT 1 FOR UPDATE OF d`,[dealer,dto.productId]);
      if(!base||cents>=Math.round(Number(base.amount)*100))throw new ConflictException('Aktif üründe bayi tekli alış fiyatından düşük bir tutar girin.');
      const {rows:[saved]}=await client.query(`INSERT INTO dealer_bulk_prices(dealer_id,product_id,kind,quantity,amount,expires_at,created_by)
        SELECT $1,$2,$3,$4,$5,now()+make_interval(days=>$6),$7 WHERE NOT EXISTS (
          SELECT 1 FROM dealer_bulk_prices WHERE dealer_id=$1 AND product_id=$2 AND kind=$3 AND quantity=$4
          AND used_order_id IS NULL AND withdrawn_at IS NULL AND decision IS DISTINCT FROM 'DECLINED' AND expires_at>now()) RETURNING id`,
        [dealer,dto.productId,dto.kind,dto.quantity,dto.amount.replace(',','.'),dto.days,req.user.id]);
      if(!saved)throw new ConflictException('Aynı adette açık fiyat var. Önce mevcut kaydı geri çekin.');
      return saved;
    });
  }
  @Patch(':id/withdraw')
  withdraw(@Req() req:Signed,@Param('dealer',ParseUUIDPipe) dealer:string,@Param('id',ParseUUIDPipe) id:string){
    return this.db.transaction(async client=>{
      await checkPriceAccess(client,req.user,'EDIT');
      const {rows:[saved]}=await client.query(`UPDATE dealer_bulk_prices SET withdrawn_at=now(),withdrawn_by=$3
        WHERE dealer_id=$1 AND id=$2 AND decision IS DISTINCT FROM 'DECLINED' AND withdrawn_at IS NULL AND used_order_id IS NULL RETURNING id`,[dealer,id,req.user.id]);
      if(!saved)throw new ConflictException('Teklif kullanılmış veya geri çekilmiş.');
      return saved;
    });
  }
}
