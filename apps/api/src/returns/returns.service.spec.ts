import { ReturnsService } from './returns.service';

function createService(db: ConstructorParameters<typeof ReturnsService>[0], reverseForOrder = jest.fn()) {
  return new ReturnsService(db, {reverseForOrder} as unknown as ConstructorParameters<typeof ReturnsService>[1]);
}

describe('ReturnsService', () => {
  it.each(['SELLABLE','DAMAGED'] as const)('does not write stock again when an inspection is retried as %s', async disposition => {
    const query=jest.fn()
      .mockResolvedValueOnce({rowCount:0,rows:[]})
      .mockResolvedValueOnce({rows:[{return_item_id:'item',warehouse_id:'warehouse',disposition:'SELLABLE',notes:null}]});
    const db={transaction:async (work:(client:{query:typeof query})=>unknown)=>work({query})};
    const result=createService(db as never).inspect('return',{warehouseId:'warehouse',disposition},'user');
    if(disposition==='SELLABLE'){
      await expect(result).resolves.toMatchObject({status:'INSPECTED',replayed:true,dispositions:[{returnItemId:'item',disposition}]});
    }else{
      await expect(result).rejects.toThrow('farklı inceleme bilgileriyle');
    }
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('shows the latest audited operation with each return in the admin queue', async () => {
    const query=jest.fn().mockResolvedValue({rows:[{id:'return-1',last_action:'return.received'}]});
    await expect(createService({query} as never).listAdmin()).resolves.toEqual([{id:'return-1',last_action:'return.received'}]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("entity_type='return'"), [null, null, null, null, 100]);
  });
  it('checks the same collection requirements when opening a pre-shipment partial return', async()=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rowCount:1,rows:[{status:'PROCESSING',has_shipment:false,has_packed_order:false,payment_status:'PENDING',has_approved_collection:false}]})
      .mockResolvedValueOnce({rows:[{id:'item',quantity:5}]});
    const service=createService({transaction:(work:Function)=>work({query})} as never);

    await expect(service.request({
      orderId:'order',contactEmail:'buyer@example.com',reason:'Test',items:[{orderItemId:'item',quantity:2}],
    })).rejects.toThrow('Gönderim öncesi kısmi iade yalnızca tahsilatı tamamlanmış siparişte yapılabilir');
    expect(query).toHaveBeenNthCalledWith(1,expect.stringContaining('t.approved_at IS NOT NULL AND t.amount>0 AND a.currency=o.currency'),['order','buyer@example.com']);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('rejects a return whose quantity exceeds the ordered quantity', async () => {
    const client = { query: jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [{ status: "DELIVERED" }] }).mockResolvedValueOnce({ rows: [{ quantity: 1 }] }) };
    const db = { transaction: jest.fn((work) => work(client)) };
    await expect(createService(db as never).request({ orderId: 'order', contactEmail: 'buyer@example.com', reason: 'Test', items: [{ orderItemId: 'item', quantity: 2 }] })).rejects.toThrow('İade miktarı sipariş miktarını aşıyor');
  });

  it.each([2,3,5])('restocks a sellable %i-unit dealer pack on the main product', async size => {
    const client = { query: jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ order_id: 'order' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'warehouse' }] })
      .mockResolvedValueOnce({ rows: [{ return_item_id: 'return-item', product_id: 'product', quantity: size, ordered_quantity: size * 2, inspected_quantity: '0' }] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }) };
    const db = { transaction: jest.fn((work) => work(client)) };
    await expect(createService(db as never).inspect('return', { warehouseId: 'warehouse', disposition: 'SELLABLE', notes: 'Uygun' }, 'user')).resolves.toEqual({ returnId: 'return', status: 'INSPECTED', dispositions: [{ returnItemId: 'return-item', disposition: 'SELLABLE' }] });
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('physical_quantity=inventory.physical_quantity+EXCLUDED.physical_quantity'), ['product', 'warehouse', size]);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO inventory_movements'), ['product', 'warehouse', 'RECEIPT', size, 'return', 'user']);
  });

  it('prevents a legacy return from restocking more than the remaining order units', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({rowCount:1, rows:[{order_id:'order'}]})
      .mockResolvedValueOnce({rowCount:1})
      .mockResolvedValueOnce({rows:[{return_item_id:'item', product_id:'product', quantity:5, ordered_quantity:10, inspected_quantity:'6'}]});
    const service = createService({transaction:(work:Function)=>work({query})} as never);
    await expect(service.inspect('return',{warehouseId:'warehouse',disposition:'SELLABLE'},'user')).rejects.toThrow('kalan sipariş adedini aşıyor');
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('uses each item disposition when recording a mixed return', async () => {
    const client = { query: jest.fn((sql: string) => {
      if (sql.includes("UPDATE returns SET status='INSPECTED'")) return Promise.resolve({ rowCount: 1, rows: [{ order_id: 'order' }] });
      if (sql.includes('SELECT id FROM warehouses')) return Promise.resolve({ rowCount: 1, rows: [{ id: 'warehouse' }] });
      if (sql.includes('SELECT ri.id AS return_item_id')) return Promise.resolve({ rows: [
        { return_item_id: 'sellable', product_id: 'tea-1', quantity: 1, ordered_quantity: 1, inspected_quantity: '0' },
        { return_item_id: 'damaged', product_id: 'tea-2', quantity: 2, ordered_quantity: 2, inspected_quantity: '0' },
      ] });
      return Promise.resolve({ rows: [] });
    }) };
    const db = { transaction: jest.fn((work) => work(client)) };
    await createService(db as never).inspect('return', {
      warehouseId: 'warehouse',
      items: [
        { returnItemId: 'sellable', disposition: 'SELLABLE' },
        { returnItemId: 'damaged', disposition: 'DAMAGED' },
      ],
    }, 'user');
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO inventory_movements'), ['tea-1', 'warehouse', 'RECEIPT', 1, 'return', 'user']);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO inventory_movements'), ['tea-2', 'warehouse', 'RETURN_DAMAGED', 0, 'return', 'user']);
  });
});

