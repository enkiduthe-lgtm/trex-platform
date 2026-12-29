type Earning={id:string;amount:string;currency:string;status:string;entry_kind:string;created_at:string;period_at?:string;available_at:string|null;note:string|null;order_id?:string;order_number:string;product_name:string;sku:string;quantity:number;unit_amount:string};
type Payout={balance_sufficient?:boolean|null;id:string;request_key?:string;amount:string;currency:string;status:string;due_date:string;scheduled_date?:string;created_at:string;paid_at:string|null;reference_number:string|null;note:string|null};
type Fee={id:string;amount:string;currency:string;note:string;created_at:string;order_id?:string;order_number:string};
type Spend={id:string;amount:string;currency:string;created_at:string;order_id?:string;order_number:string;kind:string};
export function cashRequestLimit(balance:{available:string;eligible:string}) {
  const limit=Math.min(Number(balance.available),Number(balance.eligible));
  return Number.isFinite(limit)?Math.max(0,limit):0;
}
export type DealerWalletData={balance:{available:string;eligible:string;held?:string};requests:Payout[];deductions:Fee[];earnings:Earning[];sales:{month:string;currency:string;order_count:number;amount:string}[];spends:Spend[]};

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const money=(value:unknown)=>typeof value==='string'&&/^-?\d+(?:\.\d{1,2})?$/.test(value)&&Number.isFinite(Number(value));
const date=(value:unknown)=>typeof value==='string'&&value.trim()!==''&&Number.isFinite(Date.parse(value));
const currency=(value:unknown)=>typeof value==='string'&&/^[A-Z]{3}$/.test(value);
const strings=(row:Record<string,unknown>,keys:string[])=>keys.every(key=>typeof row[key]==='string');
const base=(row:unknown):row is Record<string,unknown>=>object(row)&&strings(row,['id'])&&!!row.id&&money(row.amount)&&currency(row.currency)&&date(row.created_at);
const optionalString=(row:Record<string,unknown>,key:string)=>row[key]===undefined||row[key]===null||typeof row[key]==='string';

// Reject incomplete financial snapshots instead of treating missing rows or NaN as zero.
export function validateDealerWallet(value:unknown):DealerWalletData {
  const fail=()=>{throw new Error('Prim ve bakiye yanıtı doğrulanamadı. Güncel bilgileri yeniden yükleyin.');};
  if(!object(value)||!object(value.balance)||!money(value.balance.available)||!money(value.balance.eligible))return fail();
  for(const key of ['requests','deductions','earnings','sales','spends'])if(!Array.isArray(value[key]))return fail();
  const rows=value as Record<string,unknown[]>;
  for(const row of rows.requests){
    if(!object(row)||row.balance_sufficient!=null&&typeof row.balance_sufficient!=='boolean')return fail();
    if(!base(row)||!['REQUESTED','APPROVED','PAID','REJECTED','CANCELLED'].includes(String(row.status))||!date(row.due_date)||row.scheduled_date!=null&&!date(row.scheduled_date)||row.paid_at!==null&&!date(row.paid_at)||!['request_key','reference_number','note'].every(key=>optionalString(row,key)))return fail();
  }
  for(const row of rows.earnings){
    if(!base(row)||!strings(row,['order_number','product_name','sku'])||!['EARN','REVERSAL'].includes(String(row.entry_kind))||!['PENDING','CONFIRMED','AVAILABLE','RESERVED','USED','REVERSED','PAID'].includes(String(row.status))||!Number.isInteger(row.quantity)||Number(row.quantity)<1||!money(row.unit_amount)||row.available_at!==null&&!date(row.available_at)||row.period_at!=null&&!date(row.period_at)||!optionalString(row,'note'))return fail();
  }
  for(const row of rows.deductions)if(!base(row)||!strings(row,['note','order_number']))return fail();
  for(const row of rows.spends)if(!base(row)||!strings(row,['order_number'])||!['SPEND','REFUND'].includes(String(row.kind)))return fail();
  for(const row of rows.sales){
    if(!object(row)||typeof row.month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month)||!currency(row.currency)||!money(row.amount)||!Number.isInteger(row.order_count)||Number(row.order_count)<0)return fail();
  }
  return value as DealerWalletData;
}
