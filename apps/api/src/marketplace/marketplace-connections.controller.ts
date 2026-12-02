import { Body, Controller, Delete, Get, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestUser } from '../auth/auth.types';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { SaveMarketplaceConnectionDto } from './dto/save-marketplace-connection.dto';
import { MarketplaceConnectionsService } from './marketplace-connections.service';

type UserRequest = Request & { user: RequestUser };

@Controller('admin/marketplace-connections')
@UseGuards(JwtAuthGuard, RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN)
export class MarketplaceConnectionsController {
  constructor(private readonly connections: MarketplaceConnectionsService) {}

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

  @Delete(':provider')
  remove(@Param('provider') provider: string, @Req() req: UserRequest) {
    return this.connections.remove(provider, req.user);
  }
}
