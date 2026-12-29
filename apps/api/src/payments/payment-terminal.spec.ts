import { createHmac } from 'crypto';
import { PaymentsService } from './payments.service';
describe('PayTR terminal payment safeguards',()=>{
  const previousKey=process.env.PAYTR_MERCHANT_KEY;
  const previousSalt=process.env.PAYTR_MERCHANT_SALT;
  beforeAll(()=>{process.env.PAYTR_MERCHANT_KEY='test-key';process.env.PAYTR_MERCHANT_SALT='test-salt';});
  afterAll(()=>{
    if(previousKey===undefined)delete process.env.PAYTR_MERCHANT_KEY;else process.env.PAYTR_MERCHANT_KEY=previousKey;
    if(previousSalt===undefined)delete process.env.PAYTR_MERCHANT_SALT;else process.env.PAYTR_MERCHANT_SALT=previousSalt;
  });
  function setup(paymentStatus:string){
    const query=jest.fn().mockResolvedValue({rows:[],rowCount:1});
    query.mockResolvedValueOnce({rows:[],rowCount:1}).mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[{id:'payment',status:paymentStatus,amount:'10.00',currency:'TRY',verified_at:null}],rowCount:1});
    const service=new PaymentsService({transaction:async(work:any)=>work({query})} as never,{} as never);
    const complete=jest.spyOn(service as any,'completeSuccessfulPayment').mockResolvedValue({status:'SUCCEEDED'});
    return {service,query,complete};
  }
  function payload(status:'success'|'failed'){
    return {merchant_oid:'reference',status,total_amount:'1000',hash:createHmac('sha256','test-key').update(`referencetest-salt${status}1000`).digest('base64')};
  }
  it.each(['SUCCEEDED','FAILED','REFUNDED'])('does not overwrite %s on a later success',async status=>{
    const {service,query,complete}=setup(status);
    const result=service.receivePaytrCallback(payload('success'));
    if(status==='SUCCEEDED')await expect(result).resolves.toMatchObject({response:'OK',replayed:true});
    else await expect(result).rejects.toThrow('PayTR ödeme durumu ile bildirim uyuşmuyor.');
    expect(complete).not.toHaveBeenCalled();expect(query).toHaveBeenCalledTimes(3);
  });
  it.each(['SUCCEEDED','FAILED','REFUNDED'])('does not overwrite %s on a later failure',async status=>{
    const {service,query,complete}=setup(status);
    const result=service.receivePaytrCallback(payload('failed'));
    if(status==='FAILED')await expect(result).resolves.toMatchObject({response:'OK',replayed:true});
    else await expect(result).rejects.toThrow('PayTR ödeme durumu ile bildirim uyuşmuyor.');
    expect(complete).not.toHaveBeenCalled();expect(query).toHaveBeenCalledTimes(3);
  });
  it('marks pending payment and attempt failed with an audit entry, without creating an order',async()=>{
    const {service,query,complete}=setup('PENDING');
    await expect(service.receivePaytrCallback(payload('failed'))).resolves.toMatchObject({response:'OK',matched:true});
    expect(complete).not.toHaveBeenCalled();
    expect(query.mock.calls[3][0]).toContain("UPDATE payments SET status='FAILED'");
    expect(query.mock.calls[4][0]).toContain("UPDATE payment_attempts SET status='FAILED'");
    expect(query).toHaveBeenCalledWith(expect.stringContaining('s.referral_dealer_id IS NOT NULL'),['payment']);
    expect(query).not.toHaveBeenCalledWith(expect.stringContaining('UPDATE inventory'),expect.anything());
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO audit_logs'),['payment.failed','payment','payment']);
  });
  it('does not acknowledge when the atomic failure write fails',async()=>{
    const {service,query}=setup('PENDING');
    query.mockReset().mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rows:[],rowCount:0}).mockResolvedValueOnce({rows:[{id:'payment',status:'PENDING'}],rowCount:1}).mockRejectedValueOnce(new Error('write failed'));
    await expect(service.receivePaytrCallback(payload('failed'))).rejects.toThrow('write failed');
  });
});
