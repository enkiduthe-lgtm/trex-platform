import { Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { ArchiveOrderDto } from './dto/archive-order.dto';
import { OrdersService } from './orders.service';
import { RequestUser } from '../auth/auth.types';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { CreateStaffOrderDto } from './dto/create-admin-order.dto';
import { AdminOrderService } from './admin-order.service';
import { UpdateAdminOrderPricesDto } from './dto/update-admin-order-prices.dto';
import { UpdateAdminOrderDto } from './dto/update-admin-order.dto';
import { CreateInvoiceDraftDto } from './dto/create-invoice-draft.dto';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { DatabaseService } from '../database/database.service';
import { StaffChannelService } from '../commissions/staff-channel.service';
import { ForbiddenException } from '@nestjs/common';

type UserRequest=Request & {user:RequestUser};
class UpdateOrderNoteDto {
  @IsOptional() @IsString() @MaxLength(1000) note?:string;
  @IsOptional() @IsString() @MaxLength(1000) expectedNote?:string|null;
}
@Controller('admin/orders') @UseGuards(JwtAuthGuard, RolesGuard) @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN, Roles.FINANCE, Roles.WAREHOUSE)
export class OrdersController {
  constructor(private readonly orders: OrdersService, private readonly adminOrders: AdminOrderService,private readonly db:DatabaseService) {}
  @Get('delete-candidates') @RequireRoles(Roles.SUPER_ADMIN) candidates(@Req() req:UserRequest) {return this.orders.deletionCandidates(req.user);}
  @Get('test-archive-candidate') @RequireRoles(Roles.SUPER_ADMIN)
  testArchiveCandidate(@Query('number') number:string,@Req() req:UserRequest) {return this.orders.testArchiveCandidate(number,req.user);}
  @Get('deleted') @RequireRoles(Roles.SUPER_ADMIN) deleted(@Req() req:UserRequest) {return this.orders.archivedOrders(req.user);}
  @Post(':id/delete') @RequireRoles(Roles.SUPER_ADMIN) remove(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:ArchiveOrderDto,@Req() req:UserRequest) {return this.orders.archiveOrder(id,dto.reason,req.user,dto.testOrderNumber);}
  @Post(':id/restore') @RequireRoles(Roles.SUPER_ADMIN) restore(@Param('id',new ParseUUIDPipe()) id:string,@Req() req:UserRequest) {return this.orders.archiveOrder(id,null,req.user);}
  @Get() list(@Query('channel') channel?:string,@Query('before') before?:string,@Query('stage') stage?:string,
    @Query('q') query?:string,@Query('from') from?:string,@Query('to') to?:string) {
    return this.orders.list(channel,before,stage,{query,from,to});
  }
  @Get('queue-counts') queueCounts() { return this.orders.queueCounts(); }
  @Get('watchlist') @RequireRoles(Roles.SUPER_ADMIN)
  watchlist(@Req() req:UserRequest){return this.orders.watchlist(req.user);}
  @Get('dashboard-summary') dashboardSummary() { return this.orders.dashboardSummary(); }
  @Get('export-lines')
  exportLines(@Query('orders') orders?: string) { return this.orders.exportLines(typeof orders === 'string' ? orders.split(',') : []); }
  @Get('report-summary') @RequireRoles(Roles.SUPER_ADMIN)
  reportSummary(@Req() req:UserRequest,@Query('days') days?:string,@Query('dateFrom') dateFrom?:string,@Query('dateTo') dateTo?:string,@Query('currency') currency?:string) { return this.orders.reportSummary(Number(days ?? 30),dateFrom,dateTo,currency??'TRY',req.user); }
  @Get('report-operations') @RequireRoles(Roles.SUPER_ADMIN)
  reportOperations(@Query('days') days?:string,@Query('dateFrom') dateFrom?:string,@Query('dateTo') dateTo?:string) { return this.orders.operationalSummary(Number(days ?? 30),dateFrom,dateTo); }
  @Get('sales-report') @RequireRoles(Roles.SUPER_ADMIN)
  salesReport(@Query('dateFrom') dateFrom?:string,@Query('dateTo') dateTo?:string,@Query('channel') channel?:string,@Query('product') product?:string,@Query('status') status?:string,@Query('customer') customer?:string,@Query('currency') currency?:string) { return this.orders.salesReport(dateFrom,dateTo,channel,product,status,customer,undefined,currency); }
  @Get('special-report') @RequireRoles(Roles.SUPER_ADMIN)
  async specialReport(@Req() req:UserRequest,@Query('dateFrom') dateFrom?:string,@Query('dateTo') dateTo?:string,@Query('currency') currency?:string) { if(!(await new StaffChannelService(this.db).access(req.user)).canSeeAll)throw new ForbiddenException('Bu Rapor Özel Prim Bilgileri İçerir. Kendi Hakedişlerinizi Prim Panelinizden Görebilirsiniz.');return this.orders.specialReport(dateFrom,dateTo,currency??'TRY'); }
  @Get('creation-options') @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
  options(@Query('channel') channel?: string, @Query('dealerId',new ParseUUIDPipe({optional:true})) dealerId?: string) { return this.adminOrders.staffOptions(channel,dealerId); }
  @Get('notes') listNotes() { return this.orders.listNotes(); }
  @Post() @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
  create(@Body() dto: CreateStaffOrderDto, @Headers('idempotency-key') key: string, @Req() req: UserRequest) { return this.adminOrders.create(dto,key,req.user,dto.dealerId); }
  @Get(':id') detail(@Param('id',new ParseUUIDPipe()) id:string) { return this.orders.detail(id); }
  @Get(':id/invoice') @RequireRoles(Roles.SUPER_ADMIN) invoice(@Param('id',new ParseUUIDPipe()) id:string) { return this.orders.invoice(id); }
  @Get(':id/invoice/pdf') @Header('Cache-Control', 'no-store') @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN) invoicePdf(@Param('id',new ParseUUIDPipe()) id:string) { return this.orders.invoicePdf(id); }
  @Post(':id/invoice') @RequireRoles(Roles.SUPER_ADMIN) invoiceDraft(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:CreateInvoiceDraftDto,@Req() req:UserRequest) { return this.orders.createInvoiceDraft(id,dto,req.user); }
  @Post(':id/invoice/issue') @RequireRoles(Roles.SUPER_ADMIN) invoiceIssue(@Param('id',new ParseUUIDPipe()) id:string,@Req() req:UserRequest) { return this.orders.issueInvoice(id,req.user); }
  @Patch(':id/prices') @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
  prices(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:UpdateAdminOrderPricesDto,@Req() req:UserRequest) { return this.adminOrders.updatePrices(id,dto,req.user); }
  @Patch(':id') @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
  edit(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:UpdateAdminOrderDto,@Req() req:UserRequest) { return this.adminOrders.update(id,dto,req.user); }
  @Patch(':id/note') @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
  note(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:UpdateOrderNoteDto,@Req() req:UserRequest) { return this.orders.updateNote(id,dto.note,req.user.id,dto.expectedNote); }
  @Patch(':id/status') @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN, Roles.WAREHOUSE)
  update(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:UpdateOrderStatusDto,@Req() req:UserRequest) { return this.orders.updateStatus(id,dto,req.user); }
  @Post(':id/cancel') @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
  cancel(@Param('id',new ParseUUIDPipe()) id:string,@Req() req:UserRequest) { return this.orders.cancel(id,req.user); }
}
