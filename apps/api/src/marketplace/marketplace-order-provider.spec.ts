import { normalizeMarketplaceOrders } from './marketplace-order-provider';

describe('marketplace order line mapping',()=>{
  it('uses the n11 orderLineId and distinguishes tracking from the carrier barcode',()=>{
    const input={content:[{id:'pkg',orderNumber:'order',orderDate:1780903800000,shipmentPackageStatus:'Shipped',
      cargoTrackingNumber:'barcode',cargoSenderNumber:'tracking',lines:[{orderLineId:123,stockCode:'TEA',productName:'Tea',quantity:5}]}]};
    expect(normalizeMarketplaceOrders('N11',input)).toMatchObject({rejected:0,lines:[
      {external_id:'order:123',order_number:'order',package_number:'pkg',remote_status:'Shipped',tracking_code:'tracking',sku:'TEA',quantity:5},
    ]});
  });
  it('preserves valid n11 lines whose delivery method does not have a package number',()=>{
    const input={content:[{id:null,orderNumber:'order',lines:[{orderLineId:123,quantity:2}]}]};
    expect(normalizeMarketplaceOrders('N11',input)).toMatchObject({rejected:0,lines:[{package_number:null}]});
  });
  it('rejects lines without a stable identity',()=>{
    const input={items:[{orderNumber:'order',quantity:1,merchantSku:'TEA'}]};
    expect(normalizeMarketplaceOrders('HEPSIBURADA',input)).toMatchObject({rejected:1,lines:[]});
  });
});
