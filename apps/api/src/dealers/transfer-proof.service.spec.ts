import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { TransferProofService, validateProof, proofLimit } from './transfer-proof.service';
import type { RequestUser } from '../auth/auth.types';

const dealer:RequestUser={id:'buyer',email:'test@example.invalid',sessionId:'session',role:'DEALER'};
const manager:RequestUser={...dealer,id:'manager',role:'ADMIN'};
const director:RequestUser={...dealer,id:'director',role:'SUPER_ADMIN'};
const order={amount:'150.00',currency:'TRY',pending:true,payment_id:'p'};
const image={mimetype:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJJEAAAAASUVORK5CYII=','base64')};
const current={id:'proof',status:'PENDING',revision:1,current_amount:true,digest:'hidden'};
function setup(...results:unknown[][]){
  const query=jest.fn(async (_sql:string,_args:unknown[])=>{
    const rows=results.shift()??[];
    return {rows,rowCount:rows.length};
  });
  const transaction=jest.fn(fn=>fn({query}));
  return {service:new TransferProofService({transaction} as never),query};
}
describe('private transfer proofs',()=>{
  it('limits uploads to recognised, size-bounded types',()=>{
    expect(validateProof(image)).toBe(image);
    for(const value of [undefined,{...image,mimetype:'image/jpeg'},{...image,buffer:Buffer.alloc(proofLimit+1)},
      {...image,buffer:Buffer.from('<svg>'+'.'.repeat(50)+'</svg>')},
      {mimetype:'application/pdf',buffer:Buffer.from('%PDF-1.4\n/JavaScript /JS (bad)\nstartxref\n10\n%%EOF')}])
        expect(()=>validateProof(value)).toThrow(BadRequestException);
  });
  it('checks ownership, a current transfer payment and archive status before storing',async()=>{
    const {service,query}=setup([]);
    await expect(service.upload(dealer,'o',image)).rejects.toThrow(NotFoundException);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('portal.user_id=$1');
    expect(query.mock.calls[0][0]).toContain("p.provider='bank_transfer'");
    expect(query.mock.calls[0][0]).toContain('o.archived_at IS NULL');
    expect(query.mock.calls[0][1]).toEqual(['buyer','o']);
  });
  it('does not write to payments or stock, and never includes file data in audit events',async()=>{
    const {service,query}=setup([order],[],[{id:'proof',revision:1}],[]);
    expect(await service.upload(dealer,'o',image)).toEqual({id:'proof',revision:1});
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF o,p');
    expect(query.mock.calls[2][0]).toContain('INSERT INTO order_transfer_proofs');
    expect(query.mock.calls[3][1]).toEqual(['buyer','order.transfer_proof.uploaded','o',{proofId:'proof'}]);
    expect(query.mock.calls.map(c=>c[0]).join(' ')).not.toMatch(/(?:INSERT INTO|UPDATE) (payments|orders|inventory|commission_entries)\b/i);
  });
  it('lets the dealer retry a rejected proof only with a new file',async()=>{
    const {service}=setup([order],[{...current,status:'REPLACE'}],[{id:'new',revision:2}],[]);
    expect((await service.upload(dealer,'o',image)).revision).toBe(2);
    await expect(setup([order],[current]).service.upload(dealer,'o',image)).rejects.toThrow(ConflictException);
  });
  it('never exposes the digest and allows a replacement after a price change',async()=>{
    const {service}=setup([order],[{...current,current_amount:false}]);
    const data=await service.info(dealer,'o');
    expect(data.canUpload).toBe(true);
    expect(data.proof).not.toHaveProperty('digest');
  });
  it('rejects stale, already reviewed and mismatched decisions',async()=>{
    for(const proof of [{...current,id:'new'},{...current,status:'CHECKED'},{...current,current_amount:false}]){
      const {service,query}=setup([order],[proof]);
      await expect(service.review(director,'o','proof','CHECKED')).rejects.toThrow(ConflictException);
      expect(query).toHaveBeenCalledTimes(2);
    }
    await expect(setup().service.review(director,'o','proof','REPLACE','  ')).rejects.toThrow(BadRequestException);
  });
  it('denies review by a dealer and denies unscoped file access',async()=>{
    await expect(setup().service.review(dealer,'o','proof','CHECKED')).rejects.toThrow(ForbiddenException);
    await expect(setup([{grants:['ORDERS.VIEW']}]).service.download(manager,'o','proof')).rejects.toThrow(ForbiddenException);
    await expect(setup([{grants:['ORDERS.VIEW','FINANCE.VIEW']}]).service.review(manager,'o','proof','CHECKED')).rejects.toThrow(ForbiddenException);
    await expect(setup().service.queue(dealer,0)).rejects.toThrow(ForbiddenException);
  });
  it('rejects uploads after the payment closes and never exposes another order document',async()=>{
    await expect(setup([{...order,pending:false}]).service.upload(dealer,'o',image)).rejects.toThrow(ConflictException);
    const {service,query}=setup([order],[]);
    await expect(service.download(dealer,'o','other')).rejects.toThrow(NotFoundException);
    expect(query.mock.calls[1][1]).toEqual(['o','p','other']);
  });
});
