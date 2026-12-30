import { IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export class SaveMarketplaceMatchDto {
  @IsString() @MinLength(1) @MaxLength(200)
  sku!: string;

  @IsUUID()
  productId!: string;

  @Matches(/^[a-f0-9]{64}$/)
  revision!: string;

  @IsOptional() @IsUUID()
  previousProductId?: string;
}
