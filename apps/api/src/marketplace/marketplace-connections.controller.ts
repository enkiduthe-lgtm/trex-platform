import { Body, Controller, Delete, Get, Param, ParseIntPipe, ParseUUIDPipe, DefaultValuePipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestUser } from '../auth/auth.types';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { SaveMarketplaceMatchDto } from './dto/save-marketplace-match.dto';
import { SaveMarketplaceConnectionDto } from './dto/save-marketplace-connection.dto';
import { MarketplaceConnectionsService } from './marketplace-connections.service';
import { MarketplaceOrderSyncService } from './marketplace-order-sync.service';
import { N11ListingSyncService, N11ListingUpdateDto } from './n11-listing-sync.service';

type UserRequest = Request & { user: RequestUser };

@Controller('admin/marketplace-connections')
@UseGuards(JwtAuthGuard, RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN)
export class MarketplaceConnectionsController {
  constructor(private readonly connections: MarketplaceConnectionsService,private readonly orderSync:MarketplaceOrderSyncService,private readonly n11Listings:N11ListingSyncService) {}

  @Get()
  list() { return this.connections.list(); }

  @Put(':provider')
  save(@Param('provider') provider: string, @Body() dto: SaveMarketplaceConnectionDto, @Req() req: UserRequest) {
    return this.connections.save(provider, dto, req.user);
  }

  @Post(':provider/check')
  check(@Param('provider') provider: string, @Req() req: UserRequest) {
    return this.connections.check(provider, req.user);
  }

  @Get('N11/listing-sync') n11ListingSync() { return this.n11Listings.list(); }

  @Post('N11/listing-sync') n11SendListing(@Body() dto:N11ListingUpdateDto,@Req() req:UserRequest) {
    return this.n11Listings.send(dto,req.user.id);
  }

  @Post('N11/listing-sync/:id/check') n11CheckListing(@Param('id',ParseUUIDPipe) id:string) {
    return this.n11Listings.check(id);
  }

  @Post('N11/listing-sync/:id/review')
  n11ReviewListing(@Param('id',ParseUUIDPipe) id:string,@Req() req:UserRequest) {
    return this.n11Listings.confirmReview(id,req.user.id);
  }

  @Get(':provider/orders')
  orders(@Param('provider') provider:string,@Query('page',new DefaultValuePipe(0),ParseIntPipe) page:number,
    @Query('search') search?:string,@Query('match') match?:string) {
    return this.orderSync.list(provider,page,search,match);
  }

  @Post(':provider/orders/sync')
  syncOrders(@Param('provider') provider:string) { return this.orderSync.sync(provider); }

  @Get(':provider/orders/history')
  orderHistory(@Param('provider') provider:string,@Query('before') before?:string) {
    return this.orderSync.history(provider,before);
  }

  @Post(':provider/orders/prepare')
  prepareOrder(@Param('provider') provider:string,@Body('lineId') lineId:unknown) {
    return this.orderSync.prepare(provider,typeof lineId==='string'?lineId:'');
  }

  @Put(':provider/orders/settings')
  setOrderSync(@Param('provider') provider:string,@Body('intervalMinutes',ParseIntPipe) minutes:number) {
    return this.orderSync.settings(provider,minutes);
  }

  @Get(':provider/products')
  products(@Param('provider') provider: string, @Query('page', new DefaultValuePipe(0), ParseIntPipe) page: number, @Query('sku') sku?: string) {
    return this.connections.catalog(provider, page, sku);
  }

  @Get(':provider/matches')
  matches(@Param('provider') provider: string, @Query('page', new DefaultValuePipe(0), ParseIntPipe) page: number) {
    return this.connections.listMatches(provider, page);
  }

  @Put(':provider/matches')
  match(@Param('provider') provider: string, @Body() dto: SaveMarketplaceMatchDto, @Req() req: UserRequest) {
    return this.connections.saveMatch(provider, dto.sku.trim(), dto.productId, dto.revision, req.user);
  }

  @Delete(':provider/matches')
  unmatch(@Param('provider') provider: string, @Body() dto: SaveMarketplaceMatchDto, @Req() req: UserRequest) {
    return this.connections.removeMatch(provider, dto.sku.trim(), dto.productId, dto.revision, req.user);
  }

  @Delete(':provider')
  remove(@Param('provider') provider: string, @Req() req: UserRequest) {
    return this.connections.remove(provider, req.user);
  }
}
