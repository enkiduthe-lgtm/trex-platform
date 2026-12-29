export type Row = {
  cancelled?:boolean;
  order_number:string; archived:boolean; sku:string; pending:number; settled:number;
  role:string|null; recipient:string|null; currency:string|null; earned:string|null;
  over_deducted?:string|null; invalid_quantity?:boolean; paid?:string|null; paid_excess?:string|null; excess:string|null; status:string|null;
};
export const roles:Record<string,string>={DEALER:'Bayi',EXECUTIVE:'Yönetici',DIRECTOR:'Müdür',LEGACY:'Eski kural'};

function cents(value?:string|null){
  if(typeof value!=='string'||!/^\d+(?:\.\d{1,2}0*)?$/.test(value))return null;
  const [whole,fraction='']=value.split('.');
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0').slice(0,2));
}
export function money(n:bigint,currency:string|null){
  return (n/100n).toLocaleString('tr-TR')+','+String(n%100n).padStart(2,'0')+' '+(currency||'');
}
export function amount(value:string|null,currency:string|null){
  const n=cents(value);
  return n===null?'—':money(n,currency);
}
export function inspect(row:Row){
  const findings:string[]=[];
  const missing=cents(row.excess), extra=cents(row.over_deducted), payment=cents(row.paid_excess);
  if(row.invalid_quantity) findings.push('İade adedi siparişi aşıyor');
  else if(!row.settled) return {label:'İade bekliyor',review:false};
  else if(row.earned==null) findings.push('Prim kaydı yok');
  else {
    if(missing) findings.push('Eksik kesinti');
    if(extra) findings.push('Fazla kesinti');
    if(payment) findings.push('Ödeme farkı');
    if(missing===null||extra===null||cents(row.earned)===null||!row.currency) findings.push('Prim kaydını kontrol edin');
    if(row.status==='PAID'&&(payment===null||cents(row.paid)===null)) findings.push('Ödemeyi elle kontrol edin');
  }
  return {label:findings.join(' · ')||'Kesinti tutarı doğru',review:findings.length>0};
}
export function differences(rows:Row[]){
  const groups=new Map<string,{role:string;currency:string;missing:bigint;extra:bigint;payment:bigint}>();
  for(const row of rows){
    if(row.invalid_quantity||!row.settled||!row.currency||cents(row.earned)===null)continue;
    const role=row.role||'—',currency=row.currency,key=role+'/'+currency;
    const group=groups.get(key)??{role,currency,missing:0n,extra:0n,payment:0n};
    group.missing+=cents(row.excess)??0n;
    group.extra+=cents(row.over_deducted)??0n;
    group.payment+=cents(row.paid_excess)??0n;
    if(group.missing||group.extra||group.payment)groups.set(key,group);
  }
  return Array.from(groups.values());
}
