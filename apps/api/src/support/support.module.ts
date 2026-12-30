import { DealerChatController } from './dealer-chat.controller';
import { Module } from '@nestjs/common';
import { SupportController } from './support.controller';
import { PublicSupportController } from './public-support.controller';
import { DealerSupportController } from './dealer-support.controller';
import { StaffChatController } from './staff-chat.controller';
import { SupportService } from './support.service';

@Module({ controllers: [DealerChatController, SupportController, PublicSupportController, StaffChatController, DealerSupportController], providers: [SupportService] })
export class SupportModule {}
