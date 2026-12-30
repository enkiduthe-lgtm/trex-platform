const assert=require('node:assert/strict');
const {ArasFinanceController}=require('../../apps/api/src/shipping/aras-finance.controller.ts');
const {ArasQueryProvider}=require('../../apps/api/src/shipping/aras-query.provider.ts');
module.exports=async({db,director,createOrder})=>{
 const soap=body=>'<Envelope><Body><GetQueryDSResponse><GetQueryDSResult><NewDataSet>'+body+'</NewDataSet></GetQueryDSResult></GetQueryDSResponse></Body></Envelope>';
 const record=ref=>'<Table><MUSTERI_OZEL_KODU>'+ref+'</MUSTERI_OZEL_KODU><TAHSILAT_TUTARI>500,00</TAHSILAT_TUTARI><TUTAR>42.0000</TUTAR><ODEME_TUTARI>450</ODEME_TUTARI><TAHSILAT_IPTAL>0</TAHSILAT_IPTAL><VALOUR_DATE>18.12.2026</VALOUR_DATE><ODEME_TARIHI>2026-12-18T00:00:00</ODEME_TARIHI></Table>';
 const provider=new ArasQueryProvider();
 assert.throws(()=>provider.financeRows(soap(record('B')),['A']));
 assert.throws(()=>provider.financeRows(soap(record('A').repeat(2)),['A']));
 assert.throws(()=>provider.financeRows(soap(record('A').replace('500,00','oops')),['A']));
 const service=new ArasFinanceController(db,{configured:()=>true,finance:async refs=>provider.financeRows(soap(refs.map(record).join('')),refs)});
 const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
 const ids=[];
 for(const ref of ['A','B']){
   const order=await createOrder('bank_transfer');
   const s=await one("INSERT INTO shipments(order_id,provider,provider_reference,status,delivered_at) VALUES($1,'aras',$2,'DELIVERED',now()) RETURNING id",[order,ref]);
   ids.push(s.id);
 }
 assert.deepEqual(await service.refresh({ids}),{updated:2,failed:0});
 const a=await one("INSERT INTO finance_accounts(name,account_type,created_by) VALUES ('Aras Test','BANK',$1) RETURNING id",[director.id]);
 const t=await one("INSERT INTO finance_transactions(account_id,kind,amount,payment_status,description,created_by) VALUES($1,'COLLECTION',900,'PAID','Test',$2) RETURNING id",[a.id,director.id]);
 const b=await one("INSERT INTO carrier_settlements(account_id,carrier_name,gross_collection_amount,shipping_deduction_amount,net_payout_amount,expected_payout_date,paid_at,status,finance_transaction_id,created_by) VALUES($1,'Aras Kargo',1000,100,900,current_date,now(),'PAID',$2,$3) RETURNING id",[a.id,t.id,director.id]);
 const report=await service.report();
 assert.equal(report.payments.length,1);
 assert.equal(report.rows[0].details.due,'2026-12-18');
 assert.equal(report.rows[0].details.fee,4200);
 const match=selection=>service.match({ids:selection,settlement:b.id},{user:director});
 await assert.rejects(match([ids[0]]),/uyuşmuyor/);
 assert.ok((await service.report()).rows.every(r=>!r.settlement_id));
 assert.deepEqual(await match(ids),{matched:2});
 await assert.rejects(match(ids));
 assert.equal((await service.report()).payments.length,0);
 assert.equal((await one('SELECT count(*)::int n FROM finance_transactions WHERE account_id=$1',[a.id])).n,1);
 console.log('Aras finance batch: exact references, dates, rollback, bank totals and replay OK');
};
