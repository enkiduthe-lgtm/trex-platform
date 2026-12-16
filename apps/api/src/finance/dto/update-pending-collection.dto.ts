import { IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';

export class UpdatePendingCollectionDto {
  @IsUUID() accountId!: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount!: number;
  @IsOptional() @IsString() @MaxLength(240) counterpartyName?: string;
  @IsOptional() @IsString() @MaxLength(120) referenceNumber?: string;
  @IsString() @MaxLength(1000) description!: string;
  @IsOptional() @Matches(/^[a-f0-9]{32}$/) expectedVersion?: string;
}