describe('ReturnsService before shipment', () => {
  function setup(status: 'ACTIVE' | 'CONSUMED', paymentStatus = 'SUCCEEDED') {
    const query = jest.fn()
      .mockResolvedValueOnce({rows:[{order_id:'order',checkout_id:'checkout',order_status:'PROCESSING',has_shipment:false,has_packed_order:false}]})
      .mockResolvedValueOnce({rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'line',product_id:'product',quantity:5}]})
      .mockResolvedValueOnce({rows:[{order_item_id:'line',product_id:'product',quantity:2,ordered_quantity:5}]})
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{id:'payment',status:paymentStatus}]})
      .mockResolvedValueOnce({rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'stock',product_id:'product',warehouse_id:'warehouse',quantity:5,status}]})
      .mockResolvedValue({rowCount:1,rows:[]});
    return {query,service:createService({transaction:(work:Function)=>work({query})} as never)};
  }

  it.each(['INSPECTED','REFUNDED','CANCELLED'])('recovers a completed stock release in %s without writing again',async status=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{order_id:'order',status,released_quantity:2,released_count:1}]});
    const service=createService({transaction:(work:Function)=>work({query})} as never);

    await expect(service.cancelBeforeShipment('return','user')).resolves.toMatchObject({
      status,releasedQuantity:2,releasedReservationCount:1,refundRequired:status==='INSPECTED',replayed:true,
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it('requires a positive approved collection in the order currency before releasing part of an unpaid order', async()=>{
    const {query,service}=setup('ACTIVE','PENDING');
    await expect(service.cancelBeforeShipment('return','user')).rejects.toThrow('Tahsil edilmemiş siparişte');
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('t.approved_at IS NOT NULL AND t.amount>0 AND a.currency=o.currency'),['order']);
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });

  it('blocks a pre-shipment return on consumed stock even when the packing record is missing', async () => {
    const {query,service}=setup('CONSUMED');
    await expect(service.cancelBeforeShipment('return','user')).rejects.toThrow('Fiziksel stok çıkışı yapılmış');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });

  it('stops before changing a reservation or refund when shared stock is short', async () => {
    const {query,service}=setup('ACTIVE');
    query.mockResolvedValueOnce({rowCount:1,rows:[]}).mockResolvedValueOnce({rowCount:0,rows:[]});
    await expect(service.cancelBeforeShipment('return','user')).rejects.toThrow('Ayrılmış stok');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('SELECT SUM(quantity) FROM stock_reservations'),[2,'product','warehouse']);
    expect(query.mock.calls.some(([sql])=>/UPDATE stock_reservations|INSERT INTO|UPDATE payments/.test(sql))).toBe(false);
  });

  it('releases only the returned units of a five-unit pack while the remaining stock stays reserved', async () => {
    const {query,service}=setup('ACTIVE');
    await expect(service.cancelBeforeShipment('return','user')).resolves.toMatchObject({status:'INSPECTED',releasedQuantity:2,refundRequired:true});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('reserved_quantity=reserved_quantity-$1'),[2,'product','warehouse']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('SET quantity=quantity-$1'),[2,'stock']);
    expect(query.mock.calls.some(([sql])=>sql.includes('physical_quantity='))).toBe(false);
  });
});

