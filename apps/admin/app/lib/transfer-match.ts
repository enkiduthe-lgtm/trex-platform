type TransferRow = {candidates?:string[];collection_version?:string};

export function matchingOrders(row:TransferRow, target:string) {
  const numbers=row.candidates??[];
  return target?numbers.filter(n=>n===target):numbers;
}

export function approvalTarget(row:TransferRow,target:string,selected?:string){
  if(!row.collection_version)return '';
  const candidates=matchingOrders(row,target);
  if(candidates.length===1)return candidates[0];
  return selected&&candidates.includes(selected)?selected:'';
}
