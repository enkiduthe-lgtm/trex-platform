import { StaffChannelService } from './staff-channel.service';
import { ConflictException } from '@nestjs/common';

describe('Refund audit before recording pooled staff payments',()=>{
  it.each([false,null,undefined])('blocks unbalanced or missing audit (%s) before writing',async balanced=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{id:'earn',status:'CONFIRMED',amount:'30.00'}]})
      .mockResolvedValueOnce({rows:balanced===undefined?[]:[{balanced,payable:"25.00"}]});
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
  it('records only the audited net amount',async()=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{id:'earn',status:'CONFIRMED',amount:'30.00'}]})
      .mockResolvedValueOnce({rows:[{balanced:true,payable:'18.00'}]})
      .mockResolvedValueOnce({rowCount:1})
      .mockResolvedValueOnce({rows:[{id:'tx'}]})
      .mockResolvedValueOnce({rowCount:1});
    const service=new StaffChannelService({
      query:jest.fn().mockResolvedValue({rowCount:1}),
      transaction:(fn:Function)=>fn({query}),
    } as never);
    jest.spyOn(service,'authorizeEntry').mockResolvedValue(undefined);
    await service.payIfPooled('earn',{accountId:'account'},{} as never);
    expect(query.mock.calls[3][1][2]).toBe('18.00');
    expect(query.mock.calls[4][1][2]).toBe('18.00');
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

it('prevents reuse of a dealer or staff bank receipt before recording a staff payment',async()=>{
  const query=jest.fn()
    .mockResolvedValueOnce({rows:[{id:'earn',status:'CONFIRMED'}]})
    .mockResolvedValueOnce({rows:[{balanced:true,payable:'18.00'}]})
    .mockResolvedValueOnce({rowCount:1})
    .mockResolvedValueOnce({rowCount:1});
  const service=new StaffChannelService({
    query:jest.fn().mockResolvedValue({rowCount:1}),
    transaction:(fn:Function)=>fn({query}),
  } as never);
  jest.spyOn(service,'authorizeEntry').mockResolvedValue(undefined);
  await expect(service.payIfPooled('earn',{accountId:'bank',referenceNumber:'  ref-1 '},{} as never)).rejects.toThrow('başka bir prim');
  expect(query.mock.calls[2][0]).toContain('FOR UPDATE');
  expect(query.mock.calls[3][0]).toContain("t.kind='PRIME_EXPENSE'");
  expect(query.mock.calls[3][1]).toEqual(['bank','ref-1']);
  expect(query).toHaveBeenCalledTimes(4);
});
