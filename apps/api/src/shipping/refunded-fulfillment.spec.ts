import { ShippingService } from './shipping.service';
import { WarehouseService } from '../warehouse/warehouse.service';

describe('Fully refunded fulfillment guard',()=>{
  function shipping(rows:unknown[]){
    const query=jest.fn().mockResolvedValue({rows:[]});
    for(const row of rows)query.mockResolvedValueOnce({rows:row===null?[]:[row]});
    const provider={createShipment:jest.fn(),verifyRegisteredShipment:jest.fn()};
    const commissions={awardForDeliveredOrder:jest.fn(),confirmForOrderItem:jest.fn()};
    const notifications={recordOrderStatus:jest.fn()};
    return {query,provider,commissions,notifications,service:new ShippingService({transaction:async(work:any)=>work({query})} as never,provider as never,provider as never,notifications as never,commissions as never)};
  }
  it.each(['CREATED','FAILED'])('rejects %s shipment replay before calling the provider',async status=>{
    const s=shipping([{locked:true},{status,provider:'aras'},{sales_status:'REFUNDED'}]);
    await expect(s.service.create('order')).rejects.toThrow('Tamamen iade');
    expect(s.provider.createShipment).not.toHaveBeenCalled();expect(s.provider.verifyRegisteredShipment).not.toHaveBeenCalled();
    expect(s.query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });
  it('rejects registration without a previous shipment',async()=>{
    const s=shipping([{locked:true},null,{id:'order'},{sales_status:'REFUNDED'}]);
    await expect(s.service.create('order')).rejects.toThrow('Tamamen iade');expect(s.provider.createShipment).not.toHaveBeenCalled();
  });
  it.each(['existing','new'])('rechecks an approved return after locking the order for a %s shipment',async kind=>{
    const shipment=kind==='existing'?{status:'CREATED',provider:'aras'}:null;
    const lockedRows=shipment?[shipment]:[null,{id:'order'}];
    const s=shipping([{locked:true},...lockedRows,{sales_status:'PROCESSING',fulfillment_hold:true}]);
    await expect(s.service.create('order')).rejects.toThrow('Onaylı iade');
    expect(s.query.mock.calls.at(-2)?.[0]).toMatch(/FOR UPDATE OF (s,)?o/);
    expect(s.query.mock.calls.at(-1)?.[0]).toContain('AS fulfillment_hold FROM orders o');
    expect(s.provider.verifyRegisteredShipment).not.toHaveBeenCalled();expect(s.provider.createShipment).not.toHaveBeenCalled();
  });
  it.each(['IN_TRANSIT','DELIVERED'])('never applies %s or awards new commissions to a full refund',async status=>{
    const s=shipping([{id:'shipment',status:'CREATED',order_status:'PROCESSING',sales_status:'REFUNDED'}]);
    await expect(s.service.updateStatus('order',{status} as never,'actor')).rejects.toThrow('Tamamen iade');
    expect(s.query).toHaveBeenCalledTimes(1);expect(s.commissions.awardForDeliveredOrder).not.toHaveBeenCalled();expect(s.notifications.recordOrderStatus).not.toHaveBeenCalled();
  });
  it.each([
    [{sales_status:'PROCESSING',fulfillment_hold:true},'Onaylı iade'],
    [{sales_status:'REFUNDED',fulfillment_hold:false},'Tamamen iade'],
  ] as const)('rechecks %j after the order lock and blocks manual dispatch',async (current,message)=>{
    const s=shipping([{id:'shipment',status:'CREATED',order_status:'PROCESSING',sales_status:'PROCESSING'},current]);
    await expect(s.service.updateStatus('order',{status:'IN_TRANSIT'},'actor')).rejects.toThrow(message);
    expect(s.query).toHaveBeenCalledTimes(2);
    expect(s.query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
    expect(s.notifications.recordOrderStatus).not.toHaveBeenCalled();
  });
  it.each([
    [{sales_status:'REFUNDED',fulfillment_hold:false},'Tamamen iade'],
    [{sales_status:'PROCESSING',fulfillment_hold:true},'Onaylı iade'],
  ] as const)('rechecks %j before preparing an order or replaying completed preparation',async(current,message)=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{status:'PROCESSING',checkout_id:'checkout'}]})
      .mockResolvedValueOnce({rows:[current]});
    await expect(new WarehouseService({transaction:async(work:any)=>work({query})} as never).prepareOrder('order','actor')).rejects.toThrow(message);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF o');
    expect(query.mock.calls[1][0]).toContain('AS fulfillment_hold');
  });
  it.each([
    [{sales_status:'REFUNDED',fulfillment_hold:false},'Tamamen iade'],
    [{sales_status:'PROCESSING',fulfillment_hold:true},'Onaylı iade'],
  ] as const)('rechecks %j before consuming stock or replaying a package',async(current,message)=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{order_id:'order',package_barcode:'PACKAGE',packed_at:'now'}]})
      .mockResolvedValueOnce({rows:[current]});
    await expect(new WarehouseService({transaction:async(work:any)=>work({query})} as never).completePacking('pick','actor')).rejects.toThrow(message);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF o');
    expect(query.mock.calls[1][0]).toContain('AS fulfillment_hold FROM orders o');
  });
});
