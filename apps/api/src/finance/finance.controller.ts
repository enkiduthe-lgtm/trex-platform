import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestUser } from '../auth/auth.types';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { CreateFinanceRecordDto } from './dto/create-finance-record.dto';
import { FinanceService } from './finance.service';
import { CreateFinanceAccountDto } from './dto/create-finance-account.dto';
import { CreateFinanceTransactionDto, CreateFinanceTransferDto } from './dto/create-finance-transaction.dto';
import { ApproveCollectionDto } from './dto/approve-collection.dto';
import { CreateMarketplaceSettlementDto } from './dto/create-marketplace-settlement.dto';
import { UpdatePaytrSettingsDto } from './dto/update-paytr-settings.dto';
import { CreateFinanceBudgetDto } from './dto/create-finance-budget.dto';
import { CreateCarrierSettlementDto } from './dto/create-carrier-settlement.dto';
import { UpdatePendingCollectionDto } from './dto/update-pending-collection.dto';
type UserRequest = Request & { user: RequestUser };
@Controller('admin/finance')
@UseGuards(JwtAuthGuard, RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN)
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get('paytr') paytr() { return this.finance.paytrCash(); }
  @Post('paytr/settings') paytrSettings(@Body() dto: UpdatePaytrSettingsDto, @Req() req: UserRequest) { return this.finance.updatePaytrRate(dto.commissionRate, req.user,dto.expectedCommissionRate); }
  @Get('records') list() { return this.finance.list(); }
  @Post('records') create(@Body() dto: CreateFinanceRecordDto, @Req() req: UserRequest) { return this.finance.create(dto, req.user); }
  @Get('accounts') accounts(@Req() req:UserRequest) { return this.finance.listAccounts(req.user); }
  @Post('accounts') account(@Body() dto: CreateFinanceAccountDto, @Req() req: UserRequest) { return this.finance.createAccount(dto, req.user); }
  @Patch('accounts/:id') updateAccount(@Param('id') id:string,@Body() dto: CreateFinanceAccountDto,@Req() req:UserRequest) { return this.finance.updateAccount(id,dto,req.user); }
  @Delete('accounts/:id') archiveAccount(@Param('id') id:string,@Req() req:UserRequest) { return this.finance.archiveAccount(id,req.user); }
  @Get('transactions') transactions(@Req() req:UserRequest) { return this.finance.listTransactions(req.user); }
  @Get('reconciliation') reconciliation(@Req() req:UserRequest,@Query('dateFrom') dateFrom?:string,@Query('dateTo') dateTo?:string) { return this.finance.reconciliation(dateFrom,dateTo,req.user); }

  // Yöneticiler gelen havaleleri görüntüleyebilir. İşlemler Müdür hesabında yapılır.
  @Get('pending-collections') @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
  pendingCollections() { return this.finance.pendingCollections(); }
  @Patch('collections/:id')
  updatePendingCollection(@Param('id') id:string,@Body() dto:UpdatePendingCollectionDto,@Req() req:UserRequest) { return this.finance.updatePendingCollection(id,dto,req.user); }
  @Post('collections/:id/approve')
  approve(@Param('id') id: string, @Body() dto: ApproveCollectionDto, @Req() req: UserRequest) { return this.finance.approveCollection(id, dto, req.user); }

  @Get('marketplace-settlements') marketplaceSettlements() { return this.finance.listMarketplaceSettlements(); }
  @Get('carrier-settlements') carrierSettlements() { return this.finance.listCarrierSettlements(); }
  @Post('carrier-settlements') carrierSettlement(@Body() dto: CreateCarrierSettlementDto, @Req() req: UserRequest) { return this.finance.createCarrierSettlement(dto, req.user); }
  @Post('carrier-settlements/idempotent') idempotentCarrierSettlement(@Body() dto:CreateCarrierSettlementDto,@Req() req:UserRequest,@Headers('idempotency-key') key?:string) { return this.finance.createCarrierSettlement(dto,req.user,key??''); }
  @Post('carrier-settlements/:id/mark-paid') markCarrierSettlementPaid(@Param('id') id: string, @Req() req: UserRequest) { return this.finance.markCarrierSettlementPaid(id, req.user); }
  @Get('sales-margin') @RequireRoles(Roles.SUPER_ADMIN)
  salesMargin(@Req() req:UserRequest){return this.finance.salesMargin(req.user);}
  @Get('day-close') @RequireRoles(Roles.SUPER_ADMIN) dayClose(@Req() req:UserRequest){return this.finance.dayClose(req.user);}
  @Get('dashboard') dashboard(@Req() req:UserRequest,@Query('period') period?:string) { return this.finance.dashboard(req.user,period); }
  @Get('alerts') alerts(@Req() req:UserRequest) { return this.finance.alerts(req.user); }
  @Get('budgets') budgets(@Query('period') period?: string) { return this.finance.budgets(period); }
  @Get('cash-flow') cashFlow(@Req() req:UserRequest) { return this.finance.cashFlowProjection(req.user); }
  @Post('budgets') budget(@Body() dto: CreateFinanceBudgetDto, @Req() req: UserRequest) { return this.finance.createBudget(dto, req.user); }
  @Post('transactions') transaction(@Body() dto: CreateFinanceTransactionDto, @Req() req: UserRequest,@Headers('idempotency-key') key?:string) { return this.finance.createTransaction(dto, req.user,key); }
  @Post('transactions/idempotent') idempotentTransaction(@Body() dto:CreateFinanceTransactionDto,@Req() req:UserRequest,@Headers('idempotency-key') key?:string) { return this.finance.createTransaction(dto,req.user,key??''); }
  @Patch('transactions/:id') updateTransaction(@Param('id') id:string,@Body() dto: CreateFinanceTransactionDto,@Req() req:UserRequest) { return this.finance.updateTransaction(id,dto,req.user); }
  @Delete('transactions/:id') deleteTransaction(@Param('id') id:string,@Req() req:UserRequest) { return this.finance.deleteTransaction(id,req.user); }
  @Post('marketplace-settlements') marketplaceSettlement(@Body() dto: CreateMarketplaceSettlementDto, @Req() req: UserRequest) { return this.finance.createMarketplaceSettlement(dto, req.user); }
  @Post('transfers') transfer(@Body() dto: CreateFinanceTransferDto, @Req() req: UserRequest,@Headers('idempotency-key') key?:string) { return this.finance.createTransfer(dto, req.user,key); }
  @Post('transfers/idempotent') idempotentTransfer(@Body() dto:CreateFinanceTransferDto,@Req() req:UserRequest,@Headers('idempotency-key') key?:string) { return this.finance.createTransfer(dto,req.user,key??''); }
}
