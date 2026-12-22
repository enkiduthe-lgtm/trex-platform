import { ForbiddenException } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

test('only director can read queue counts even with notification grants',async()=>{
 const query=jest.fn().mockResolvedValue({rows:[{pending:1,failed:2,unknown:3,recipient:'private'}]});
 const service=new NotificationsService({transaction:(cb:any)=>cb({query})} as any);
 const controller=new NotificationsController(service);
 for(const role of ['ADMIN','DEALER','FINANCE','WAREHOUSE']){
  expect(()=>controller.whatsappSummary({user:{role,grants:['NOTIFICATIONS.VIEW']}} as any)).toThrow(ForbiddenException);
 }
 expect(query).not.toHaveBeenCalled();
 await expect(controller.whatsappSummary({user:{role:'SUPER_ADMIN'}} as any)).resolves.toEqual({pending:1,failed:2,unknown:3});
});
