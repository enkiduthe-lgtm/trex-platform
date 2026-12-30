import { MarketplaceConnectionsService } from './marketplace-connections.service';

describe('Marketplace product matches', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  function setup(environment: 'sandbox' | 'production', credentials: object) {
    const query = jest.fn().mockImplementation(async (sql: string) =>
      sql.startsWith('SELECT environment') ? {rows:[{environment,credentials_ciphertext:'encrypted-settings'}]} : {rows:[],rowCount:1});
    const service = new MarketplaceConnectionsService({query, transaction: (work: (client: unknown) => unknown) => work({query})} as never, {} as never);
    jest.spyOn(service as unknown as {decrypt: () => string}, 'decrypt').mockReturnValue(JSON.stringify(credentials));
    return {service,query};
  }

  it.each(['sandbox','production'] as const)('reads listings with exact SKU in %s',async environment=>{
    const {service}=setup(environment,{merchantId:'shop-id',username:'shop-id',password:'test-password',userAgent:'trex_dev'});
    const mock=jest.fn().mockResolvedValue(new Response(JSON.stringify({listings:[{merchantSku:'A+B',availableStock:0,price:123.5},{merchantSku:'B'}]})));
    global.fetch=mock;
    const result=await service.catalog('HEPSIBURADA',0,'A+B',true);
    const url=new URL(mock.mock.calls[0][0]);
    expect(url.host).toBe(environment==='sandbox'?'listing-external-sit.hepsiburada.com':'listing-external.hepsiburada.com');
    expect(url.searchParams.get('merchantSkuList')).toBe('A+B');
    expect(result.products).toMatchObject([{sku:'A+B',storeListing:{stock:0,price:123.5}}]);
  });
  it('uses the Hepsiburada test catalog endpoint and the saved developer username', async () => {
    const {service} = setup('sandbox',{merchantId:'shop-id',username:'test-user',password:'test-password',userAgent:'trex_dev'});
    const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      success:true,data:[{merchantSku:'TEA-01',hbSku:'HB-01'}],totalElements:65,
    }),{status:200}));
    global.fetch = fetchMock;
    const result = await service.catalog('HEPSIBURADA',0);
    const [request, options] = fetchMock.mock.calls[0];
    expect(String(request)).toBe('https://mpop-sit.hepsiburada.com/product/api/products/products-by-merchant-and-status?merchantId=shop-id&productStatus=MATCHED&version=1&page=0&size=50');
    expect(options.headers['User-Agent']).toBe('trex_dev');
    expect(result).toMatchObject({environment:'sandbox',products:[{sku:'TEA-01',externalId:'HB-01'}],hasNext:true});
  });

  it('checks subsequent SIT catalog pages when the requested SKU is not on the first page',async()=>{
    const {service} = setup('sandbox',{merchantId:'shop-id',username:'test-user',password:'test-password'});
    const reply = (merchantSku:string)=>new Response(JSON.stringify({success:true,data:[{merchantSku}],totalElements:101}),{status:200});
    const fetchMock=jest.fn().mockResolvedValueOnce(reply('OTHER')).mockResolvedValueOnce(reply('TEA-01'));
    global.fetch=fetchMock;
    const result=await service.catalog('HEPSIBURADA',0,'TEA-01');
    expect(result.products).toEqual([{sku:'TEA-01',name:'TEA-01',barcode:null,externalId:null}]);
    expect(String(fetchMock.mock.calls[1][0])).toContain('page=1&size=100');
    expect(result.hasNext).toBe(false);
  });

  it('keeps sold-out stock and the listing price visible for live Hepsiburada comparisons',async()=>{
    const {service}=setup('production',{merchantId:'shop-id',username:'test-user',password:'test-password'});
    global.fetch=jest.fn().mockResolvedValue(Response.json({listings:[
      {MerchantSku:'TEA-01',AvailableStock:0,Price:749.99},
      {MerchantSku:'TEA-02',AvailableStock:-1,Price:null},
    ]}));
    const {products}=await service.catalog('HEPSIBURADA',0);
    expect(products.map(product=>product.storeListing)).toEqual([
      {stock:0,price:749.99},{stock:null,price:null},
    ]);
  });

  it('prevents saving an n11 SKU absent from the selected store', async () => {
    const {service,query} = setup('production',{apiKey:'test-key',apiSecret:'test-secret'});
    const fetchMock = jest.fn().mockImplementation(async () => new Response(JSON.stringify({content:[],totalElements:0}),{status:200}));
    global.fetch = fetchMock;
    const result = await service.catalog('N11',0);
    expect(result.products).toEqual([]);
    await expect(service.saveMatch('N11','TEA-01','product-id',result.revision,{} as never)).rejects.toThrow('ürün listesinde bulunamadı');
    expect(String(fetchMock.mock.calls[1][0])).toContain('stockCode=TEA-01');
    expect(query.mock.calls.some(([sql])=>sql.startsWith('INSERT INTO marketplace_product_matches'))).toBe(false);
  });

  it('searches by the store SKU and returns only the exact product', async () => {
    const {service} = setup('production',{apiKey:'test-key',apiSecret:'test-secret'});
    const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      content:[{stockCode:'TEA-01',title:'Trex Tea',n11ProductId:100},{stockCode:'TEA-010'}],totalElements:2,
    }),{status:200}));
    global.fetch = fetchMock;
    const result = await service.catalog('N11',0,' TEA-01 ');
    expect(String(fetchMock.mock.calls[0][0])).toContain('stockCode=TEA-01');
    expect(result.products).toEqual([{sku:'TEA-01',name:'Trex Tea',externalId:'100',barcode:null}]);
  });

  it('saves and removes a match scoped to the selected store and environment', async () => {
    const {service,query} = setup('sandbox',{merchantId:'shop-id',username:'test-user',password:'test-password'});
    global.fetch = jest.fn().mockImplementation(async () => new Response(JSON.stringify({
      success:true,data:[{merchantSku:'TEA-01'}],totalElements:1,
    }),{status:200}));
    const {revision} = await service.catalog('HEPSIBURADA',0);
    const actor = {id:'director-id'} as never;
    await expect(service.saveMatch('HEPSIBURADA','TEA-01','trex-id',revision,actor))
      .resolves.toEqual({sku:'TEA-01',productId:'trex-id'});
    await expect(service.removeMatch('HEPSIBURADA','TEA-01','trex-id',revision,actor))
      .resolves.toEqual({sku:'TEA-01'});
    const expected = ['HEPSIBURADA','sandbox',expect.stringMatching(/^[0-9a-f]{64}$/),'TEA-01','trex-id'];
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO marketplace_product_matches'), expected);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('AND product_id=$5'), expected);
    await expect(service.removeMatch('HEPSIBURADA','TEA-01','trex-id','stale-revision',actor)).rejects.toThrow('Mağaza ayarları değişti');
  });

  it.each([undefined,'old-id'])('rejects stale mappings without audit writes (%s)',async previous=>{
    const {service,query}=setup('sandbox',{merchantId:'shop-id',username:'test-user',password:'test-password'});
    global.fetch=jest.fn().mockImplementation(async()=>new Response(JSON.stringify({listings:[{merchantSku:'TEA'}]})));
    const {revision}=await service.catalog('HEPSIBURADA',0,undefined,true);
    const original=query.getMockImplementation()!;
    query.mockImplementation(async(sql:string)=>/^(INSERT INTO|UPDATE) marketplace_product_matches/.test(sql)?{rows:[],rowCount:0}:original(sql));
    await expect(service.saveMatch('HEPSIBURADA','TEA','new-id',revision,{} as never,true,previous)).rejects.toThrow('başka bir oturumda');
    expect(query.mock.calls.some(([sql])=>sql.includes('INSERT INTO audit_logs'))).toBe(false);
  });
  it('blocks ambiguous merchant SKUs before saving a listing',async()=>{
    const {service}=setup('sandbox',{merchantId:'shop-id',username:'test-user',password:'test-password'});
    global.fetch=jest.fn().mockImplementation(async()=>new Response(JSON.stringify({listings:[{merchantSku:'TEA'},{merchantSku:'TEA'}]})));
    const {revision}=await service.catalog('HEPSIBURADA',0,undefined,true);
    await expect(service.saveMatch('HEPSIBURADA','TEA','new-id',revision,{} as never,true)).rejects.toThrow('birden fazla');
  });
  it('shows stored matches during a marketplace outage', async () => {
    const {service,query} = setup('sandbox',{merchantId:'shop-id',username:'test-user',password:'test-password'});
    const match = {sku:'TEA-01',productId:'trex-id',name:'Trex Tea',localSku:'TEA',status:'ACTIVE'};
    query.mockResolvedValueOnce({rows:[{environment:'sandbox',credentials_ciphertext:'encrypted-settings'}]})
      .mockResolvedValueOnce({rows:[match]});
    const fetchMock = jest.fn().mockRejectedValue(new Error('provider offline'));
    global.fetch = fetchMock;
    await expect(service.listMatches('HEPSIBURADA',0)).resolves.toMatchObject({environment:'sandbox',matches:[match],hasNext:false});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('m.account_key=$3'),['HEPSIBURADA','sandbox',expect.any(String),51,0]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a provider authorization error separately from an empty catalog', async () => {
    const {service} = setup('production',{apiKey:'test-key',apiSecret:'test-secret'});
    global.fetch = jest.fn().mockResolvedValue(new Response(null,{status:401}));
    await expect(service.catalog('N11',0)).rejects.toThrow('HTTP 401');
  });
});
