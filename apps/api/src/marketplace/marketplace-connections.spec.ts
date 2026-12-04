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

  it('uses the Hepsiburada test listing endpoint and the saved developer username', async () => {
    const {service} = setup('sandbox',{merchantId:'shop-id',username:'test-user',password:'test-password',userAgent:'trex_dev'});
    const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      listings:[{merchantSku:'TEA-01',hepsiburadaSku:'HB-01'}],totalCount:65,
    }),{status:200}));
    global.fetch = fetchMock;
    const result = await service.catalog('HEPSIBURADA',0);
    const [request, options] = fetchMock.mock.calls[0];
    expect(String(request)).toBe('https://listing-external-sit.hepsiburada.com/listings/merchantid/shop-id?limit=50&offset=0');
    expect(options.headers['User-Agent']).toBe('trex_dev');
    expect(result).toMatchObject({environment:'sandbox',products:[{sku:'TEA-01',externalId:'HB-01'}],hasNext:true});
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
      listings:[{merchantSku:'TEA-01'}],totalCount:1,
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
