import { allocatePack, cents } from '../orders/order-pricing';
import { dealerMarginAmount } from './dealer-margin';
import { CommissionsService } from './commissions.service';
describe('Dealer Margin Commission', () => {
  it('earns the entire markup for each unit', () => expect(dealerMarginAmount('500.00','650.00',2)).toBe('300.00'));
  it('does not earn commission at the base price', () => expect(dealerMarginAmount('500.00','500.00',3)).toBe('0.00'));
  it('rejects a price below the assigned level', () => expect(()=>dealerMarginAmount('500.00','499.99',1)).toThrow());
  it('calculates cents exactly', () => expect(dealerMarginAmount('0.10','0.30',3)).toBe('0.60'));
  it.each(['TRY','EUR','USD'])('uses the saved base price and %s currency instead of current price rules', async currency => {
    const query=jest.fn().mockResolvedValueOnce({rows:[{metadata:{commissionModel:'DEALER_MARGIN_V1',dealerId:'d',prices:[{productId:'p',originalAmount:'500.00'}]}}]});
    const tx=jest.fn().mockResolvedValueOnce({rows:[{unit_amount:'650.00',quantity:2,currency,status:'DELIVERED'}]}).mockResolvedValueOnce({rows:[{id:'earned',amount:'300.00'}]}).mockResolvedValueOnce({rows:[]});
    const service=new CommissionsService({query,transaction:async(work:any)=>work({query:tx})} as never);
    await expect(service.confirmForOrderItem({dealerId:'d',orderId:'o',orderItemId:'i',productId:'p',quantity:2})).resolves.toEqual({id:'earned',amount:'300.00'});
    expect(tx.mock.calls[1][1]).toEqual(['d','o','i','300.00',currency]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(tx.mock.calls[1][0]).toContain('ON CONFLICT DO NOTHING');
  });
});

describe('Dealer package commission and refunds', () => {
  it.each([2,3,5])('earns the exact margin for a %i-unit package across rounding lines', async size => {
    const allocations = allocatePack(10001n,12347n,size,2);
    const prices = allocations.map((row,index)=>({productId:'product',orderItemId:String(index),originalAmount:row.originalAmount}));
    const inserted:string[] = [];
    const query = jest.fn(async (sql:string,params:unknown[])=>{
      if(sql.includes('FROM audit_logs'))return {rows:[{metadata:{commissionModel:'DEALER_MARGIN_V1',dealerId:'dealer',prices}}]};
      if(sql.startsWith('SELECT oi.unit_amount')){
        const row=allocations[Number(params[0])];
        return {rows:[{unit_amount:row.amount,quantity:row.quantity,currency:'TRY',status:'DELIVERED'}]};
      }
      if(sql.trimStart().startsWith('INSERT INTO commission_entries')){
        inserted.push(String(params[3]));
        return {rows:[{id:String(params[2]),amount:params[3]}]};
      }
      return {rows:[]};
    });
    const service=new CommissionsService({query,transaction:(work:Function)=>work({query})} as never);
    for(const price of prices)await service.confirmForOrderItem({dealerId:'dealer',orderId:'order',orderItemId:price.orderItemId,productId:'product',quantity:1});
    expect(inserted.reduce((sum,amount)=>sum+cents(amount),0n)).toBe(4692n);
  });

  it.each([2,3,5])('reverses only returned units of a %i-unit line and reverses the remaining entry once', async size=>{
    const entry={id:'earned',dealer_id:'dealer',order_item_id:'line',amount:(size*2)+'.00',currency:'TRY',calculation_source:'DEALER_MARGIN_V1'};
    const saved=new Map<string|null,string>();
    const query=jest.fn(async (sql:string,params:unknown[])=>{
      if(sql.includes("entry_kind='EARN'"))return {rows:[entry]};
      if(sql.includes('return_id IS NOT DISTINCT'))return {rowCount:saved.has(params[1] as string|null)?1:0};
      if(sql.includes('SUM(amount)'))return {rows:[{amount:[...saved.values()].reduce((n,a)=>n+Number(a),0).toFixed(2)}]};
      if(sql.includes('AS previously_returned'))return {rows:[{returned:1,original:size,previously_returned:size-1}]};
      if(sql.trimStart().startsWith('INSERT INTO commission_entries')){
        saved.set(params[6] as string|null,String(params[3]));
        return {rowCount:1};
      }
      return {rows:[]};
    });
    const service=new CommissionsService({transaction:(work:Function)=>work({query})} as never);
    await expect(service.reverseForOrder('order','user','Kısmi iade',undefined,'return')).resolves.toEqual({reversed:1});
    expect(saved.get('return')).toBe('-2.00');
    await expect(service.reverseForOrder('order','user','Kısmi iade',undefined,'return')).resolves.toEqual({reversed:0});
    await expect(service.reverseForOrder('order','user','Kalan primi geri al')).resolves.toEqual({reversed:1});
    expect(saved.get(null)).toBe('-'+((size-1)*2)+'.00');
    await expect(service.reverseForOrder('order','user','Kalan primi geri al')).resolves.toEqual({reversed:0});
  });

  it('reconciles a refund already completed when the dealer earning is first created', async ()=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{metadata:{commissionModel:'DEALER_MARGIN_V1',dealerId:'dealer',prices:[{orderItemId:'line',originalAmount:'10.00'}]}}]})
      .mockResolvedValueOnce({rows:[{unit_amount:'12.00',quantity:5,currency:'TRY',status:'DELIVERED'}]})
      .mockResolvedValueOnce({rows:[{id:'earned',amount:'10.00'}]})
      .mockResolvedValueOnce({rows:[{id:'early-refund'}]})
      .mockResolvedValueOnce({rows:[{id:'earned',dealer_id:'dealer',order_item_id:'line',amount:'10.00',currency:'TRY',calculation_source:'DEALER_MARGIN_V1'}]})
      .mockResolvedValueOnce({rowCount:0})
      .mockResolvedValueOnce({rows:[{amount:'0.00'}]})
      .mockResolvedValueOnce({rows:[{returned:2,original:5,previously_returned:0}]})
      .mockResolvedValueOnce({rowCount:1})
      .mockResolvedValueOnce({rowCount:1});
    const service=new CommissionsService({query,transaction:(work:Function)=>work({query})} as never);
    await service.confirmForOrderItem({dealerId:'dealer',orderId:'order',orderItemId:'line',productId:'product',quantity:5});
    expect(query).toHaveBeenCalledWith(expect.stringContaining("'REVERSAL'"),['dealer','order','line','-4.00','TRY','earned','early-refund','Teslimattan önce tamamlanan iade','DEALER_MARGIN_V1']);
  });
});

