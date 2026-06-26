import { IsNotEmpty, IsString } from 'class-validator';

export class CommandedSendDto {
  @IsString()
  @IsNotEmpty()
  recipient!: string;

  @IsString()
  @IsNotEmpty()
  text!: string;
}
