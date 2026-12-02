import { IsIn, IsObject } from 'class-validator';

export class SaveMarketplaceConnectionDto {
  @IsIn(['sandbox', 'production'])
  environment!: 'sandbox' | 'production';

  @IsObject()
  credentials!: Record<string, unknown>;
}
