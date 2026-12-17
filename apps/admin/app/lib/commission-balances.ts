type Balance={currency:string;amount:string};
export function verifiedCommissionBalances(input:unknown):Balance[]{
  const seen=new Set<string>();
  if(Array.isArray(input)&&input.every(row=>{
    if(!row||typeof row.currency!=='string'||!/^[A-Z]{3}$/.test(row.currency)||seen.has(row.currency)
      ||typeof row.amount!=='string'||! /^-?\d+(?:\.\d{1,2})?$/.test(row.amount))return false;
    seen.add(row.currency);
    return true;
  })&&seen.has('TRY'))return input;
  throw new Error('Prim bakiyesi doğrulanamadı. Lütfen bakiyeyi yenileyin.');
}
