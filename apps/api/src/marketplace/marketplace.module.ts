import { Module } from '@nestjs/common';
import { MarketplaceConnectionsController } from './marketplace-connections.controller';
import { MarketplaceConnectionsService } from './marketplace-connections.service';

@Module({ controllers: [MarketplaceConnectionsController], providers: [MarketplaceConnectionsService], exports: [MarketplaceConnectionsService] })
export class MarketplaceModule {}
