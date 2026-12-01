import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class CreatePublicSupportConversationDto {
  @IsString() @MinLength(2) @MaxLength(160) contactName!: string;
  @IsOptional() @IsEmail() @MaxLength(254) contactEmail?: string;
  @IsOptional() @IsString() @MaxLength(40) contactPhone?: string;
  @IsString() @MinLength(3) @MaxLength(200) subject!: string;
  @IsString() @MinLength(2) @MaxLength(5000) message!: string;
  @IsString() @Matches(/^[0-9a-f]{64}$/i) conversationToken!: string;
  @IsOptional() @IsString() @MaxLength(200) website?: string;
}

export class CreatePublicSupportMessageDto {
  @IsString() @MinLength(2) @MaxLength(5000) body!: string;
}
