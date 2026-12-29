import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';
import type { Request } from 'express';
import type { RequestUser } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { DealerNetworkService } from './dealer-network.service';
import { moneyPattern, SaleUse } from './share-calculator';

type SignedRequest=Request & {user:RequestUser};
class OfferDto {
  @IsUUID() dealerId!:string;
  @IsUUID() productId!:string;
  @IsString() @Matches(moneyPattern) amount!:string;
  @IsOptional() @IsUUID() previousId?:string;
}
class OffersDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({each:true}) @Type(()=>OfferDto) entries!:OfferDto[];
}
class DecisionDto {
  @IsIn(['ACCEPTED','DECLINED','WITHDRAWN']) decision!:'ACCEPTED'|'DECLINED'|'WITHDRAWN';
}
class OrderPreviewDto {
  @IsOptional() @IsString() @Matches(moneyPattern) available?:string;
  @IsOptional() @IsString() @Matches(moneyPattern) company?:string;
  @IsString() @Matches(/^\S{1,80}$/) number!:string;
  @IsIn(['CUSTOMER','OWN_STOCK']) purpose!:SaleUse;
}
class AwardDto {
  @IsString() @Matches(/^\S{1,80}$/) number!:string;
  @IsString() @Matches(moneyPattern) available!:string;
  @IsString() @Matches(moneyPattern) company!:string;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) required!:number;
}
class PreviewDto {
  @IsUUID() dealerId!:string;
  @IsUUID() productId!:string;
  @IsIn(['CUSTOMER','OWN_STOCK']) purpose!:SaleUse;
  @IsInt() @Min(1) @Max(100000) units!:number;
  @IsInt() @Min(0) @Max(100000) returned!:number;
  @IsBoolean() cancelled!:boolean;
  @IsString() @Matches(moneyPattern) available!:string;
}

@Controller('dealer-portal/network')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.DEALER)
export class DealerNetworkController {
  constructor(private readonly network:DealerNetworkService) {}
  @Get() overview(@Req() req:SignedRequest){ return this.network.overview(req.user); }
  @Get('statement/:month') statement(@Req() req:SignedRequest,@Param('month') month:string){
    return this.network.statement(req.user,month);
  }
  @Post('invitations') invite(@Req() req:SignedRequest){ return this.network.invite(req.user); }
  @Patch('invitations/:id/revoke') revoke(@Req() req:SignedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.network.revoke(req.user,id);
  }
  @Post('offers') propose(@Req() req:SignedRequest,@Body() body:OffersDto){
    return this.network.propose(req.user,false,body.entries);
  }
  @Patch('offers/:id') decide(@Req() req:SignedRequest,@Param('id',ParseUUIDPipe) id:string,@Body() body:DecisionDto){
    return this.network.decide(req.user,false,id,body.decision);
  }
}

@Controller('admin/dealer-network')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN)
export class DirectorNetworkController {
  constructor(private readonly network:DealerNetworkService) {}
  @Get() @RequireRoles(Roles.SUPER_ADMIN,Roles.ADMIN)
  overview(@Req() req:SignedRequest){ return this.network.overview(req.user,true); }
  @Post('offers') propose(@Req() req:SignedRequest,@Body() body:OffersDto){
    return this.network.propose(req.user,true,body.entries);
  }
  @Patch('offers/:id/withdraw') withdraw(@Req() req:SignedRequest,@Param('id',ParseUUIDPipe) id:string){
    return this.network.decide(req.user,true,id,'WITHDRAWN');
  }
  @Post('order-preview') order(@Req() req:SignedRequest,@Body() body:OrderPreviewDto){
    return this.network.orderPreview(req.user,body.number,body.purpose,{available:body.available,company:body.company});
  }
  @Get('award-queue') queue(@Req() req:SignedRequest){return this.network.awardQueue(req.user);}
  @Post('award') award(@Req() req:SignedRequest,@Body() body:AwardDto){
    return this.network.award(req.user,body);
  }
  @Post('preview') simulate(@Req() req:SignedRequest,@Body() body:PreviewDto){
    return this.network.simulate(req.user,body);
  }
}
