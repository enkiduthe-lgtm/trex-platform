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
  it.each(['ADMIN', 'SUPER_ADMIN'])('blocks unassigned dealer orders from %s and recovers previous submissions', async role => {
    const query = jest.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    const optionsQuery = jest.fn();
    const service = new AdminOrderService({
      query: optionsQuery,
      transaction: (work: Function) => work({ query }),
    } as never);
    const request = { ...dto, salesChannel: 'DEALER_PORTAL' } as CreateAdminOrderDto;
    const actor = { id: 'staff-user', role } as never;
    const message = 'Bayi Satış kanalı için ilgili bayiyi seçin.';

    await expect(service.options(undefined, request.salesChannel)).rejects.toThrow(message);
    expect(optionsQuery).not.toHaveBeenCalled();
    await expect(service.create(request, dto.warehouseId, actor)).rejects.toThrow(message);
    expect(query).toHaveBeenCalledTimes(2);

    const hash = require('node:crypto').createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const order = { id: 'previous', order_number: '20261214-000001' };
    query.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ request_hash: hash, resource_id: order.id }] })
      .mockResolvedValueOnce({ rows: [order] });
    await expect(service.create(request, dto.warehouseId, actor)).resolves.toEqual({ ...order, replayed: true });
    expect(query).toHaveBeenCalledTimes(5);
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
  it.each([
    [2,'DEALER'],[3,'DEALER'],[5,'DEALER'],
    [2,'ADMIN'],[3,'SUPER_ADMIN'],[5,'SUPER_ADMIN'],
  ])('rejects old %i-unit pack requests but reserves regular quantities for %s', async (size,role) => {
    const productId = dto.items[0].productId;
    const quantity = size * 2;
    const query = jest.fn(async (sql:string, _params?:unknown[]) => {
      if (sql.includes('FROM idempotency_records')) return {rows:[]};
      if (sql.includes('FROM dealers')) return {rowCount:1, rows:[{dealer_level_id:'level',dealer_level_name:'Bronz'}]};
      if (sql.includes('FROM legal_documents')) return {rows:[{accepted:true}]};
      if (sql.includes('FROM warehouses')) return {rowCount:1, rows:[{id:dto.warehouseId}]};
      if (sql.includes('FROM products')) return {rows:[{name:'Ana ürün',sku:'TREX'}]};
      if (sql.includes('FROM product_prices')) return {rows:[{amount:'100.01',currency:'TRY'}]};
      if (sql.includes('order_number_seq')) return {rows:[{value:'20261211-000001'}]};
      return {rowCount:1, rows:[{id:'record'}]};
    });
    const service = new AdminOrderService({transaction:(work:Function)=>work({query})} as never);
    const request = {...dto,salesChannel:'DEALER_PORTAL',items:[{productId,quantity,packSize:size,packAmount:100.03}]} as CreateAdminOrderDto;
    await expect(service.create(request,dto.warehouseId,{id:'operator',role} as never,'dealer')).rejects.toThrow('İndirimli paketler kaldırıldı');
    expect(query.mock.calls.some(([sql])=>sql.includes('reserved_quantity=reserved_quantity+$1'))).toBe(false);
    await service.create({...request,items:[{productId,quantity}]},dto.warehouseId,{id:'operator',role} as never,'dealer');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('reserved_quantity=reserved_quantity+$1'),[quantity,productId,dto.warehouseId]);
    const reservations = query.mock.calls.filter(([sql])=>sql.startsWith('INSERT INTO stock_reservations'));
    expect(reservations.length).toBeGreaterThan(1);
    expect(reservations.every(([,params])=>params?.[0]===productId)).toBe(true);
    expect(reservations.reduce((total,[,params])=>total+Number(params?.[2]),0)).toBe(quantity);
    const pickingLines = query.mock.calls.filter(([sql])=>sql.startsWith('INSERT INTO order_items'));
    expect(pickingLines.reduce((total,[,params])=>total+Number(params?.[4]),0)).toBe(quantity);
    const agreement = query.mock.calls.find(([sql])=>sql.includes('FROM legal_documents'));
    expect(agreement?.[1]).toEqual([role==='DEALER'?'operator':'dealer']);
    const audit = query.mock.calls.find(([sql])=>sql.includes('INSERT INTO audit_logs'));
    expect(audit?.[1]?.slice(0,2)).toEqual(['operator','order.dealer.created']);
    expect(JSON.parse(String(audit?.[1]?.[4]))).toMatchObject({dealerId:'dealer',dealerLevelId:'level',dealerLevelName:'Bronz',commissionModel:'DEALER_MARGIN_V1'});
  });
  it('loads dealer-specific options for staff and rejects a dealer selection on other channels', async () => {
    const dealer = { id: dto.warehouseId, code: 'BAYI-1', company_name: 'Bayi', level_name: 'Bronz' };
    const query = jest.fn().mockResolvedValue({ rows: [dealer] });
    const service = new AdminOrderService({ query } as never);
    const options = jest.spyOn(service,'options').mockResolvedValue({ exchangeRate:1,products:[],warehouses:[],customers:[] });
    await expect(service.staffOptions('DEALER_PORTAL')).resolves.toMatchObject({ dealers:[dealer],products:[] });
    expect(options).not.toHaveBeenCalled();
    await expect(service.staffOptions('DEALER_PORTAL',dealer.id)).resolves.toMatchObject({ dealers:[dealer] });
    expect(options).toHaveBeenCalledWith(dealer.id,'DEALER_PORTAL');
    await expect(service.staffOptions('RETAIL',dealer.id)).rejects.toThrow('yalnız Bayi Satış kanalında');
  });
  it('does not reserve stock if the selected dealer has not accepted the current agreement', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ dealer_level_id: 'level' }] })
      .mockResolvedValueOnce({ rows: [{ accepted: false }] });
    const service = new AdminOrderService({ transaction: (work: Function) => work({ query }) } as never);
    const request = { ...dto, salesChannel: 'DEALER_PORTAL' } as CreateAdminOrderDto;

    await expect(service.create(request,dto.warehouseId,{id:'operator',role:'ADMIN'} as never,'dealer'))
      .rejects.toThrow('Seçilen bayi güncel Bayilik Sözleşmesini kendi panelinde onaylamalı.');
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('da.dealer_id=$1'),['dealer']);
    expect(query).toHaveBeenCalledTimes(4);
  });
  it.each([
    { rows: [], message: 'Bayilik sözleşmesi henüz yayımlanmadı' },
    { rows: [{ accepted: false }], message: 'güncel Bayilik Sözleşmesini' },
  ])('blocks a new dealer order before touching stock when the agreement is unavailable or unaccepted', async ({ rows, message }) => {
    const query = jest.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ dealer_level_id: 'level' }] }).mockResolvedValueOnce({ rows });
    const service = new AdminOrderService({ transaction: (work: Function) => work({ query }) } as never);

    await expect(service.create(dto as CreateAdminOrderDto, dto.warehouseId, { id: 'dealer-user', role: 'DEALER' } as never, 'dealer')).rejects.toThrow(message);
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('a.document_id=l.id'), ['dealer-user']);
    expect(query).toHaveBeenCalledTimes(4);
  });
  it('recovers a committed dealer order before checking the agreement again', async () => {
    const hash = require('node:crypto').createHash('sha256').update(JSON.stringify(dto)).digest('hex');
    const order = { id: 'existing', order_number: '20261214-000001', status: 'PENDING_PAYMENT' };
    const query = jest.fn().mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ request_hash: hash, resource_id: order.id }] }).mockResolvedValueOnce({ rows: [order] });
    const service = new AdminOrderService({ transaction: (work: Function) => work({ query }) } as never);

    await expect(service.create(dto as CreateAdminOrderDto, dto.warehouseId, { id: 'dealer-user', role: 'DEALER' } as never, 'dealer')).resolves.toEqual({ ...order, replayed: true });
    expect(query).toHaveBeenCalledTimes(3);
  });
  it('stops new dealer orders with an inactive or missing price level before reserving stock', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ dealer_level_id: null }] })
      .mockResolvedValueOnce({ rows: [{ accepted: true }] });
    const service = new AdminOrderService({ transaction: (work: Function) => work({ query }) } as never);

    await expect(service.create(dto as CreateAdminOrderDto, dto.warehouseId, { id: 'dealer-user', role: 'DEALER' } as never, 'dealer')).rejects.toThrow('Aktif Bir Bayi Seviyesi');
    expect(query.mock.calls[2][0]).toContain('l.id=d.dealer_level_id AND l.is_active');
    expect(query).toHaveBeenCalledTimes(4);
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
