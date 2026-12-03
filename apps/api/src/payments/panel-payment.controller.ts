import { Controller, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { RequestUser } from '../auth/auth.types';
import { PaymentsService } from './payments.service';

@Controller('admin/orders')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN,Roles.ADMIN)
export class StaffPaymentController {
  constructor(private readonly payments:PaymentsService){}
  @Post(':id/online-payment')
  open(@Param('id',ParseUUIDPipe) id:string,@Req() req:Request){
    return this.payments.openPanelPayment(id,req.ip ?? req.socket.remoteAddress ?? '');
  }
}
@Controller('dealer-portal/orders')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.DEALER)
export class DealerPaymentController {
  constructor(private readonly payments:PaymentsService){}
  @Post(':id/online-payment')
  open(@Param('id',ParseUUIDPipe) id:string,@Req() req:Request & {user:RequestUser}){
    return this.payments.openPanelPayment(id,req.ip ?? req.socket.remoteAddress ?? '',req.user.id);
  }
}