describe('Dealer snapshot matching for shared product and package lines',()=>{
 const old={productId:'product',originalAmount:'10.00'};
 const pack={productId:'product',orderItemId:'line',originalAmount:'8.00'};
 function run(prices:unknown[]){
  const query=jest.fn().mockResolvedValueOnce({rows:[{metadata:{commissionModel:'DEALER_MARGIN_V1',dealerId:'dealer',prices}}]});
  const tx=jest.fn().mockResolvedValueOnce({rows:[{unit_amount:'12.00',quantity:3,status:'DELIVERED',currency:'TRY'}]}).mockResolvedValue({rows:[]});
  const service=new CommissionsService({query,transaction:(work:Function)=>work({query:tx})} as never);
  return {tx,result:service.confirmForOrderItem({orderId:'order',dealerId:'dealer',orderItemId:'line',productId:'product',quantity:3})};
 }
 it('uses the exact package price even if the older single-unit record appears first',async()=>{
  const {tx,result}=run([old,pack]);await result;
  expect(tx.mock.calls[1][1][3]).toBe('12.00');
 });
 it.each([
  {prices:[old,{...old,originalAmount:'7.00'}]},
  {prices:[pack,{...pack,originalAmount:'7.00'}]},
  {prices:[old,{...pack,productId:'other'}]},
 ])('stops before writing when snapshot lines conflict',async({prices})=>{
  const {tx,result}=run(prices);
  await expect(result).rejects.toThrow('Prim kaydedilmedi');
  expect(tx).toHaveBeenCalledTimes(1);
 });
});
