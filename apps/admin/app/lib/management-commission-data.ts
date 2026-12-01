import { validDealerMoney } from './dealer-order-validation';

export type StaffEntry={id:string;order_item_id:string;recipient_user_id:string;staff_role:string;staff_channel_group:string;staff_unit_amount:string;staff_share_count:number;amount:string;currency:string;status:string;entry_kind:string;created_at:string;paid_at:string|null;staff_paid_amount:string|null;staff_payable_amount?:string|null;note:string|null;order_number:string;product_name:string;sku:string;quantity:number;recipient_email:string};
export type StaffRate={id:string;product_id:string;channel_group:string;executive_amount:string;director_amount:string;product_name:string;sku:string};
export type ManagementCommissionData={canManage:boolean;canSeeAll:boolean;settings:{executive_count:number;executive_ids:string[];director_id:string}|null;rates:StaffRate[];users:{id:string;email:string}[];products:{id:string;name:string;sku:string}[];entries:StaffEntry[]};
const groups=['RETAIL','WHOLESALE','DEALER'];
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown):value is string=>typeof value==='string';
const money=(value:unknown):value is string=>text(value)&&validDealerMoney(value);
const signedMoney=(value:unknown):value is string=>text(value)&&money(value.startsWith('-')?value.slice(1):value);
const date=(value:unknown)=>text(value)&&Number.isFinite(Date.parse(value));
const unique=(value:unknown):value is Record<string,unknown>[]=>Array.isArray(value)&&value.every(row=>object(row)&&text(row.id)&&!!row.id)&&new Set(value.map(row=>row.id)).size===value.length;
export function validateManagementCommissionData(value:unknown,role:string):ManagementCommissionData {
 const fail=()=>{throw new Error('Prim bilgileri doğrulanamadı. Bilgileri yeniden yükleyin.');};
 if(!object(value)||typeof value.canManage!=='boolean'||typeof value.canSeeAll!=='boolean'||value.canManage&&(role!=='SUPER_ADMIN'||!value.canSeeAll)||!unique(value.rates)||!unique(value.users)||!unique(value.products)||!unique(value.entries))return fail();
 const data=value as unknown as ManagementCommissionData;
 if(!data.canManage&&(data.settings!==null||data.rates.length||data.users.length||data.products.length))return fail();
 if(data.settings!==null){const s=data.settings;if(!object(s)||!Number.isInteger(s.executive_count)||s.executive_count<1||s.executive_count>100||!Array.isArray(s.executive_ids)||s.executive_ids.length!==s.executive_count||s.executive_ids.some(id=>!text(id)||!id)||new Set(s.executive_ids).size!==s.executive_count||!text(s.director_id)||!s.director_id||s.executive_ids.includes(s.director_id))return fail();}
 if(data.users.some(row=>!text(row.email))||data.products.some(row=>!text(row.name)||!text(row.sku))||data.rates.some(row=>!text(row.product_id)||!groups.includes(row.channel_group)||!money(row.executive_amount)||!money(row.director_amount)||!text(row.product_name)||!text(row.sku)))return fail();
 if(data.entries.some(row=>![row.order_item_id,row.recipient_user_id,row.order_number,row.product_name,row.sku,row.recipient_email].every(text)||!row.order_item_id||!row.recipient_user_id||!['EXECUTIVE','DIRECTOR'].includes(row.staff_role)||!groups.includes(row.staff_channel_group)||row.currency!=='TRY'||!['PENDING','CONFIRMED','PAID','REVERSED'].includes(row.status)||!['EARN','REVERSAL'].includes(row.entry_kind)||!signedMoney(row.amount)||row.entry_kind==='EARN'&&row.amount.startsWith('-')||row.entry_kind==='REVERSAL'&&Number(row.amount)>0||!money(row.staff_unit_amount)||!Number.isInteger(row.staff_share_count)||row.staff_share_count<1||row.staff_share_count>100||!Number.isInteger(row.quantity)||row.quantity<1||!date(row.created_at)||!(row.paid_at===null||date(row.paid_at))||!(row.staff_paid_amount===null||money(row.staff_paid_amount))||!(row.note===null||text(row.note))||!(row.staff_payable_amount===undefined||row.staff_payable_amount===null||money(row.staff_payable_amount)&&Number(row.staff_payable_amount)<=Number(row.amount))))return fail();
 return data;
}
export function validateStaffAccounts(value:unknown){
 if(!object(value)||!unique(value.accounts)||value.accounts.some(row=>!text(row.name)||!text(row.currency)||!/^[A-Z]{3}$/.test(row.currency)))throw new Error('Ödeme hesapları doğrulanamadı. Hesapları yeniden yükleyin.');
 return (value.accounts as {id:string;name:string;currency:string}[]).filter(row=>row.currency==='TRY');
}
export function reviewStaffSettings(draft:{executiveCount:number;executiveIds:string[];directorId:string},data:ManagementCommissionData){
 const ids=draft.executiveIds;
 if(!Number.isInteger(draft.executiveCount)||draft.executiveCount<1||draft.executiveCount>100||ids.length!==draft.executiveCount||new Set(ids).size!==ids.length||ids.includes(draft.directorId)||!data.users.some(user=>user.id===draft.directorId)||ids.some(id=>!data.users.some(user=>user.id===id)))throw new Error('Paylaşım sayısı kadar farklı, aktif yönetici ve ayrı bir müdür seçin.');
 return {...draft,executiveIds:[...ids]};
}
export function reviewStaffRate(draft:{productId:string;channelGroup:string;executiveAmount:string;directorAmount:string},data:ManagementCommissionData){
 if(!data.products.some(product=>product.id===draft.productId)||!groups.includes(draft.channelGroup))throw new Error('Güncel listeden ürün ve satış kanalı seçin.');
 if(!money(draft.executiveAmount)||!money(draft.directorAmount))throw new Error('Her iki prim tutarını girin. Tutarlar en fazla iki ondalık basamaklı olmalı; prim olmayacaksa 0 yazın.');
 return {...draft,executiveAmount:Number(draft.executiveAmount),directorAmount:Number(draft.directorAmount)};
}
export function payableStaffAmount(entry:StaffEntry){return entry.entry_kind==='EARN'&&money(entry.staff_payable_amount)?entry.staff_payable_amount:null;}
