import { Module } from '@nestjs/common';
import { MockPaymentProvider } from './mock-payment.provider';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaytrPaymentProvider } from './paytr-payment.provider';
import {DealerPaymentController,StaffPaymentController} from './panel-payment.controller';
@Module({ controllers: [PaymentsController,DealerPaymentController,StaffPaymentController], providers: [PaymentsService, MockPaymentProvider, PaytrPaymentProvider] }) export class PaymentsModule {}
