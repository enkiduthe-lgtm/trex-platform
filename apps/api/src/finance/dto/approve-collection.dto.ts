import { IsBoolean, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class ApproveCollectionDto {
  @IsOptional() @IsBoolean() exactMatch?:boolean;
  @IsOptional() @Matches(/^[a-f0-9]{32}$/) expectedVersion?: string;
  // Yönetici ekrandaki sipariş numarasını (ör. TRX-10025) ya da teknik kaydı kullanabilir.
  @IsString() @MaxLength(120) orderId!: string;
}
