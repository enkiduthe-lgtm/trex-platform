import { BadRequestException, ConflictException } from '@nestjs/common';

export const moneyPattern=/^(?:0|[1-9]\d{0,7})(?:[.,]\d{1,2})?$/;
export function unitCents(value:string):number {
  if(typeof value!=='string'||!moneyPattern.test(value)) throw new BadRequestException('Tutarı TL olarak, en fazla iki ondalık basamakla girin.');
  const [whole,fraction='']=value.replace(',','.').split('.');
  return Number(whole)*100+Number(fraction.padEnd(2,'0'));
}

export type ShareRight={dealerId:string; cents:number};
export type SaleUse='CUSTOMER'|'OWN_STOCK';
export type Funding={available?:string;company?:string};
export function orderFunding(lines:{total:number;shares:{net:number}[]}[],funding:Funding={}){
  let required=0;
  for(const line of lines){
    if(!Number.isSafeInteger(line.total)||line.total<0||
      line.shares.some(s=>!Number.isSafeInteger(s.net)||s.net<0)||
      line.shares.reduce((n,s)=>n+s.net,0)!==line.total||!Number.isSafeInteger(required+line.total))
      throw new ConflictException('Dağılım ile toplam prim tutarı uyuşmuyor.');
    required+=line.total;
  }
  const available=funding.available==null?null:unitCents(funding.available);
  const company=funding.company==null?0:unitCents(funding.company);
  if(available===null&&company)throw new BadRequestException('Önce indirim sonrası bütçeyi girin.');
  const gap=available===null?null:Math.max(0,required-available);
  const used=Math.min(company,gap??0);
  return {required,available,company,used,shortage:gap===null?null:gap-used};
}
export type EstimateInput={
  purpose:SaleUse;
  units:number;
  returned:number;
  cancelled:boolean;
  availableCents:number; // For all retained units combined. Calculated by the caller.
  chain:ShareRight[];
};

export function estimateShares(input:EstimateInput) {
  const {chain,units,returned,cancelled,availableCents,purpose}=input;
  if(!Number.isInteger(units)||units<1||units>100000||!Number.isInteger(returned)||returned<0||returned>units
    ||typeof cancelled!=='boolean'||(cancelled&&returned>0)||!Number.isSafeInteger(availableCents)||availableCents<0
    ||!['CUSTOMER','OWN_STOCK'].includes(purpose)) throw new BadRequestException('Satış türünü, adedi, iadeyi ve bütçeyi kontrol edin.');
  if(!chain.length || new Set(chain.map(row=>row.dealerId)).size!==chain.length)
    throw new ConflictException('Bayi zinciri eksik veya aynı bayi birden fazla yerde.');
  for(let i=0;i<chain.length;i++) {
    const {dealerId,cents}=chain[i];
    if(!dealerId||!Number.isSafeInteger(cents)||cents<0||cents>9999999999||(i>0 && cents>chain[i-1].cents))
      throw new ConflictException('Bayi hakkı eksik veya üst bayinin payını aşıyor.');
  }
  const remaining=cancelled?0:units-returned;
  const rows=chain.map((row,index)=>{
    const next=chain[index+1]?.cents??0;
    const netUnit=purpose==='CUSTOMER'?row.cents-next:0;
    return {
      dealerId:row.dealerId, entitlement:row.cents, passed:next, netUnit,
      gross:netUnit*units, reversal:netUnit*(units-remaining), net:netUnit*remaining,
    };
  });
  const budget=purpose==='CUSTOMER'?chain[0].cents*remaining:0;
  const shortage=Math.max(0,budget-availableCents);
  return {
    pilot:true as const, remaining, budget, availableCents, shortage,
    state:purpose==='OWN_STOCK'?'OWN_STOCK':remaining===0?'REVERSED':shortage>0?'BUDGET_REQUIRED':'COVERED',
    rows,
  };
}
