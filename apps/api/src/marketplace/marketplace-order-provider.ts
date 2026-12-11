import { ServiceUnavailableException } from '@nestjs/common';
import type { MarketplaceConnectionsService } from './marketplace-connections.service';

type Connection=Awaited<ReturnType<MarketplaceConnectionsService['getConnection']>>;
type Json=Record<string,unknown>;
type Delivery = {name:string; phone:string; city:string; district:string; address:string; email:string|null; postalCode:string|null};
export type OrderLine={
  delivery?:Delivery|null; unit_cents?:number|null; line_cents?:number|null;
  external_id:string;order_number:string;package_number:string|null;remote_status:string|null;
  ordered_at:string|null;sku:string|null;product_name:string|null;quantity:number;tracking_code:string|null;carrier_barcode:string|null;
};

const object=(value:unknown):Json=>value && typeof value==='object' && !Array.isArray(value) ? value as Json : {};
function str(value:unknown,max=200) {
  if(typeof value!=='string' && !(typeof value==='number' && Number.isSafeInteger(value)))return null;
  return String(value).trim().slice(0,max)||null;
}
function timestamp(value:unknown) {
  const millis=typeof value==='number'?value:typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(millis) && Math.abs(millis)<=8640000000000000 ? new Date(millis).toISOString() : null;
}
function delivery(row:Json, hb:boolean):Delivery|null {
  if (!hb && (row.micro === true || row.deliveryAddressType || row.shipmentMethod === 2 || row.shipmentMethod === "2")) return null;
  const address = hb ? row : object(row.shippingAddress);
  const name = str(hb ? address.recipientName : address.fullName);
  const phone = str(hb ? address.phoneNumber : address.gsm ?? address.phone);
  const city = str(hb ? address.shippingCity : address.city);
  const district = str(hb ? address.shippingTown : address.district);
  const line = str(hb ? address.shippingAddressDetail : address.fullAddress ?? address.address, 1200);
  if (!name || !phone || !city || !district || !line) return null;
  return {name,phone,city,district,address:line,email:str(row.email ?? row.customerEmail),
    postalCode:str(hb ? address.shippingPostalCode : address.postalCode,20)};
}
function unitCents(line:Json,row:Json,hb:boolean):number|null {
  const price = hb ? object(line.unitPrice) : {amount:line.sellerInvoiceAmount,currency:line.currencyCode ?? line.currency ?? row.currencyCode ?? row.currency ?? 'TRY'};
  if (price.currency !== 'TRY') return null;
  const amount = price.amount;
  if ((typeof amount !== 'string' && typeof amount !== 'number') || !/^\d{1,10}(\.\d{1,2})?$/.test(String(amount))) return null;
  return Math.round(Number(amount)*100);
}

export function normalizeMarketplaceOrders(provider:Connection['provider'], data:unknown) {
  const body=object(data);
  const rows=provider==='HEPSIBURADA' ? body.items ?? body.Items : body.content;
  if(!Array.isArray(rows))throw new ServiceUnavailableException('Pazaryeri sipariş listesi tanınan biçimde dönmedi.');
  const lines:OrderLine[]=[];
  let rejected=0;
  for(const unknownRow of rows){
    const row=object(unknownRow);
    const hb=provider==='HEPSIBURADA';
    const orderNumber=str(row.orderNumber ?? row.OrderNumber);
    const packageNumber=hb ? str(row.packageNumber ?? row.PackageNumber) : str(row.id);
    const sourceLines=hb?[row]:row.lines;
    if(!orderNumber || !Array.isArray(sourceLines) || !sourceLines.length){rejected++;continue;}
    for(const rawLine of sourceLines){
      const line=object(rawLine);
      const id=str(hb ? line.id ?? line.Id ?? line.lineItemId : line.orderLineId);
      const quantity=Number(line.quantity);
      if(!id || !Number.isInteger(quantity) || quantity<1 || quantity>2147483647){rejected++;continue;}
      lines.push({external_id:hb?id:orderNumber+':'+id,order_number:orderNumber,package_number:packageNumber,
        remote_status:str(hb ? row.status : row.shipmentPackageStatus),ordered_at:timestamp(row.orderDate),
        sku:str(hb ? line.merchantSku : line.stockCode),product_name:str(hb ? line.name : line.productName,300),
        quantity,delivery:delivery(row,hb),unit_cents:hb?unitCents(line,row,true):null,line_cents:hb?null:unitCents(line,row,false),tracking_code:str(hb ? row.cargoTrackingNumber : row.cargoSenderNumber),
        carrier_barcode:hb?null:str(row.cargoTrackingNumber,64)});
    }
  }
  return {lines,rejected,rowCount:rows.length,totalCount:Number(body.totalCount ?? body.TotalCount ?? body.totalElements),totalPages:Number(body.totalPages)};
}

