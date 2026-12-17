import { StaffChannelService } from './staff-channel.service';
import { ConflictException } from '@nestjs/common';

describe('Refund audit before recording pooled staff payments',()=>{
  it.each(['0.01','12.00'])('blocks an unreconciled %s difference before writing',async difference=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{id:'earn',status:'CONFIRMED',amount:'30.00'}]})
      .mockResolvedValueOnce({rows:[{refund_excess:difference}]});
    const service=new StaffChannelService({
      query:jest.fn().mockResolvedValue({rowCount:1}),
      transaction:(fn:Function)=>fn({query}),
    } as never);
    jest.spyOn(service,'authorizeEntry').mockResolvedValue(undefined);
    await expect(service.payIfPooled('earn',{accountId:'account'},{} as never)).rejects.toThrow(ConflictException);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][0]).toContain("r.status='REFUNDED'");
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
});

describe('Historical refund audit permissions',()=>{
  it.each(['ADMIN','FINANCE','DEALER'])('denies %s before reading any entries',async role=>{
    const query=jest.fn();
    const service=new StaffChannelService({query} as never);
    await expect(service.refundAudit({role} as never)).rejects.toThrow('yalnız müdür');
    expect(query).not.toHaveBeenCalled();
  });
  it('keeps archived orders and unearned returns visible to the director',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[]});
    await new StaffChannelService({query} as never).refundAudit({role:'SUPER_ADMIN'} as never);
    expect(query.mock.calls[0][0]).toContain('LEFT JOIN commission_entries');
    expect(query.mock.calls[0][0]).not.toContain('archived_at IS NULL');
  });
});
