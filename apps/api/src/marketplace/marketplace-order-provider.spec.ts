import { getHepsiburadaPackageCargo, normalizeMarketplaceOrders } from './marketplace-order-provider';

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

describe('Hepsiburada package cargo lookup', () => {
  const connection: Parameters<typeof getHepsiburadaPackageCargo>[0] = {
    provider: 'HEPSIBURADA', environment: 'sandbox', ciphertext: 'test', accountKey: 'test', revision: 'test',
    credentials: { merchantId: 'merchant', username: 'user', password: 'secret', userAgent: 'test-client' },
  };

  afterEach(() => jest.restoreAllMocks());

  it('reads the requested package and returns only cargo fields', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      packageNumber: 123, barcode: '0000123', cargoCompany: 'Aras', cargoTrackingNumber: '456', recipientName: 'Private',
    }));
    await expect(getHepsiburadaPackageCargo(connection, '123')).resolves.toEqual({
      packageNumber: '123', environment: 'sandbox', barcode: '0000123', carrier: 'Aras', trackingNumber: '456',
    });
    expect(fetcher).toHaveBeenCalledWith(
      'https://oms-external-sit.hepsiburada.com/packages/merchantid/merchant/packagenumber/123',
      expect.objectContaining({ redirect: 'error' }),
    );
  });

  it('retrieves all PDF labels from the official package label endpoint', async () => {
    const pdf = Buffer.from('%PDF-1.7 fixture').toString('base64');
    const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [pdf, pdf] }));
    await expect(getHepsiburadaPackageCargo(connection, '123', true)).resolves.toEqual({
      packageNumber: '123', environment: 'sandbox', labels: [pdf, pdf],
    });
    expect(fetcher.mock.calls[0][0]).toContain('/packagenumber/123/labels?format=pdf');
  });

  it('rejects a mislabeled non-PDF response', async () => {
    const encoded = Buffer.from('not a PDF').toString('base64');
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [encoded] }));
    await expect(getHepsiburadaPackageCargo(connection, '123', true)).rejects.toThrow('PDF etiketi');
  });
  it('rejects a response for a different package', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ packageNumber: '124', barcode: 'wrong' }));
    await expect(getHepsiburadaPackageCargo(connection, '123')).rejects.toThrow('paket numarası doğrulanamadı');
  });
});
