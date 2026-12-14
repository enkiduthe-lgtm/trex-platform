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
    const s=shipping([{locked:true},{status,provider:'aras',sales_status:'REFUNDED'}]);
    await expect(s.service.create('order')).rejects.toThrow('Tamamen iade');
    expect(s.provider.createShipment).not.toHaveBeenCalled();expect(s.provider.verifyRegisteredShipment).not.toHaveBeenCalled();
    expect(s.query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it('rejects registration without a previous shipment',async()=>{
    const s=shipping([{locked:true},null,{id:'order',sales_status:'REFUNDED'}]);
    await expect(s.service.create('order')).rejects.toThrow('Tamamen iade');expect(s.provider.createShipment).not.toHaveBeenCalled();
  });
  it('holds an approved return before registration or replay',async()=>{
    const s=shipping([{locked:true},{status:'CREATED',provider:'aras',sales_status:'PROCESSING',fulfillment_hold:true}]);
    await expect(s.service.create('order')).rejects.toThrow('Onaylı iade');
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
  it('rejects preparation even when a completed pick could be replayed',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{status:'PROCESSING',checkout_id:'checkout',sales_status:'REFUNDED'}]});
    await expect(new WarehouseService({transaction:async(work:any)=>work({query})} as never).prepareOrder('order','actor')).rejects.toThrow('Tamamen iade');
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('rejects packing before any inventory change or successful replay',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{sales_status:'REFUNDED',package_barcode:'PACKAGE',packed_at:'now'}]});
    await expect(new WarehouseService({transaction:async(work:any)=>work({query})} as never).completePacking('pick','actor')).rejects.toThrow('Tamamen iade');
    expect(query).toHaveBeenCalledTimes(1);
  });
});
