import { estimateShares, orderFunding, unitCents } from './share-calculator';

const trial={
  purpose:'CUSTOMER' as const,units:5,returned:2,cancelled:false,availableCents:90000,
  chain:[300,200,150,100].map((tl,i)=>({dealerId:String(i),cents:tl*100})),
};

describe('Dealer network pilot',()=>{
  test('the root budget is shared only once, including after two returns from a five-pack',()=>{
    const result=estimateShares(trial);
    expect(result.rows.map(row=>row.net)).toEqual([30000,15000,15000,30000]);
    expect(result.rows.map(row=>row.reversal)).toEqual([20000,10000,10000,20000]);
    expect(result.budget).toBe(90000);
    expect(result.shortage).toBe(0);
  });
  test('the full amount is preserved in the simulation when the campaign cannot cover it',()=>{
    const result=estimateShares({...trial,availableCents:72000});
    expect(result).toMatchObject({pilot:true,budget:90000,shortage:18000,state:'BUDGET_REQUIRED'});
  });
  test('no network earnings on own stock, cancellations or complete refunds',()=>{
    for(const change of [{purpose:'OWN_STOCK' as const},{cancelled:true,returned:0},{returned:5}]) {
      const result=estimateShares({...trial,...change});
      expect(result.budget).toBe(0);
      expect(result.rows.every(row=>row.net===0)).toBe(true);
    }
  });
  test('for packs and arbitrary chain lengths, the sum is always the net root share to the cent',()=>{
    for(const units of [1,2,3,5,13,65]) for(let returned=0;returned<=units;returned++)
      for(const depth of [1,2,4,17,120]) {
        const chain=Array.from({length:depth},(_,k)=>({dealerId:String(k),cents:25123-k*13}));
        const {rows}=estimateShares({...trial,chain,units,returned});
        expect(rows.reduce((sum,x)=>sum+x.net,0)).toBe((units-returned)*25123);
        expect(rows.every(x=>x.gross-x.reversal===x.net)).toBe(true);
      }
  });
  test('invalid or conflicting input is rejected',()=>{
    for(const change of [{units:0},{returned:-1},{returned:6},{cancelled:true},{units:1.23},{availableCents:-1},
      {chain:[]},{chain:[trial.chain[0],trial.chain[0]]},{chain:trial.chain.slice().reverse()}])
      expect(()=>estimateShares({...trial,...change})).toThrow();
  });
  test('amount precision is explicit',()=>{
    for(const invalid of ['','0.999','300,009','5e4','0x18','-10','1.000,00','+2',' 10','NaN','100000000'])
      expect(()=>unitCents(invalid)).toThrow();
    expect(unitCents('0,01')).toBe(1);
    expect(unitCents('101.1')).toBe(10110);
    expect(unitCents('99999999,99')).toBe(9999999999);
  });
});

describe('Dealer share funding',()=>{
  test.each([[6000,-1000],[4999.5,0.5],[3000,1999]])('rejects invalid allocations %i and %i',(a,b)=>{
    expect(()=>orderFunding([{total:5000,shares:[{net:a},{net:b}]}])).toThrow();
  });
  test('returns two units once and funds the remaining three from one budget',()=>{
    const result=estimateShares({...trial,chain:[{dealerId:'parent',cents:5000},{dealerId:'child',cents:2000}]});
    expect(result.rows.map(r=>[r.net,r.reversal])).toEqual([[9000,6000],[6000,4000]]);
    expect(orderFunding([{total:result.budget,shares:result.rows}],{available:'120',company:'40'}))
      .toMatchObject({required:15000,used:3000,shortage:0});
  });
});
