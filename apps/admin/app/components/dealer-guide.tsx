import s from './dealer-guide.module.css';

export const targets = [
 {name:'Bronz',orders:0,sales:0},
 {name:'Gümüş',orders:10,sales:20000},
 {name:'Altın',orders:50,sales:100000}
] as const;

export function badgeFor(orders:number,sales:number){
 return [...targets].reverse().find(t=>orders>=t.orders&&sales>=t.sales)??targets[0];
}
export function DealerGuide({name,current}:{name?:string|null;current?:string}){
 return <details className={s.guide}>
  <summary>Rozet ve bayilik seviyesi ne işe yarar?</summary>
  <section>
   <h3>Bayilik seviyesi{name?' · '+name:''}</h3>
   <p>Şirketin belirlediği seviye, ürün için o seviyeye tanımlanan alış fiyatını belirler. Bayiye veya fiyat grubuna özel fiyat varsa öncelik o fiyattadır. Sipariş vermeden önce ürün ve adet için gösterilen son fiyatı kontrol edin.</p>
   <h3>Satış rozeti{current?' · '+current:''}</h3>
   <p>Rozet, bugüne kadar teslim edilen sipariş sayısını ve net TL cirosunu gösterir. İki koşul birlikte aranır. Rozet kazanmak seviyeyi, alış fiyatını veya primi otomatik değiştirmez.</p>
   <ul>{targets.map(t=><li key={t.name} aria-current={current===t.name?'true':undefined}>
    <strong>{t.name}{current===t.name?' · Mevcut':''}</strong>
    <span>{t.orders?t.orders+' teslimat ve '+t.sales.toLocaleString('tr-TR')+' TL net ciro':'Başlangıç rozeti'}</span>
   </li>)}</ul>
   <p>Örneğin 12 teslimat ve 18.000 TL net ciro ile rozet Bronz kalır. Gümüş için 2.000 TL daha net ciro gerekir.</p>
  </section>
 </details>;
}
