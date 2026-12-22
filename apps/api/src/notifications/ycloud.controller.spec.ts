import {createHmac} from 'node:crypto';
import {YcloudController} from './ycloud.controller';
import {UnauthorizedException} from '@nestjs/common';
const original=process.env;
beforeEach(()=>{process.env={...original,YCLOUD_WEBHOOK_SECRET:'fixture',YCLOUD_WHATSAPP_FROM:'+900000000000'}});
afterEach(()=>{process.env=original});
function fixture(status='delivered',age=0,from='+900000000000'){
 const rawBody=Buffer.from(JSON.stringify({type:'whatsapp.message.updated',whatsappMessage:{wamid:'wamid.test',from,status}}));
 const t=Math.floor(Date.now()/1000)-age;
 const signature='t='+t+',s='+createHmac('sha256','fixture').update(t+'.').update(rawBody).digest('hex');
 const query=jest.fn();
 const controller=new YcloudController({query} as never);
 return {query,run:(suffix='')=>controller.update({rawBody} as never,signature+suffix)};
}
it.each(['sent','delivered','read','failed'])('accepts signed %s receipts',async status=>{
 const f=fixture(status);await f.run();expect(f.query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT'),['wamid.test',status]);
});
it('rejects altered or stale signatures',async()=>{
 for(const [f,suffix] of [[fixture(),'a'],[fixture('read',600),'']] as const){
 await expect(f.run(suffix)).rejects.toThrow(UnauthorizedException);expect(f.query).not.toHaveBeenCalled();
 }
});
it('ignores other senders and unsupported states',async()=>{
 for(const f of [fixture('accepted'),fixture('read',0,'+9111')]){await f.run();expect(f.query).not.toHaveBeenCalled()}
});