describe('ReturnsService refund retries', () => {
  const accountId='f61db1b6-5bd6-4c68-9564-e063d34e1f68';
  function setup(wallet=false) {
    const query=jest.fn().mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{
      order_id:'order',amount:'42.50',finance_transaction_id:wallet?null:'transaction',
      account_id:wallet?null:accountId,reference_number:wallet?null:'DEKONT',
    }]});
    return {query,service:createService({transaction:(work:Function)=>work({query})} as never)};
  }

  it('returns the original refund after a lost response without writing another transaction', async () => {
    const {query,service}=setup();
    await expect(service.refund('return',{accountId,amount:42.50,referenceNumber:' DEKONT '},'user'))
      .resolves.toMatchObject({status:'REFUNDED',financeTransactionId:'transaction',replayed:true});
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it('recognizes a repeated dealer wallet refund', async () => {
    const {service}=setup(true);
    await expect(service.refund('return',{amount:42.50},'user'))
      .resolves.toMatchObject({financeTransactionId:null,replayed:true});
  });

  it.each([{amount:40},{referenceNumber:'FARKLI'},{accountId:'another-account'}])('rejects a conflicting refund retry: %j', async change => {
    const {query,service}=setup();
    await expect(service.refund('return',{accountId,amount:42.50,referenceNumber:'DEKONT',...change},'user'))
      .rejects.toThrow('farklı ödeme bilgileriyle tamamlanmış');
    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe('ReturnsService refund limits', () => {
  function setup(maximum:{amount:string;valid:boolean}, paymentCurrency="TRY") {
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{order_id:'order',checkout_id:'checkout',currency:'TRY',total_amount:'100.00'}]})
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{id:'payment',provider:'dealer_commission',status:'SUCCEEDED',currency:paymentCurrency,amount:'100.00'}]})
      .mockResolvedValueOnce({rows:[maximum]});
    return {query,service:createService({transaction:(work:Function)=>work({query})} as never)};
  }

  it('aborts the refund transaction when the commission reversal fails', async()=>{
    const query=jest.fn()
      .mockResolvedValue({rows:[]})
      .mockResolvedValueOnce({rows:[{order_id:'order',checkout_id:'checkout',currency:'TRY',total_amount:'100.00'}]})
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{id:'payment',provider:'dealer_commission',status:'SUCCEEDED',currency:'TRY',amount:'100.00'}]})
      .mockResolvedValueOnce({rows:[{amount:'50.00',valid:true}]})
      .mockResolvedValueOnce({rows:[{dealer_id:'dealer',amount:'100.00'}]})
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{refunded:'0.00'}]});
    const client={query};
    const transaction=jest.fn(async (work:(connection:typeof client)=>Promise<unknown>)=>work(client));
    const reverseForOrder=jest.fn().mockRejectedValue(new Error('Prim kaydı yazılamadı'));
    const service=createService({transaction} as never,reverseForOrder);

    await expect(service.refund('return',{amount:25},'user')).rejects.toThrow('Prim kaydı yazılamadı');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(reverseForOrder).toHaveBeenCalledWith('order','user',expect.any(String),client,'return');
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("UPDATE returns SET status='REFUNDED'"),['return']);
  });

  it('rejects a dealer wallet refund in a different currency before any writes', async()=>{
    const {query,service}=setup({amount:'50.00',valid:true},'EUR');
    await expect(service.refund('return',{amount:25},'user')).rejects.toThrow('Sipariş ve ödeme para birimi eşleşmiyor');
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it('stops payment and commission changes when refund lines exceed the remaining order units or belong to another order',async()=>{
    const {query,service}=setup({amount:'50.00',valid:false});
    await expect(service.refund('return',{amount:25},'user')).rejects.toThrow('kalan iade adediyle eşleşmiyor');
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('previous_return.order_id=$2'),['return','order']);
    expect(query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it('rejects an amount above the verified returned lines even when the order has a remaining balance',async()=>{
    const {query,service}=setup({amount:'24.99',valid:true});
    await expect(service.refund('return',{amount:25},'user')).rejects.toThrow('iade edilen ürünlerin toplamını aşamaz');
    expect(query).toHaveBeenCalledTimes(4);
  });
});
