import { Module } from '@nestjs/common';
import { SupportController } from './support.controller';
import { PublicSupportController } from './public-support.controller';
import { SupportService } from './support.service';

@Module({ controllers: [SupportController, PublicSupportController], providers: [SupportService] })
export class SupportModule {}
