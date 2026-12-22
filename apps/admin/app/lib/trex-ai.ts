import { managerNavEntryAllowed } from './navigation-access';
import { verifiedCommissionBalances } from './commission-balances';

export type Access={role:'DEALER'|'ADMIN'|'SUPER_ADMIN'; grants?:string[]; menu?:Record<string,boolean>};
type Topic={title:string; tags:string; answer:string; href?:string; resource?:string; live?:'orders'|'balance'|'shipping'|'queue'|'finance'; owner?:boolean};
const dealer:Topic[]=[
 {title:'Son siparişlerim',tags:'siparişim durum liste geçmişi siparişlerimi göster',live:'orders',answer:'En güncel üç kaydı gösteriyorum. Ayrıntılar için Siparişlerim sekmesini açın.'},
 {title:'Nasıl sipariş veririm?',tags:'yeni sipariş oluştur gir ürün ekle paket',answer:'Ürünler sekmesinde ürünü seçin. Yeni Sipariş bölümünde paket boyunu, adedi ve teslimat bilgilerini kontrol edin. Ödeme yöntemini seçip toplamı inceleyin.'},
 {title:'Kargom nerede?',tags:'takip kargo gönderi siparişim nerede teslim takip numaram gönderim yolda',answer:'Kargo Takibi sekmesinden hareketleri inceleyin. Belirli bir gönderi için sorunuza sipariş numarasını ekleyin.',live:'shipping'},
 {title:'Prim bakiyem ne kadar?',tags:'primlerim kazanç bakiye cüzdan kazandım',answer:'Primlerim sekmesinden hareketleri inceleyebilirsiniz. Bakiye tüm dönemlerdeki kullanılabilir tutarı gösterir.',live:'balance'},
 {title:'Alış fiyatlarım nerede?',tags:'bayi fiyat indirim kampanya',answer:'Ürünler sekmesinde hesabınıza özel fiyatları inceleyin. Paket boyunu ve adedi seçtikten sonra sipariş toplamını kontrol edin.'},
 {title:'Online ödeme nasıl yapılır?',tags:'paytr online öde kart',answer:'Yeni Sipariş ekranında Online Öde seçeneğini seçin. PayTR formunda işlemi tamamlayın. Sonuç belirsizse tekrar ödemeden önce Siparişlerim bölümündeki durumu kontrol edin.'},
 {title:'Nasıl destek alırım?',tags:'talep yardım sorun',answer:'Bayi destek ekranından sipariş numarası ve sorun açıklamasıyla talep açabilirsiniz. Şifre veya kart bilgisi eklemeyin.',href:'/bayi-portal/destek'}
];
const staff:Topic[]=[
 {title:'Sipariş özeti',tags:'kaç sipariş bekliyor hazırlanacak onaylanan kargolanan teslim edilen durum',resource:'ORDERS',href:'/siparisler',live:'queue',answer:'Siparişler ekranındaki aşamaları kullanarak ilgili kayıtları açabilirsiniz.'},
 {title:'Yeni sipariş nasıl girilir?',tags:'oluştur satış kanalı bayi siparişi ekle',resource:'ORDERS',href:'/siparisler/yeni',answer:'Satış kanalını seçin. Bayi satışında ilgili bayiyi belirtin. Müşteri, depo, ürün, adet ve ödeme yöntemini kontrol edin. WhatsApp kutusunu yalnızca müşterinin onayı varsa işaretleyin.'},
 {title:'Kargo takibi',tags:'aras takip barkod kargoya gönderi',resource:'ORDERS',href:'/siparisler',answer:'Sipariş detayında Kargo ve Paket bölümünü açın. Kayıt oluşturulması şube kabulünü göstermez. Takip numarasını ve son hareketi kontrol edin.'},
 {title:'Stok kontrolü',tags:'depo rezervasyon stoklar',resource:'STOCK',href:'/stok',answer:'Ürün kodunu ve depoyu kontrol edin. Paketli siparişlerde paket adedi ile paket içeriğini çarparak gereken ana ürün miktarını bulun.'},
 {title:'WhatsApp bildirimleri',tags:'mesaj gönderim bildirimler',resource:'TOOLS',href:'/bildirimler',answer:'Bildirim Merkezi’nde WhatsApp kanalını seçin. Hazırlama, kargo ve teslimat bildirimleri için geçerli telefon ve alıcı onayı gerekir. Sonucu belirsiz mesajı tekrar göndermeden önce teslim kaydını kontrol edin.'},
 {title:'Prim raporu',tags:'hakediş primler bayi prim iade',resource:'COMMISSIONS',href:'/primler',answer:'Primler bölümünde dönemi ve hak sahibini kontrol edin. İadeleri ve daha önce yapılan ödemeleri ayrı değerlendirin.'},
 {title:'Finans raporu',tags:'finans',owner:true,href:'/finans',live:'finance',answer:'Bugün, bu hafta veya bu ay için nakit özeti'},
 {title:'Satış raporları',tags:'ciro gelir satış raporu',owner:true,href:'/raporlar/satis',answer:'Satış raporunda dönem ve kanalı seçin. Karşılaştırma yaparken aynı tarih aralığını ve para birimini kullanın.'},
 {title:'Sistem durumu',tags:'sağlık veritabanı bağlantı api',owner:true,href:'/yonetim/sistem-durumu',answer:'Sistem Durumu ekranında servis bağlantılarını kontrol edin. Bir servis yanıt vermiyorsa aynı işlemi tekrarlamadan önce kayıtlarını inceleyin.'}
];
export function topics(a:Access):Topic[]{
 if(a.role==='DEALER')return dealer;
 if(a.role==='SUPER_ADMIN')return staff;
 if(a.role!=='ADMIN')return [];
 return staff.filter(t=>!t.owner && (a.grants ? managerNavEntryAllowed(t.href!,t.resource,a.grants) : !!a.menu && (t.resource==='COMMISSIONS'||a.menu[t.resource!]!==false)));
}
function normalize(s:string){return s.toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/ı/g,'i');}
function words(s:string){return normalize(s).split(/[^a-z]+/).filter(w=>w.length>=3&&!['nasil','nerede','icin','olan','kadar','benim','bana'].includes(w))}
// Match the question against authorized examples using Turkish character n-gram TF-IDF.
function features(s:string){
 const set=new Set<string>();
 for(const w of words(s)){
  set.add(w);
  const word='^'+w;
  for(let i=0;i+3<=word.length;i++)set.add('#'+word.slice(i,i+3));
 }
 return [...set];
}
export function matchTopic(q:string,allowed:Topic[]){
 const docs=allowed.map(t=>({t,terms:new Set(features(t.title+' '+t.tags))}));
 const query=features(q);
 const weight=(term:string)=>Math.pow(1+Math.log((1+docs.length)/(1+docs.filter(d=>d.terms.has(term)).length)),2);
 let best:Topic|undefined,score=0.14;
 for(const {t,terms} of docs){
  if(t.title===q)return t;
  const overlap=query.filter(k=>terms.has(k));
  if(overlap.length<3&&!overlap.some(k=>!k.startsWith('#')))continue;
  const sum=(keys:string[])=>keys.reduce((total,k)=>total+weight(k),0);
  const rank=sum(overlap)/Math.sqrt(sum(query)*sum([...terms]));
  if(rank>score){score=rank;best=t}
 }
 return best;
}
export const stages:Record<string,string>={PENDING_PAYMENT:'Onay bekleyen',PAID:'Onaylanan',PROCESSING:'Hazırlanan',REGISTERED:'Kargo kaydı hazır',SHIPPED:'Kargolanan',DELIVERED:'Teslim edilen',CARRIER_RETURN:'Kargo iadesi',REFUNDED:'İade edilen',CANCELLED:'İptal edilen'};
export type Answer={period?:'day'|'week'|'month';text:string;href?:string;rows?:[string,string][]};
type Read=(path:'/admin/finance/dashboard'|'/admin/finance/dashboard?period=week'|'/admin/finance/dashboard?period=month'|'/dealer-portal/orders'|'/dealer-portal/shipments'|'/dealer-portal/commission-balances'|'/admin/orders/queue-counts')=>Promise<unknown>;
export async function answer(q:string,a:Access,read:Read):Promise<Answer>{
 if(/\b(sil|iptal et|onayla|gonder|degistir|duzenle|ode|aktar|kaydet|olustur|iade et|hazirla)\b/.test(normalize(q))&&!normalize(q).includes('nasil'))return {text:'Yalnızca bilgi verebilirim. Herhangi bir işlem yapılmadı.'};
 const allowed=topics(a);
 const query=normalize(q);
 if(a.role==='DEALER' && /\b(?:(?:baska|diger|tum|butun|baska bir|diger bir)\s+bayi|bayiler|bayi kodu|app-[a-z0-9]{6,})/.test(query))
   return {text:'Yalnızca kendi bayi hesabınıza ait sipariş, kargo ve prim bilgilerini gösterebilirim.'};
 const finance=/\b(finans|nakit|gelir gider|bekleyen tahsilat)/.test(query);
 const restricted=staff.some(topic=>!allowed.includes(topic)&&query.includes(normalize(topic.title)));
 if(restricted || (a.role!=='SUPER_ADMIN' && /\b(sistem durum|satis rapor)/.test(query)) || (finance && a.role!=='SUPER_ADMIN'))
   return {text:'Bu konuda panel yetkileriniz kapsamında bilgi sunamıyorum.'};
 const t=finance ? allowed.find(item=>item.live==='finance') : matchTopic(q,allowed);
 if(!t)return {text:'Bu konuda doğrulanmış bir yanıt bulamadım. Aşağıdaki konulardan birini seçebilirsiniz.'};
 const result:Answer={text:t.answer,href:t.href};
 if(t.live==='finance'){
  if(a.role!=='SUPER_ADMIN')return {text:'Bu rapor yalnızca müdüre açıktır.'};
  const week=/\bbu hafta/.test(query),month=/\bbu ay(?:in|ki|da)?\b/.test(query);
  const period=week?'week':month?'month':'day';
  const label=week?'Bu hafta':month?'Bu ay':'Bugün';
  const rest=query.replace(/\bbu (?:hafta(?:nin|ki|da)?|ay(?:in|ki|da)?)\b/g,' ');
  if((week&&month)||((week||month)&&/\bbugun/.test(rest))||
     /\d|[$€£]|\b(dun|yarin|ay\b|ayin|aylik|gecen|onceki|hafta|yil|sene|donem|tarih|son\b|euro|eur\b|usd|dolar|gbp|sterlin|chf|frank|ocak|subat|mart|nisan|mayis|haziran|temmuz|agustos|eylul|ekim|kasim|aralik)/.test(rest))
   return {...result,text:'Bugün, bu hafta veya bu ay için TL nakit özeti sorabilirsiniz. Diğer dönemler için Finans ekranını açın.'};
  const data=await read(period==='day'?'/admin/finance/dashboard':period==='week'?'/admin/finance/dashboard?period=week':'/admin/finance/dashboard?period=month');
  const invalid={...result,text:'Finans tutarları doğrulanamadı. Finans ekranını kontrol edin.'};
  if(!data || typeof data!=='object' || Array.isArray(data))return invalid;
  if((period!=='day'||'period' in data)&&(!('period' in data)||data.period!==period))return invalid;
  const values:bigint[]=[];
  for(const key of ['income','expense','net','pending_collection']){
   const raw=(data as Record<string,unknown>)[key];
   if(typeof raw!=='string'||! /^-?\d{1,20}(?:\.\d{1,2}0*)?$/.test(raw))return invalid;
   const [whole,fraction='']=raw.replace('-','').split('.');
   values.push(BigInt(whole+fraction.padEnd(2,'0').slice(0,2))*(raw.startsWith('-')?-1n:1n));
  }
  if(values[0]-values[1]!==values[2])return invalid;
  const labels=[label+' giriş',label+' çıkış',label+' net nakit','Bekleyen tahsilat · Tüm dönemler'];
  result.period=period;
  result.text='Finans · '+label+' · TL · Türkiye saati';
  result.rows=values.map((v,i)=>{
   const n=v<0n?-v:v;
   return [labels[i],(v<0n?'-':'')+(n/100n).toLocaleString('tr-TR')+','+String(n%100n).padStart(2,'0')+' TL'];
  });
  return result;
 }
 if(t.live && /\b(bugun|dun|aylik|bu ay|gecen|hafta|yillik)\b/.test(normalize(q)))return {text:'Bu sorguda tarih filtresi desteklenmiyor. Dönem seçerek ilgili panel ekranından kontrol edin.',href:t.href};
 if(t.live==='orders'){
  const data=await read('/dealer-portal/orders');
  if(!Array.isArray(data))throw Error();
  const id=q.match(/\b\d{8}-\d{6}\b/)?.[0];
  if(!id&&/\d/.test(q))return {text:'Sipariş numarasını YYYYMMDD-000001 biçiminde yazın.'};
  const items=data.filter(s=>!id||s.order_number===id).sort((x,y)=>Date.parse(y.created_at)-Date.parse(x.created_at));
  if(!items.length)return {text:'Hesabınızda bu sorguya uygun sipariş bulunamadı.'};
  result.text='Siparişlerim · '+(id?'Sipariş durumu':'Son kayıtlar');
  result.rows=items.slice(0,3).map(s=>[s.order_number,({PENDING_PAYMENT:'Ödeme bekliyor',PAID:'Onaylandı',PROCESSING:'Hazırlanıyor',REGISTERED:'Kargo kaydı açıldı',CARRIER_RETURN:'Kargo iadesi',SHIPPED:'Kargoda',DELIVERED:'Teslim edildi',REFUNDED:'İade edildi',CANCELLED:'İptal edildi'} as Record<string,string>)[s.status]??'Sipariş detayına bakın']);
 }
 if(t.live==='balance'){
  const balances=verifiedCommissionBalances(await read('/dealer-portal/commission-balances'));
  result.rows=balances.map(b=>[b.currency,Number(b.amount).toLocaleString('tr-TR',{minimumFractionDigits:2})]);
 }
 if(t.live==='shipping'){
  const data=await read('/dealer-portal/shipments');
  if(!Array.isArray(data))throw Error();
  const id=q.match(/\b\d{8}-\d{6}\b/)?.[0];
  if(!id&&/\d/.test(q))return {text:'Sipariş numarasını YYYYMMDD-000001 biçiminde yazın.'};
  const items=data.filter(s=>!id||s.order_number===id).sort((x,y)=>Date.parse(y.created_at)-Date.parse(x.created_at));
  if(!items.length)return {text:'Hesabınızda bu sorguya uygun gönderi bulunamadı.'};
  result.rows=items.slice(0,3).map(s=>[s.order_number,[({IN_TRANSIT:'Yolda',DELIVERED:'Teslim edildi',CREATED:'Kayıt açıldı',CARRIER_RETURN:'Kargo iadesi',FAILED:'İşlem başarısız',CANCELLED:'İptal edildi'} as Record<string,string>)[s.status]??'Durumu kontrol edin',s.tracking_number].filter(Boolean).join(' · ')]);
 }
 if(t.live==='queue'){
  const data=await read('/admin/orders/queue-counts');
  if(!Array.isArray(data)||data.some(r=>!r||!Object.hasOwn(stages,r.stage)||!Number.isSafeInteger(r.count)||r.count<0)||new Set(data.map(r=>r.stage)).size!==data.length)throw Error();
  result.rows=data.map(r=>[stages[r.stage],String(r.count)]);
  result.text=result.rows.length?'Siparişler · Tüm dönemler':'Gösterilecek sipariş aşaması bulunamadı.';
 }
 return result;
}
