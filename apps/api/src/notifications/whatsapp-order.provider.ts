import { NotificationDeliveryError } from './notification-delivery-error';

const templates: Record<string,string> = {
  ORDER_PREPARED: 'trex_siparis_hazirlandi',
  ORDER_SHIPPED: 'trex_siparis_kargoda',
  ORDER_DELIVERED: 'trex_siparis_teslim_edildi',
};

function settings() {
  const { WHATSAPP_ACCESS_TOKEN:token, WHATSAPP_PHONE_NUMBER_ID:phoneId, WHATSAPP_API_VERSION:version }=process.env;
  return process.env.WHATSAPP_ORDER_UPDATES==='true' && token && phoneId && version &&
    /^[0-9]+$/.test(phoneId) && /^v[0-9]+\.0$/.test(version) ? {token,phoneId,version} : null;
}

export function whatsappOrderUpdatesReady() { return settings()!==null; }

export async function sendWhatsappOrderUpdate(input:{recipient:string;template:string;orderNumber:string;tracking:string|null}) {
  const connection=settings(), name=templates[input.template];
  if(!connection || !name || !/^[1-9][0-9]{7,14}$/.test(input.recipient) ||
    (input.template==='ORDER_SHIPPED' && !input.tracking)) {
    throw new NotificationDeliveryError('WhatsApp bağlantısı, alıcı veya sipariş şablonu doğrulanamadı.',false);
  }
  const values=[input.orderNumber];
  if(input.template==='ORDER_SHIPPED' && input.tracking)values.push(input.tracking);
  const body={
    messaging_product:'whatsapp', recipient_type:'individual', to:input.recipient, type:'template',
    template:{name,language:{code:'tr'},components:[{type:'body',parameters:values.map(text=>({type:'text',text}))}]},
  };
  let response:Response;
  try {
    response=await fetch('https://graph.facebook.com/'+connection.version+'/'+connection.phoneId+'/messages',{
      method:'POST',headers:{Authorization:'Bearer '+connection.token,'Content-Type':'application/json'},
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10_000),
    });
  }catch{
    throw new NotificationDeliveryError('WhatsApp iletim sonucu doğrulanamadı.',true);
  }
  if(!response.ok){
    const error: {error?:{code?:unknown}} = await response.json().catch(()=>({}));
    const code=typeof error.error?.code==='number'?' / '+error.error.code:'';
    throw new NotificationDeliveryError('WhatsApp isteği HTTP '+response.status+code+' ile sonuçlandı.',response.status>=500);
  }
  const result: {messages?:{id?:unknown}[]} = await response.json().catch(()=>({}));
  const id=result.messages?.[0]?.id;
  if(typeof id!=='string' || !id.startsWith('wamid.')){
    throw new NotificationDeliveryError('WhatsApp ileti numarası alınamadı.',true);
  }
  return id;
}
