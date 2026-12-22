import {FinanceService} from './finance.service';
import {ForbiddenException} from '@nestjs/common';
it('rejects non-directors before accessing cash data',async()=>{
 const query=jest.fn();
 for(const role of ['ADMIN','DEALER','FINANCE']){
  await expect(FinanceService.prototype.dayClose.call({db:{query}} as never,{role} as never)).rejects.toThrow(ForbiddenException);
 }
 expect(query).not.toHaveBeenCalled();
});
it('separates paid commissions from other expenses in Istanbul TRY totals',async()=>{
 const row={income:'100',expenses:'20',commissions:'10',net:'70'};
 const query=jest.fn().mockResolvedValue({rows:[row]});
 expect(await FinanceService.prototype.dayClose.call({db:{query}} as never,{role:'SUPER_ADMIN'} as never)).toEqual(row);
 const sql=query.mock.calls[0][0];
 for(const term of ["Europe/Istanbul","a.currency='TRY'","income-expenses-commissions","'COMMISSION','PRIME_EXPENSE'","'EXPENSE','REFUND'"])expect(sql).toContain(term);
});
