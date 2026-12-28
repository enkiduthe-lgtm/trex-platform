import { IsUUID, ValidateIf } from 'class-validator';
export class SetParentDto { @ValidateIf((_obj,value)=>value!==null) @IsUUID() parentDealerId!: string|null; }
