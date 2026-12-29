import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { RequestUser } from '../auth/auth.types';
import { CreateDealerDto } from './dto/create-dealer.dto';
import { SetParentDto } from './dto/set-parent.dto';
import { CreateDealerLevelDto } from './dto/create-dealer-level.dto';
import { PromoteDealerDto, SetDealerLevelDto, UpdateDealerLevelDto } from './dto/update-dealer-level.dto';
import { UpdateDealerStatusDto } from './dto/update-dealer-status.dto';
import { DealersService } from './dealers.service';
import { AdminOrderService } from '../orders/admin-order.service';
import { CreateDealerBankAccountDto, CreateDealerLedgerEntryDto, CreateDealerPriceGroupDto, SetDealerPriceGroupDto } from './dto/dealer-commercial.dto';
type UserRequest = Request & { user: RequestUser };
@Controller('admin/dealers') @UseGuards(JwtAuthGuard, RolesGuard) @RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
export class DealersController {
  constructor(private readonly dealers: DealersService, private readonly orders: AdminOrderService) {}
  @Get() list() { return this.dealers.list(); }
  @Get('levels') levels() { return this.dealers.listLevels(); }
  @Get('price-groups') priceGroups() { return this.dealers.listPriceGroups(); }
  @Get('ranking') @RequireRoles(Roles.SUPER_ADMIN)
  ranking(@Req() req:UserRequest){return this.dealers.ranking(req.user);}
  @Get('sales-report') salesReport(@Query('days') days?:string) { return this.dealers.salesReport(Number(days??30)); }
  @Get('sales-report-detail') salesReportDetail(@Query('dateFrom') dateFrom?:string,@Query('dateTo') dateTo?:string,@Query('dealerId') dealerId?:string,@Query('product') product?:string,@Query('status') status?:string) { return this.dealers.salesReportDetail(dateFrom,dateTo,dealerId,product,status); }
  @Post('price-groups') createPriceGroup(@Body() dto: CreateDealerPriceGroupDto, @Req() req: UserRequest) { return this.dealers.createPriceGroup(dto, req.user); }
  @Post('levels') level(@Body() dto: CreateDealerLevelDto, @Req() req: UserRequest) { return this.dealers.createLevel(dto, req.user); }
  @Patch('levels/:id') updateLevel(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:UpdateDealerLevelDto,@Req() req:UserRequest) { return this.dealers.updateLevel(id,dto.name,req.user); }
  @Post() create(@Body() dto: CreateDealerDto, @Req() req: UserRequest) { return this.dealers.create(dto, req.user); }
  @Patch(':id/status') status(@Param('id',new ParseUUIDPipe()) id: string, @Body() dto: UpdateDealerStatusDto, @Req() req: UserRequest) { return this.dealers.updateStatus(id, dto.status, req.user); }
  @Patch(':id/parent') parent(@Param('id',new ParseUUIDPipe()) id: string, @Body() dto: SetParentDto, @Req() req: UserRequest) { return this.dealers.setParent(id, dto.parentDealerId, req.user); }
  @Patch(':id/price-group') priceGroup(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:SetDealerPriceGroupDto,@Req() req:UserRequest) { return this.dealers.setPriceGroup(id,dto.priceGroupId,req.user); }
  @Patch(':id/make-root') @RequireRoles(Roles.SUPER_ADMIN)
  makeRoot(@Param('id',ParseUUIDPipe) id:string,@Body() dto:PromoteDealerDto,@Req() req:UserRequest) {
    return this.dealers.makeRoot(id,dto.currentId,dto.nextId,req.user);
  }
  @Patch(':id/promote') @RequireRoles(Roles.SUPER_ADMIN)
  promote(@Param('id',ParseUUIDPipe) id:string,@Body() dto:PromoteDealerDto,@Req() req:UserRequest) {
    return this.dealers.promote(id,dto.currentId,dto.nextId,req.user);
  }
  @Patch(':id/level') levelForDealer(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:SetDealerLevelDto,@Req() req:UserRequest) { return this.dealers.setLevel(id,dto.dealerLevelId,req.user); }
  @Get(':id/detail') detail(@Param('id',new ParseUUIDPipe()) id:string) { return this.dealers.detail(id); }
  @Get(':id/purchase-prices') purchasePrices(@Param('id',new ParseUUIDPipe()) id:string) { return this.orders.dealerPurchasePrices(id); }
  @Get(':id/commercial') commercial(@Param('id',new ParseUUIDPipe()) id:string) { return this.dealers.commercialSummary(id); }
  @Post(':id/bank-accounts') bankAccount(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:CreateDealerBankAccountDto,@Req() req:UserRequest) { return this.dealers.addBankAccount(id,dto,req.user); }
  @Post(':id/ledger') ledger(@Param('id',new ParseUUIDPipe()) id:string,@Body() dto:CreateDealerLedgerEntryDto,@Req() req:UserRequest) { return this.dealers.addLedgerEntry(id,dto,req.user); }
}
