import { Body, Controller, Get, Param, Query, DefaultValuePipe, ParseIntPipe, ParseUUIDPipe, Patch, Post, Req, Res, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import type { RequestUser } from '../auth/auth.types';
import { Evidence, proofLimit, TransferProofService } from './transfer-proof.service';

type Authenticated=Request & {user:RequestUser};
class ReviewDto {
  @IsIn(['CHECKED','REPLACE']) status!:'CHECKED'|'REPLACE';
  @IsOptional() @IsString() @MaxLength(300) reason?:string;
}

function attachment(res:Response,file:{content:Buffer;mime:string}){
  const ext=file.mime==='application/pdf'?'pdf':file.mime==='image/png'?'png':'jpg';
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
  return new StreamableFile(file.content,{type:file.mime,disposition:`attachment; filename="dekont.${ext}"`});
}

@Controller('dealer-portal/orders/:orderId/transfer-proof')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.DEALER)
export class DealerProofController {
  constructor(private readonly proofs:TransferProofService){}
  @Get() info(@Req() req:Authenticated,@Param('orderId',ParseUUIDPipe) id:string){
    return this.proofs.info(req.user,id);
  }
  @Post()
  @UseInterceptors(FileInterceptor('proof',{limits:{fileSize:proofLimit,files:1,fields:0,parts:2}}))
  upload(@Req() req:Authenticated,@Param('orderId',ParseUUIDPipe) id:string,@UploadedFile() file?:Evidence){
    return this.proofs.upload(req.user,id,file);
  }
  @Get(':proofId')
  async read(@Req() req:Authenticated,@Param('orderId',ParseUUIDPipe) id:string,@Param('proofId',ParseUUIDPipe) proofId:string,@Res({passthrough:true}) res:Response){
    return attachment(res,await this.proofs.download(req.user,id,proofId));
  }
}

@Controller('admin/finance/pending-order-proofs')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN,Roles.ADMIN)
export class ProofQueueController {
  constructor(private readonly proofs:TransferProofService){}
  @Get() list(@Req() req:Authenticated,@Query('page',new DefaultValuePipe(0),ParseIntPipe) page:number) {
    return this.proofs.queue(req.user,page);
  }
}

@Controller('admin/orders/:orderId/transfer-proof')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN,Roles.ADMIN)
export class StaffProofController {
  constructor(private readonly proofs:TransferProofService){}
  @Get() info(@Req() req:Authenticated,@Param('orderId',ParseUUIDPipe) id:string){
    return this.proofs.info(req.user,id);
  }
  @Get(':proofId')
  async read(@Req() req:Authenticated,@Param('orderId',ParseUUIDPipe) id:string,@Param('proofId',ParseUUIDPipe) proofId:string,@Res({passthrough:true}) res:Response){
    return attachment(res,await this.proofs.download(req.user,id,proofId));
  }
  @Patch(':proofId')
  review(@Req() req:Authenticated,@Param('orderId',ParseUUIDPipe) id:string,@Param('proofId',ParseUUIDPipe) proofId:string,@Body() body:ReviewDto){
    return this.proofs.review(req.user,id,proofId,body.status,body.reason);
  }
}
