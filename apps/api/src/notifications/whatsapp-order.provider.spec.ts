import { sendWhatsappOrderUpdate, whatsappOrderUpdatesReady } from './whatsapp-order.provider';

describe('WhatsApp order notifications',()=>{
  const env = process.env;
  const fetchOriginal = global.fetch;
  const sample = {recipient:'905387654321',template:'ORDER_SHIPPED',orderNumber:'TEST-01',tracking:'6521575476166'};

  beforeEach(()=>{
    process.env={...env,WHATSAPP_ORDER_UPDATES:'true',WHATSAPP_PROVIDER:'meta',WHATSAPP_ACCESS_TOKEN:'test-token',WHATSAPP_PHONE_NUMBER_ID:'1234',WHATSAPP_API_VERSION:'v23.0'};
    global.fetch=jest.fn();
  });

  afterEach(()=>{process.env=env;global.fetch=fetchOriginal;});

  it('uses the shipping template with the order number and carrier tracking number',async()=>{
    (global.fetch as jest.Mock).mockResolvedValue({ok:true,json:async()=>({messages:[{id:'wamid.sample'}]})});
    await expect(sendWhatsappOrderUpdate(sample)).resolves.toBe('wamid.sample');
    const [url,options]=(global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v23.0/1234/messages');
    expect(JSON.parse(options.body)).toMatchObject({to:sample.recipient,template:{name:'trex_siparis_kargoda',components:[{type:'body',parameters:[
      {type:'text',text:sample.orderNumber},{type:'text',text:sample.tracking},
    ]}]}});
  });

  it('prevents shipping messages without tracking or an enabled account',async()=>{
    await expect(sendWhatsappOrderUpdate({...sample,tracking:null})).rejects.toMatchObject({uncertain:false});
    process.env.WHATSAPP_ORDER_UPDATES='false';
    await expect(sendWhatsappOrderUpdate(sample)).rejects.toMatchObject({uncertain:false});
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each(['TEST-01','not a tracking number','https://example.com/1'])('blocks unsafe carrier tracking content %s before sending',async tracking=>{
    await expect(sendWhatsappOrderUpdate({...sample,tracking})).rejects.toMatchObject({uncertain:false});
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['ORDER_PREPARED','trex_siparis_hazirlandi'],
    ['ORDER_DELIVERED','trex_siparis_teslim_edildi'],
  ])('uses only the order number for %s',async (template,name)=>{
    (global.fetch as jest.Mock).mockResolvedValue({ok:true,json:async()=>({messages:[{id:'wamid.sample'}]})});
    await sendWhatsappOrderUpdate({...sample,template,tracking:null});
    const options=(global.fetch as jest.Mock).mock.calls[0][1];
    expect(JSON.parse(options.body).template).toMatchObject({
      name,components:[{type:'body',parameters:[{type:'text',text:sample.orderNumber}]}],
    });
  });

  it('rejects unsupported template names before reaching the provider',async()=>{
    await expect(sendWhatsappOrderUpdate({...sample,template:'toString'})).rejects.toMatchObject({uncertain:false});
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('flags a lost provider response for review instead of retrying automatically',async()=>{
    (global.fetch as jest.Mock).mockRejectedValue(new Error('timeout'));
    await expect(sendWhatsappOrderUpdate(sample)).rejects.toMatchObject({uncertain:true});
  });

  describe('YCloud', () => {
    beforeEach(() => {
      process.env.WHATSAPP_PROVIDER = 'ycloud';
      process.env.YCLOUD_API_KEY = 'test-ycloud-key';
      process.env.YCLOUD_WHATSAPP_FROM = '+905001234567';
    });

    it('sends an approved Turkish template to the E.164 recipient with the YCloud key', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'ycloud-message-id', wamid: 'wamid.ycloud', status: 'sent' }),
      });
      await expect(sendWhatsappOrderUpdate(sample)).resolves.toBe('wamid.ycloud');
      const [url, options] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toBe('https://api.ycloud.com/v2/whatsapp/messages/sendDirectly');
      expect(options.headers).toEqual({ 'X-API-Key': 'test-ycloud-key', 'Content-Type': 'application/json' });
      expect(JSON.parse(options.body)).toMatchObject({
        from: '+905001234567',
        to: '+' + sample.recipient,
        type: 'template',
        template: {
          name: 'trex_siparis_kargoda',
          language: { code: 'tr' },
          components: [{ type: 'body', parameters: [
            { type: 'text', text: sample.orderNumber },
            { type: 'text', text: sample.tracking },
          ] }],
        },
      });
    });

    it('stays disabled if the selected provider is missing its sender settings', async () => {
      delete process.env.YCLOUD_WHATSAPP_FROM;
      expect(whatsappOrderUpdatesReady()).toBe(false);
      await expect(sendWhatsappOrderUpdate(sample)).rejects.toMatchObject({ uncertain: false });
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('does not report a failed or merely accepted message as sent', async () => {
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'ycloud-failed', status: 'failed' }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'ycloud-pending', status: 'accepted' }) });
      await expect(sendWhatsappOrderUpdate(sample)).rejects.toMatchObject({ uncertain: false });
      await expect(sendWhatsappOrderUpdate(sample)).rejects.toMatchObject({ uncertain: true });
    });
  });
});
