import { NotificationDeliveryError } from './notification-delivery-error';

const templates = {
  ORDER_PREPARED: 'trex_siparis_hazirlandi',
  ORDER_SHIPPED: 'trex_siparis_kargoda',
  ORDER_DELIVERED: 'trex_siparis_teslim_edildi',
} as const;

const phoneNumber = /^[1-9][0-9]{7,14}$/;

function settings() {
  const env = process.env;
  if (env.WHATSAPP_ORDER_UPDATES !== 'true') return null;
  if (env.WHATSAPP_PROVIDER === 'ycloud') {
    const token = env.YCLOUD_API_KEY?.trim();
    const from = env.YCLOUD_WHATSAPP_FROM?.trim();
    if (!token || !from || !from.startsWith('+') || !phoneNumber.test(from.slice(1))) return null;
    return { provider: 'ycloud' as const, token, from };
  }
  if (env.WHATSAPP_PROVIDER && env.WHATSAPP_PROVIDER !== 'meta') return null;
  const { WHATSAPP_ACCESS_TOKEN: token, WHATSAPP_PHONE_NUMBER_ID: phoneId, WHATSAPP_API_VERSION: version } = env;
  return token && phoneId && version && /^[0-9]+$/.test(phoneId) && /^v[0-9]+\.0$/.test(version)
    ? { provider: 'meta' as const, token, phoneId, version }
    : null;
}

export function whatsappOrderUpdatesReady() {
  return settings() !== null;
}

export async function sendWhatsappOrderUpdate(input: { recipient: string; template: string; orderNumber: string; tracking: string | null }) {
  const connection = settings();
  const name = Object.hasOwn(templates,input.template) ? templates[input.template as keyof typeof templates] : null;
  const tracking = input.tracking?.trim();
  const shipping = input.template === 'ORDER_SHIPPED';
  if (!connection || !name || !phoneNumber.test(input.recipient) ||
      (shipping && (!tracking || !/^[A-Za-z0-9-]{1,64}$/.test(tracking) || tracking === input.orderNumber))) {
    throw new NotificationDeliveryError('WhatsApp bağlantısı, alıcı veya sipariş şablonu doğrulanamadı.', false);
  }

  const values = [input.orderNumber];
  if (shipping && tracking) values.push(tracking);
  const template = {
    name,
    language: { code: 'tr' },
    components: [{ type: 'body', parameters: values.map(text => ({ type: 'text', text })) }],
  };
  const request = connection.provider === 'ycloud'
    ? {
        url: 'https://api.ycloud.com/v2/whatsapp/messages/sendDirectly',
        headers: { 'X-API-Key': connection.token } as Record<string, string>,
        body: { from: connection.from, to: '+' + input.recipient, type: 'template', template },
      }
    : {
        url: 'https://graph.facebook.com/' + connection.version + '/' + connection.phoneId + '/messages',
        headers: { Authorization: 'Bearer ' + connection.token } as Record<string, string>,
        body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: input.recipient, type: 'template', template },
      };

  let response: Response;
  try {
    response = await fetch(request.url, {
      method: 'POST',
      headers: { ...request.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new NotificationDeliveryError('WhatsApp iletim sonucu doğrulanamadı.', true);
  }

  const result: { error?: { code?: unknown }; status?: unknown; wamid?: unknown; messages?: { id?: unknown }[] } =
    await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = typeof result?.error?.code === 'number' ? ' / ' + result.error.code : '';
    throw new NotificationDeliveryError('WhatsApp isteği HTTP ' + response.status + code + ' ile sonuçlandı.', response.status >= 500);
  }
  if (connection.provider === 'ycloud' && result?.status === 'failed') {
    throw new NotificationDeliveryError('YCloud WhatsApp iletimini reddetti.', false);
  }
  const id = connection.provider === 'ycloud' ? result?.wamid : result?.messages?.[0]?.id;
  if (typeof id !== 'string' || !id.startsWith('wamid.')) {
    throw new NotificationDeliveryError('WhatsApp ileti numarası alınamadı.', true);
  }
  return id;
}
