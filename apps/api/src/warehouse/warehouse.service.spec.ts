import { ConflictException } from '@nestjs/common';
import { WarehouseService } from './warehouse.service';

describe('WarehouseService', () => {
  it.each(['manual', 'queue', 'quantity', 'scan', 'complete'])('blocks the %s picking action before writes during an approved return', async action => {
    const row={id:'pick',checkout_id:'checkout',status:'IN_PROGRESS',expected_quantity:2,picked_quantity:0,fulfillment_hold:true};
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[row]});
    const service=new WarehouseService({transaction:async(work:any)=>work({query})} as never);
    const actions:Record<string,()=>Promise<unknown>>={manual:()=>service.createPick('order','warehouse','user'),queue:()=>service.startQueuedPick('order','user'),quantity:()=>service.updatePickedQuantity('pick','item',1,'user'),scan:()=>service.scanPickBarcode('pick','BARCODE','user'),complete:()=>service.completePick('pick','user')};
    await expect(actions[action]()).rejects.toThrow('Onaylı iade');
    expect(query).toHaveBeenCalledTimes(1);
  });
  it.each(['manual', 'queue', 'quantity', 'scan', 'complete'])('blocks the %s picking action before writes for a completed full return', async action => {
    const row={id:'pick',checkout_id:'checkout',status:'IN_PROGRESS',expected_quantity:2,picked_quantity:0,sales_status:'REFUNDED'};
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[row]});
    const service=new WarehouseService({transaction:async(work:any)=>work({query})} as never);
    const actions:Record<string,()=>Promise<unknown>>={manual:()=>service.createPick('order','warehouse','user'),queue:()=>service.startQueuedPick('order','user'),quantity:()=>service.updatePickedQuantity('pick','item',1,'user'),scan:()=>service.scanPickBarcode('pick','BARCODE','user'),complete:()=>service.completePick('pick','user')};
    await expect(actions[action]()).rejects.toThrow('Tamamen iade');
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('creates pick items from a paid order', async () => {
    const client={query:jest.fn().mockResolvedValueOnce({rowCount:1,rows:[{checkout_id:'checkout'}]}).mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rows:[{id:'item',quantity:2}]}).mockResolvedValueOnce({rows:[{id:'pick'}]}).mockResolvedValue({rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    const result=await new WarehouseService(db as never).createPick('order','warehouse','user');
    expect(result).toEqual({id:'pick',replayed:false});
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO audit_logs'),['user','warehouse.pick.started','picking_session','pick',JSON.stringify({orderId:'order',warehouseId:'warehouse',source:'manual'})]);
  });

  it('rejects manual picking from a warehouse without the order reservation', async () => {
    const client={query:jest.fn().mockResolvedValueOnce({rowCount:1,rows:[{checkout_id:'checkout'}]}).mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rowCount:0,rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    await expect(new WarehouseService(db as never).createPick('order','wrong-warehouse','user')).rejects.toBeInstanceOf(ConflictException);
  });
  it.each(['manual', 'queue'])('reopens a cancelled pick through the %s flow without duplicating the order pick', async flow => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ checkout_id: 'checkout' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'original-pick', status: 'CANCELLED' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ warehouse_id: 'warehouse' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'item', quantity: '3' }] })
      .mockResolvedValue({ rowCount: 1, rows: [] });
    const service = new WarehouseService({ transaction: async (work: Function) => work({ query }) } as never);

    await expect(flow === 'manual' ? service.createPick('order', 'warehouse', 'user') : service.startQueuedPick('order', 'user'))
      .resolves.toEqual({ id: 'original-pick', replayed: false });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO picking_items'), ['original-pick', 'item', '3']);
    expect(query.mock.calls.some(([sql])=>sql.includes('INSERT INTO picking_sessions'))).toBe(false);
  });

  it('does not allow a picker to exceed the ordered quantity', async () => {
    const client={query:jest.fn().mockResolvedValueOnce({rows:[{id:'item',expected_quantity:2,status:'IN_PROGRESS'}]})};
    const db={transaction:jest.fn((work) => work(client))};
    const service=new WarehouseService(db as never);
    await expect(service.updatePickedQuantity('pick','item',3,'user')).rejects.toBeInstanceOf(ConflictException);
  });

  it('records the scanned quantity and an audit trail', async () => {
    const client={query:jest.fn().mockResolvedValueOnce({rows:[{id:'item',expected_quantity:2,status:'IN_PROGRESS'}]}).mockResolvedValue({rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    const result=await new WarehouseService(db as never).updatePickedQuantity('pick','item',2,'user');
    expect(result).toEqual({id:'item',pickId:'pick',pickedQuantity:2,expectedQuantity:2});
    expect(client.query).toHaveBeenCalledWith('UPDATE picking_items SET picked_quantity=$1 WHERE id=$2',[2,'item']);
  });

  it('accepts a barcode only when it belongs to the active pick list', async () => {
    const client={query:jest.fn()
      .mockResolvedValueOnce({rows:[{id:'item',expected_quantity:2,picked_quantity:0,status:'IN_PROGRESS',product_name:'TrexTea'}]})
      .mockResolvedValue({rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    const result=await new WarehouseService(db as never).scanPickBarcode('pick','869000000001','user');
    expect(result).toEqual({id:'item',pickId:'pick',productName:'TrexTea',pickedQuantity:1,expectedQuantity:2});
    expect(client.query).toHaveBeenCalledWith('UPDATE picking_items SET picked_quantity=$1 WHERE id=$2',[1,'item']);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO picking_scans'),['pick','item','869000000001','user']);
  });
  it('scans the next unfinished line when a package price splits the same product across lines', async () => {
    const query=jest.fn().mockResolvedValueOnce({rows:[
      {id:'first',expected_quantity:2,picked_quantity:2,status:'IN_PROGRESS',product_name:'TrexTea'},
      {id:'second',expected_quantity:3,picked_quantity:1,status:'IN_PROGRESS',product_name:'TrexTea'},
    ]}).mockResolvedValue({rows:[]});
    const service=new WarehouseService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.scanPickBarcode('pick','869000000001','user')).resolves.toMatchObject({id:'second',pickedQuantity:2});
    expect(query).toHaveBeenCalledWith('UPDATE picking_items SET picked_quantity=$1 WHERE id=$2',[2,'second']);
  });

  it.each([2,3,5])('consumes the main-product reservation for two %i-unit dealer packs', async size => {
    const quantity = size * 2;
    const client={query:jest.fn()
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'packing',order_id:'order',checkout_id:'checkout',warehouse_id:'warehouse'}]})
      .mockResolvedValueOnce({rows:[{sales_status:'PROCESSING',fulfillment_hold:false}]})
      .mockResolvedValueOnce({rows:[{id:'reservation',product_id:'product',warehouse_id:'warehouse',quantity}]})
      .mockResolvedValueOnce({rows:[{product_id:'product',quantity:2},{product_id:'product',quantity:quantity-2}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{physical_quantity:8}]})
      .mockResolvedValueOnce({rows:[{id:'lot',available_quantity:quantity}]})
      .mockImplementation(async (sql:string) => sql.includes('RETURNING package_barcode')
        ? {rows:[{package_barcode:'TRX-PKG-2000000000000'}]} : {rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    await expect(new WarehouseService(db as never).completePacking('pick','user')).resolves.toMatchObject({pickId:'pick',status:'READY_FOR_SHIPMENT',packageBarcode:expect.stringMatching(/^TRX-PKG-/)});
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("UPDATE stock_reservations SET status='CONSUMED'"),['reservation']);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("'FULFILLMENT'"),['product','warehouse',-quantity,'order','user']);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO audit_logs'),expect.arrayContaining(['user','warehouse.package.completed','packing']));
  });

  it('records who completed a fully picked list', async () => {
    const client={query:jest.fn().mockResolvedValueOnce({rowCount:1,rows:[{id:'pick'}]}).mockResolvedValueOnce({rowCount:0}).mockResolvedValue({rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    await expect(new WarehouseService(db as never).completePick('pick','user')).resolves.toEqual({id:'pick',status:'COMPLETED'});
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO audit_logs'),['user','warehouse.pick.completed','picking_session','pick']);
  });

  it('receives stock by creating inventory, a lot, movement and audit entry', async () => {
    const client={query:jest.fn()
      .mockResolvedValueOnce({rowCount:1})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'warehouse',is_active:true}]})
      .mockResolvedValueOnce({rows:[{physical_quantity:12}]})
      .mockResolvedValue({rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    const result=await new WarehouseService(db as never).receiveStock({productId:'product',warehouseId:'warehouse',quantity:12,lotCode:'LOT-1',receivedAt:'2026-11-05'},'user');
    expect(result).toEqual({physical_quantity:12,warehouseId:'warehouse'});
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO inventory_lots'),['product','warehouse','LOT-1',null,12,null]);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("AT TIME ZONE 'Europe/Istanbul'"),['product','warehouse',12,'stock_receipt','user','2026-11-05',null]);
  });

  it('saves a reorder level when target is not lower than minimum', async () => {
    const client={query:jest.fn()
      .mockResolvedValueOnce({rowCount:1})
      .mockResolvedValueOnce({rows:[{product_id:'product',warehouse_id:'warehouse',minimum_quantity:4,target_quantity:24}]})
      .mockResolvedValueOnce({rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    const result=await new WarehouseService(db as never).updateReorderLevel('warehouse','product',{minimumQuantity:4,targetQuantity:24},'user');
    expect(result).toEqual({product_id:'product',warehouse_id:'warehouse',minimum_quantity:4,target_quantity:24});
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO inventory_reorder_levels'),['product','warehouse',4,24,'user']);
  });

  it('does not allow a reorder target below its minimum', async () => {
    const service=new WarehouseService({} as never);
    await expect(service.updateReorderLevel('warehouse','product',{minimumQuantity:24,targetQuantity:4},'user')).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not let a count lower physical stock below active reservations', async () => {
    const client={query:jest.fn().mockResolvedValueOnce({rows:[{physical_quantity:12,reserved_quantity:4}]})};
    const db={transaction:jest.fn((work) => work(client))};
    await expect(new WarehouseService(db as never).createInventoryCount({productId:'product',warehouseId:'warehouse',actualQuantity:3,reason:'Sayım farkı'},'user')).rejects.toBeInstanceOf(ConflictException);
  });
  it('does not complete packing when lot records cannot cover the reservation', async () => {
    const query=jest.fn()
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'packing',order_id:'order',checkout_id:'checkout',warehouse_id:'warehouse'}]})
      .mockResolvedValueOnce({rows:[{sales_status:'PROCESSING',fulfillment_hold:false}]})
      .mockResolvedValueOnce({rows:[{id:'reservation',product_id:'product',warehouse_id:'warehouse',quantity:2}]})
      .mockResolvedValueOnce({rows:[{product_id:'product',quantity:2}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{physical_quantity:8}]})
      .mockResolvedValueOnce({rows:[{id:'lot',available_quantity:1}]})
      .mockResolvedValueOnce({rows:[]});
    const db={transaction:async(work:(client:unknown)=>unknown)=>work({query})};
    await expect(new WarehouseService(db as never).completePacking('pick','user')).rejects.toBeInstanceOf(ConflictException);
    expect(query).not.toHaveBeenCalledWith(expect.stringContaining("status='CONSUMED'"),expect.anything());
  });

  it('does not create a package barcode when there is no active reservation', async () => {
    const query=jest.fn()
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'packing',order_id:'order',checkout_id:'checkout'}]})
      .mockResolvedValueOnce({rows:[{sales_status:'PROCESSING',fulfillment_hold:false}]})
      .mockResolvedValueOnce({rows:[]});
    const service=new WarehouseService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.completePacking('pick','user')).rejects.toThrow('aktif stok rezervasyonu');
    expect(query).toHaveBeenCalledTimes(3);
  });

  it.each([['warehouse',1,'gereken 2, ayrılan 1'],['other-warehouse',2,'paketleme kaydındaki depodan farklı']])('rejects a reservation that cannot cover packing from %s', async (warehouse, quantity, message) => {
    const query = jest.fn()
      .mockResolvedValueOnce({rows:[{id:'packing',order_id:'order',checkout_id:'checkout',warehouse_id:'warehouse'}]})
      .mockResolvedValueOnce({rows:[{sales_status:'PROCESSING',fulfillment_hold:false}]})
      .mockResolvedValueOnce({rows:[{id:'reservation',product_id:'product',warehouse_id:warehouse,quantity}]})
      .mockResolvedValueOnce({rows:[{product_id:'product',quantity:2}]});
    const service = new WarehouseService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.completePacking('pick','user')).rejects.toThrow(message);
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('returns the original barcode when a completed package is requested again', async () => {
    const query = jest.fn().mockResolvedValueOnce({rows:[{order_id:'order',packed_at:'2026-11-13T00:00:00Z',package_barcode:'TRX-PKG-1793882683821'}]})
      .mockResolvedValueOnce({rows:[{sales_status:'PROCESSING',fulfillment_hold:false}]});
    const service = new WarehouseService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.completePacking('pick','user')).resolves.toEqual({pickId:'pick',status:'READY_FOR_SHIPMENT',packageBarcode:'TRX-PKG-1793882683821'});
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('lists recent inventory movements newest first', async () => {
    const db={query:jest.fn().mockResolvedValue({rows:[{id:'movement',movement_type:'RECEIPT'}]})};
    await expect(new WarehouseService(db as never).listInventoryMovements()).resolves.toEqual([{id:'movement',movement_type:'RECEIPT'}]);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('ORDER BY m.created_at DESC,m.id DESC'));
  });

  it('lists available lots for traceability with product, warehouse and expiry context', async () => {
    const db={query:jest.fn().mockResolvedValue({rows:[{lot_code:'LOT-1',available_quantity:4}]})};
    await expect(new WarehouseService(db as never).listLots()).resolves.toEqual([{lot_code:'LOT-1',available_quantity:4}]);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('WHERE l.available_quantity>0'));
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT 500'));
  });

  it('lists lots expiring within the next sixty days', async () => {
    const db={query:jest.fn().mockResolvedValue({rows:[{lot_code:'LOT-1',days_remaining:12}]})};
    await expect(new WarehouseService(db as never).expiryAlerts()).resolves.toEqual([{lot_code:'LOT-1',days_remaining:12}]);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("interval '60 days'"));
  });

  it('uses configured minimum stock levels in the warehouse dashboard', async () => {
    const db={query:jest.fn().mockResolvedValue({rows:[{critical_stock:'2'}]})};
    await expect(new WarehouseService(db as never).dashboard()).resolves.toEqual({critical_stock:'2'});
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('LEFT JOIN inventory_reorder_levels'));
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('COALESCE(rl.minimum_quantity,5)'));
  });

  it('rejects a warehouse transfer that exceeds available stock', async () => {
    const client={query:jest.fn()
      .mockResolvedValueOnce({rowCount:2,rows:[{id:'source'},{id:'destination'}]})
      .mockResolvedValueOnce({rows:[{physical_quantity:10,reserved_quantity:4}]})};
    const db={transaction:jest.fn((work) => work(client))};
    await expect(new WarehouseService(db as never).createInventoryTransfer({productId:'product',sourceWarehouseId:'source',destinationWarehouseId:'destination',quantity:7},'user')).rejects.toBeInstanceOf(ConflictException);
  });

  it('creates paired transfer movements for a valid warehouse transfer', async () => {
    const client={query:jest.fn()
      .mockResolvedValueOnce({rowCount:2,rows:[{id:'source'},{id:'destination'}]})
      .mockResolvedValueOnce({rows:[{physical_quantity:10,reserved_quantity:0}]})
      .mockResolvedValueOnce({rows:[{id:'lot',lot_code:'LOT-1',expiry_date:null,location_code:'A-1',available_quantity:10}]})
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{id:'transfer'}]})
      .mockResolvedValue({rows:[]})};
    const db={transaction:jest.fn((work) => work(client))};
    const result=await new WarehouseService(db as never).createInventoryTransfer({productId:'product',sourceWarehouseId:'source',destinationWarehouseId:'destination',quantity:3,note:'Şube sevki'},'user');
    expect(result).toEqual({id:'transfer',quantity:3,allocations:[{lotCode:'LOT-1',expiryDate:null,locationCode:'A-1',quantity:3}]});
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("'TRANSFER_OUT'"),['product','source',-3,'transfer','user','destination',3]);
  });
});
