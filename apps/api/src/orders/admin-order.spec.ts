import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdminOrderService } from './admin-order.service';
import { CreateAdminOrderDto } from './dto/create-admin-order.dto';
import { OrdersController } from './orders.controller';
import { RolesGuard } from '../auth/roles.guard';

const dto = { salesChannel:'RETAIL',warehouseId:'f61db1b6-5bd6-4c68-9564-e063d34e1f68',recipientName:'Test',contactEmail:'test@example.com',phone:'05000000000',city:'İstanbul',district:'Test',addressLine:'Test address',paymentMethod:'TRANSFER',items:[{productId:'d91db1b6-5bd6-4c68-9564-e063d34e1f68',quantity:2}] };
describe('Administrator order input and access', () => {
  it('accepts a complete order', async () => {
    expect(await validate(plainToInstance(CreateAdminOrderDto,dto))).toHaveLength(0);
  });
  it.each([0,-1,1.5,100001])('rejects invalid quantity %s',async quantity => {
    expect((await validate(plainToInstance(CreateAdminOrderDto,{...dto,items:[{...dto.items[0],quantity}]}))).length).toBeGreaterThan(0);
  });
  it('does not permit forged paid status or unknown price fields',async () => {
    expect((await validate(plainToInstance(CreateAdminOrderDto,{...dto,status:'PAID',items:[{...dto.items[0],unitAmount:0}]}),{whitelist:true,forbidNonWhitelisted:true})).length).toBeGreaterThan(0);
  });
  it.each(['ADMIN','SUPER_ADMIN'])('allows %s to create orders',async role => {
    const guard = new RolesGuard(new Reflector());
    const context:any = { getHandler:()=>OrdersController.prototype.create,getClass:()=>OrdersController,switchToHttp:()=>({getRequest:()=>({user:{role}})}) };
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
  it.each(['WAREHOUSE','FINANCE','DEALER','CUSTOMER',undefined])('blocks %s from order entry',async role => {
    const guard = new RolesGuard(new Reflector());
    for(const handler of [OrdersController.prototype.create,OrdersController.prototype.options,OrdersController.prototype.prices,OrdersController.prototype.cancel,OrdersController.prototype.edit]) {
      const context:any = { getHandler:()=>handler,getClass:()=>OrdersController,switchToHttp:()=>({getRequest:()=>({user:role?{role}:undefined})}) };
      await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
    }
  });
  it('rejects duplicate product lines without touching stock',async () => {
    const db = { transaction:jest.fn() };
    const service = new AdminOrderService(db as never);
    await expect(service.create({...dto,items:[dto.items[0],dto.items[0]]} as CreateAdminOrderDto,'f61db1b6-5bd6-4c68-9564-e063d34e1f68',{} as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('requires a sales channel for a manager-created order',async () => {
    const db = { transaction:jest.fn() };
    const service = new AdminOrderService(db as never);
    await expect(service.create({...dto,salesChannel:undefined} as CreateAdminOrderDto,'f61db1b6-5bd6-4c68-9564-e063d34e1f68',{} as never)).rejects.toThrow('Satış kanalı seçimi gerekli');
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('blocks a new dealer cash order before reserving stock and preserves legacy retries',async ()=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[]});
    const service=new AdminOrderService({transaction:(work:Function)=>work({query})} as never);
    const request={...dto,paymentMethod:'HAND_CASH'} as CreateAdminOrderDto;
    const key='f61db1b6-5bd6-4c68-9564-e063d34e1f68';
    const actor={id:'dealer',role:'DEALER'} as never;
    await expect(service.create(request,key,actor,'dealer')).rejects.toThrow('Elden tahsilat');
    expect(query).toHaveBeenCalledTimes(2);
    const hash=require('node:crypto').createHash('sha256').update(JSON.stringify(request)).digest('hex');
    query.mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{request_hash:hash,resource_id:'previous'}]})
      .mockResolvedValueOnce({rows:[{id:'previous'}]});
    await expect(service.create(request,key,actor,'dealer')).resolves.toEqual({id:'previous',replayed:true});
  });
  it.each([2,3,5])('reserves main-product units for two %i-unit dealer packs with split prices', async size => {
    const productId = dto.items[0].productId;
    const quantity = size * 2;
    const query = jest.fn(async (sql:string, _params?:unknown[]) => {
      if (sql.includes('FROM idempotency_records')) return {rows:[]};
      if (sql.includes('FROM dealers')) return {rowCount:1, rows:[{dealer_level_id:'level'}]};
      if (sql.includes('FROM warehouses')) return {rowCount:1, rows:[{id:dto.warehouseId}]};
      if (sql.includes('FROM products')) return {rows:[{name:'Ana ürün',sku:'TREX'}]};
      if (sql.includes('FROM product_prices')) return {rows:[{amount:'100.01',currency:'TRY'}]};
      if (sql.includes('order_number_seq')) return {rows:[{value:'20261211-000001'}]};
      return {rowCount:1, rows:[{id:'record'}]};
    });
    const service = new AdminOrderService({transaction:(work:Function)=>work({query})} as never);
    const request = {...dto, items:[{productId,quantity,packSize:size,packAmount:100.03}]} as CreateAdminOrderDto;
    await service.create(request,dto.warehouseId,{id:'dealer',role:'DEALER'} as never,'dealer');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('reserved_quantity=reserved_quantity+$1'),[quantity,productId,dto.warehouseId]);
    const reservations = query.mock.calls.filter(([sql])=>sql.startsWith('INSERT INTO stock_reservations'));
    expect(reservations.length).toBeGreaterThan(1);
    expect(reservations.every(([,params])=>params?.[0]===productId)).toBe(true);
    expect(reservations.reduce((total,[,params])=>total+Number(params?.[2]),0)).toBe(quantity);
    const pickingLines = query.mock.calls.filter(([sql])=>sql.startsWith('INSERT INTO order_items'));
    expect(pickingLines.reduce((total,[,params])=>total+Number(params?.[4]),0)).toBe(quantity);
  });
  it.each(['TRANSFER','COD_CARD','COD_CASH','HAND_CASH'])('accepts %s and a manager price override',async paymentMethod=>{
    expect(await validate(plainToInstance(CreateAdminOrderDto,{...dto,paymentMethod,priceChangeReason:'Approved discount',items:[{...dto.items[0],unitAmount:500.25}]}))).toHaveLength(0);
  });
  it.each([null,-1,1.001,10000000000])('rejects invalid custom price %s',async unitAmount=>{
    expect((await validate(plainToInstance(CreateAdminOrderDto,{...dto,items:[{...dto.items[0],unitAmount}]}))).length).toBeGreaterThan(0);
  });
  it.each(['TRY','EUR','USD'])('accepts currency %s',async currency=>{
    expect(await validate(plainToInstance(CreateAdminOrderDto,{...dto,currency}))).toHaveLength(0);
  });
  it.each([null,'GBP',''])('rejects invalid currency %s',async currency=>{
    expect((await validate(plainToInstance(CreateAdminOrderDto,{...dto,currency}))).length).toBeGreaterThan(0);
  });
  it('rejects a price override without a reason before touching stock',async()=>{
    const db={transaction:jest.fn()};
    await expect(new AdminOrderService(db as never).create({...dto,items:[{...dto.items[0],unitAmount:500}]} as CreateAdminOrderDto,'f61db1b6-5bd6-4c68-9564-e063d34e1f68',{} as never)).rejects.toThrow('değişiklik nedeni');
    expect(db.transaction).not.toHaveBeenCalled();
  });
});