export async function getMarketplaceOrderPage(connection:Connection,page:number,signal:AbortSignal) {
  const {provider,environment,credentials}=connection;
  const size=50;
  const headers:Record<string,string>={Accept:'application/json'};
  let url:URL;
  if(provider==='HEPSIBURADA'){
    const host=environment==='sandbox'?'oms-external-sit.hepsiburada.com':'oms-external.hepsiburada.com';
    url=new URL('https://'+host+'/orders/merchantid/'+encodeURIComponent(credentials.merchantId.trim()));
    url.search=new URLSearchParams({limit:String(size),offset:String(page*size)}).toString();
    headers.Authorization='Basic '+Buffer.from(credentials.username.trim()+':'+credentials.password).toString('base64');
    headers['User-Agent']=credentials.userAgent?.trim()||'TREX-Admin/1.0';
  }else{
    if(environment!=='production')throw new ServiceUnavailableException('n11 sipariş servisi yalnız canlı mağaza ortamında kullanılabilir.');
    url=new URL('https://api.n11.com/rest/delivery/v1/shipmentPackages');
    url.search=new URLSearchParams({page:String(page),size:String(size)}).toString();
    headers.appKey=credentials.apiKey.trim();
    headers.appSecret=credentials.apiSecret.trim();
  }
  let response:Response;
  try { response=await fetch(url,{headers,redirect:'manual',signal}); }
  catch { throw new ServiceUnavailableException('Pazaryeri sipariş servisine ulaşılamadı.'); }
  if(!response.ok){
    await response.body?.cancel();
    throw new ServiceUnavailableException('Pazaryeri sipariş sorgusu HTTP '+response.status+' ile sonuçlandı.');
  }
  let body:unknown;
  try { body=await response.json(); } catch { throw new ServiceUnavailableException('Pazaryeri sipariş yanıtı okunamadı.'); }
  const result=normalizeMarketplaceOrders(provider,body);
  const hasNext=result.rowCount>0 && (Number.isFinite(result.totalPages) ? page+1<result.totalPages :
    Number.isFinite(result.totalCount) ? (page+1)*size<result.totalCount : result.rowCount>=size);
  return {...result,hasNext};
}

export async function prepareN11OrderLine(connection:Connection,lineId:number){
  if(connection.provider!=='N11'||connection.environment!=='production'||!Number.isSafeInteger(lineId)||lineId<1){
    throw new ServiceUnavailableException('n11 sipariş kalemi doğrulanamadı.');
  }
  let response:Response;
  try {
    response=await fetch('https://api.n11.com/rest/order/v1/update',{
      method:'PUT',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{appKey:connection.credentials.apiKey.trim(),appSecret:connection.credentials.apiSecret.trim(),'Content-Type':'application/json'},
      body:JSON.stringify({lines:[{lineId}],status:'Picking'}),
    });
  }catch{
    throw new ServiceUnavailableException('n11 onay sonucu alınamadı. Yeniden işlem yapmadan önce mağaza siparişlerini çekin.');
  }
  if(!response.ok){
    await response.body?.cancel().catch(()=>{});
    throw new ServiceUnavailableException('n11 sipariş onayı HTTP '+response.status+' ile sonuçlandı.');
  }
  const body=object(await response.json().catch(()=>null));
  if(!Array.isArray(body.content)||body.content.length!==1){
    throw new ServiceUnavailableException('n11 onay sonucu doğrulanamadı. İşlemden önce siparişleri yeniden çekin.');
  }
  const outcome=object(body.content[0]);
  if(String(outcome.lineId)!==String(lineId)||outcome.status!=='SUCCESS'){
    throw new ServiceUnavailableException('n11 sipariş kaleminin onaylandığını doğrulamadı. Güncel durumu mağazadan çekin.');
  }
}

export async function getHepsiburadaPackageCargo(connection: Connection, packageNumber: string, label = false) {
  const { credentials, environment } = connection;
  const host = environment === 'sandbox' ? 'oms-external-sit.hepsiburada.com' : 'oms-external.hepsiburada.com';
  const url = 'https://' + host + '/packages/merchantid/' + encodeURIComponent(credentials.merchantId.trim())
    + '/packagenumber/' + encodeURIComponent(packageNumber) + (label ? '/labels?format=pdf' : '');
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: {
      Accept: 'application/json',
      Authorization: 'Basic ' + Buffer.from(credentials.username.trim() + ':' + credentials.password).toString('base64'),
      'User-Agent': credentials.userAgent?.trim() || 'TREX-Admin/1.0',
    },
  }).catch(() => { throw new ServiceUnavailableException('Hepsiburada paket servisine ulaşılamadı.'); });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ServiceUnavailableException('Hepsiburada paket sorgusu HTTP ' + response.status + ' ile sonuçlandı.');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (label) {
    const data = object(payload);
    if (!Array.isArray(data.data) || !data.data.length || data.data.length > 30) {
      throw new ServiceUnavailableException('Hepsiburada bu paket için resmî PDF etiket döndürmedi.');
    }
    const labels = data.data.map((value: unknown) => {
      if (typeof value !== 'string' || value.length > 4_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
        || !Buffer.from(value, 'base64').subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        throw new ServiceUnavailableException('Hepsiburada PDF etiketi doğrulanamadı.');
      }
      return value;
    });
    return { packageNumber, environment, labels };
  }
  const data = object(Array.isArray(payload) && payload.length === 1 ? payload[0] : payload);
  if (str(data.packageNumber ?? data.PackageNumber) !== packageNumber) {
    throw new ServiceUnavailableException('Hepsiburada yanıtındaki paket numarası doğrulanamadı.');
  }
  return {
    packageNumber, environment,
    barcode: str(data.barcode ?? data.Barcode),
    carrier: str(data.cargoCompany ?? data.CargoCompany),
    trackingNumber: str(data.cargoTrackingNumber ?? data.CargoTrackingNumber ?? data.trackingNumber),
  };
}
