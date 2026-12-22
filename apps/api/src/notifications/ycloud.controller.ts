import { Controller, Headers, HttpCode, Post, RawBodyRequest, Req, UnauthorizedException, ServiceUnavailableException } from '@nestjs/common';
import { Request } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseService } from '../database/database.service';

@Controller('webhooks/ycloud')
export class YcloudController {
  constructor(private readonly db:DatabaseService){}
  @Post() @HttpCode(200)
  async update(@Req() req:RawBodyRequest<Request>,@Headers('ycloud-signature') signature?:string){
    const secret=process.env.YCLOUD_WEBHOOK_SECRET?.trim();
    const from=process.env.YCLOUD_WHATSAPP_FROM?.trim();
    if(!secret||!from)throw new ServiceUnavailableException();
    const fields=(signature??'').split(',').map(v=>v.trim());
    const stamp=fields.find(v=>/^t=\d{10}$/.test(v))?.slice(2);
    if(!stamp||!req.rawBody||Math.abs(Date.now()/1000-Number(stamp))>300)throw new UnauthorizedException();
    const digest=createHmac('sha256',secret).update(stamp+'.').update(req.rawBody).digest();
    if(!fields.some(v=>/^s=[a-f0-9]{64}$/i.test(v)&&timingSafeEqual(digest,Buffer.from(v.slice(2),'hex'))))throw new UnauthorizedException();
    const event=JSON.parse(req.rawBody.toString('utf8'));
    const m=event?.whatsappMessage;
    if(event?.type!=='whatsapp.message.updated'||!m||(m.from!=null&&m.from!==from)||typeof m.wamid!=='string'||
      !/^wamid\.[^\s]{1,500}$/.test(m.wamid)||!['sent','delivered','read','failed'].includes(m.status))return {ok:true};
    // A receipt can arrive before the outbox commits the provider reference.
    await this.db.query(`INSERT INTO whatsapp_receipts(wamid,delivery_state) VALUES($1,$2)
      ON CONFLICT(wamid) DO UPDATE SET delivery_state=excluded.delivery_state,received_at=now()
      WHERE array_position(ARRAY['sent','failed','delivered','read'],excluded.delivery_state)>
            array_position(ARRAY['sent','failed','delivered','read'],whatsapp_receipts.delivery_state)`,[m.wamid,m.status]);
    return {ok:true};
  }
}
