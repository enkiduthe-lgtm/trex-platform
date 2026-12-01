import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Request } from 'express';
import { CreatePublicSupportConversationDto, CreatePublicSupportMessageDto } from './dto/public-support.dto';
import { SupportService } from './support.service';

@Controller('public/support-conversations')
export class PublicSupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  create(
    @Body() dto: CreatePublicSupportConversationDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() request: Request,
  ) {
    return this.support.createPublic(dto, key ?? '', request.ip ?? 'unknown');
  }

  @Get('recover')
  recover(@Headers('x-support-token') token?: string) {
    return this.support.publicRecover(token ?? '');
  }

  @Get(':id')
  detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Headers('x-support-token') token?: string,
  ) {
    return this.support.publicDetail(id, token ?? '');
  }

  @Post(':id/messages')
  addMessage(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreatePublicSupportMessageDto,
    @Headers('x-support-token') token: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Req() request: Request,
  ) {
    return this.support.addPublicMessage(id, dto, token ?? '', key ?? '', request.ip ?? 'unknown');
  }
}
