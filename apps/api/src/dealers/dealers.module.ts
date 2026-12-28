import { DealerNetworkService } from './dealer-network.service';
import { DealerNetworkController, DirectorNetworkController } from './dealer-network.controller';
import { BulkPriceController } from './bulk-price.controller';
import { Module } from '@nestjs/common';
import { DealersController } from './dealers.controller';
import { DealersService } from './dealers.service';
import { DealerApplicationsController } from './dealer-applications.controller';
import { DealerPortalController } from './dealer-portal.controller';
import { OrdersModule } from '../orders/orders.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { DealerPayoutsController } from './dealer-payouts.controller';
import { DealerPayoutsService } from './dealer-payouts.service';
import { DealerProofController, StaffProofController, ProofQueueController } from './transfer-proof.controller';
import { TransferProofService } from './transfer-proof.service';
import {ShopController,StorefrontController} from './storefront.controller';
@Module({ imports: [OrdersModule, NotificationsModule], controllers: [ShopController,StorefrontController,BulkPriceController,DealerNetworkController,DirectorNetworkController,DealerProofController,StaffProofController,ProofQueueController,DealersController, DealerApplicationsController, DealerPortalController,DealerPayoutsController], providers: [DealerNetworkService,TransferProofService,DealersService,DealerPayoutsService] }) export class DealersModule {}
