import { sendWhatsappOrderUpdate } from './whatsapp-order.provider';

describe('WhatsApp order notifications',()=>{
  const env = process.env;
  const fetchOriginal = global.fetch;
  const sample = {recipient:'905387654321',template:'ORDER_SHIPPED',orderNumber:'TEST-01',tracking:'6521575476166'};

  beforeEach(()=>{
    process.env={...env,WHATSAPP_ORDER_UPDATES:'true',WHATSAPP_ACCESS_TOKEN:'test-token',WHATSAPP_PHONE_NUMBER_ID:'1234',WHATSAPP_API_VERSION:'v23.0'};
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

  it('flags a lost provider response for review instead of retrying automatically',async()=>{
    (global.fetch as jest.Mock).mockRejectedValue(new Error('timeout'));
    await expect(sendWhatsappOrderUpdate(sample)).rejects.toMatchObject({uncertain:true});
  });
});
