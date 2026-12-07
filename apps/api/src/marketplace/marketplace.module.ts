import { Module } from '@nestjs/common';
import { N11ListingSyncService } from './n11-listing-sync.service';
import { MarketplaceOrderSyncService } from './marketplace-order-sync.service';
import { MarketplaceConnectionsController } from './marketplace-connections.controller';
import { MarketplaceConnectionsService } from './marketplace-connections.service';

@Module({ controllers: [MarketplaceConnectionsController], providers: [MarketplaceConnectionsService,MarketplaceOrderSyncService,N11ListingSyncService], exports: [MarketplaceConnectionsService] })
export class MarketplaceModule {}
