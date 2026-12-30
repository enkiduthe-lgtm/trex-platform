import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, ParseUUIDPipe, DefaultValuePipe, Post, Put, Query, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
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

import { getHepsiburadaPackageCargo } from './marketplace-order-provider';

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

  @Get('N11/package-label/:packageNumber')
  n11Label(@Param('packageNumber') packageNumber:string) {
    return this.orderSync.n11Label(packageNumber);
  }

  @Post('N11/package-label/:packageNumber')
  @UseInterceptors(FileInterceptor('label', {limits:{fileSize:2*1024*1024,files:1,fields:0}}))
  saveN11Label(@Param('packageNumber') packageNumber:string,@UploadedFile() file?:{buffer:Buffer}) {
    if (!file?.buffer) throw new BadRequestException('n11 Kargo Şablonu PDF dosyasını seçin.');
    return this.orderSync.n11Label(packageNumber,file.buffer);
  }

  @Get('HEPSIBURADA/package-cargo')
  async hepsiburadaPackageCargo(@Query('packageNumber') packageNumber: unknown, @Query('format') format?: string) {
    if (typeof packageNumber !== 'string' || !/^[0-9]{1,30}$/.test(packageNumber)) {
      throw new BadRequestException('Geçerli bir Hepsiburada paket numarası girin.');
    }
    return getHepsiburadaPackageCargo(await this.connections.getConnection('HEPSIBURADA'), packageNumber, format === 'pdf');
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
  products(@Param('provider') provider: string, @Query('page', new DefaultValuePipe(0), ParseIntPipe) page: number, @Query('sku') sku?: string, @Query('source') source?:string) {
    return this.connections.catalog(provider, page, sku, source==='listing');
  }

  @Get(':provider/matches')
  matches(@Param('provider') provider: string, @Query('page', new DefaultValuePipe(0), ParseIntPipe) page: number) {
    return this.connections.listMatches(provider, page);
  }

  @Put(':provider/matches')
  match(@Query('source') source:string|undefined,@Param('provider') provider: string, @Body() dto: SaveMarketplaceMatchDto, @Req() req: UserRequest) {
    return this.connections.saveMatch(provider, dto.sku.trim(), dto.productId, dto.revision, req.user, source==='listing',dto.previousProductId);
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
