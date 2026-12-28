import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsBoolean, IsArray, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';

export class AdminOrderItemDto {
  @IsOptional() @IsUUID() bulkPriceId?:string;
  @IsOptional() @IsIn([2,3,5]) packSize?: number;
  @ValidateIf((_object,value)=>value!==undefined) @IsNumber({maxDecimalPlaces:2}) @Min(0) @Max(9999999999.99) packAmount?: number;
  @IsUUID() productId!: string;
  @IsInt() @Min(1) @Max(100000) quantity!: number;
  @ValidateIf((_object,value)=>value!==undefined) @IsNumber({maxDecimalPlaces:2}) @Min(0) @Max(9999999999.99) unitAmount?: number;
}
export class CreateAdminOrderDto {
  // Dealer portal orders set this on the server. Managers must choose one explicitly.
  @IsOptional() @IsIn(['RETAIL','WHOLESALE','PUBLIC_WEB','INSTAGRAM','DEALER_PORTAL','MARKETPLACE']) salesChannel?: 'RETAIL' | 'WHOLESALE' | 'PUBLIC_WEB' | 'INSTAGRAM' | 'DEALER_PORTAL' | 'MARKETPLACE';
  @IsOptional() @IsUUID() customerId?: string;
  @IsUUID() warehouseId!: string;
  @IsString() @MinLength(1) @MaxLength(160) recipientName!: string;
  @IsEmail() @MaxLength(254) contactEmail!: string;
  @IsOptional() @IsBoolean() whatsappOrderUpdates?: boolean;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @IsString() @MinLength(1) @MaxLength(40) phone!: string;
  @IsString() @MinLength(1) @MaxLength(100) city!: string;
  @IsString() @MinLength(1) @MaxLength(100) district!: string;
  @IsString() @MinLength(1) @MaxLength(500) addressLine!: string;
  @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
  @ValidateIf((_object,value)=>value!==undefined) @IsNumber({maxDecimalPlaces:2}) @Min(0) @Max(9999999999.99) codServiceFee?: number;
  @IsIn(['TRANSFER', 'COD_CARD', 'COD_CASH', 'HAND_CASH', 'TREXTEA_SITE', 'PAYTR', 'COMMISSION']) paymentMethod!: 'TRANSFER' | 'COD_CARD' | 'COD_CASH' | 'HAND_CASH' | 'TREXTEA_SITE' | 'COMMISSION' | 'PAYTR';
  @ValidateIf((_object,value)=>value!==undefined) @IsIn(['TRY','EUR','USD']) currency?: 'TRY' | 'EUR' | 'USD';
  @IsOptional() @IsString() @MinLength(1) @MaxLength(500) priceChangeReason?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100)
  @ValidateNested({ each: true }) @Type(() => AdminOrderItemDto) items!: AdminOrderItemDto[];
}

export class CreateStaffOrderDto extends CreateAdminOrderDto {
  @IsOptional() @IsUUID() dealerId?: string;
}
