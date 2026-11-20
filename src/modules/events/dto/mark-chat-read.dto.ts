import { ApiProperty } from '@nestjs/swagger';
import { IsString } from 'class-validator';

export class MarkChatReadDto {
  @ApiProperty({ example: 'conv-company-admin-user-1' })
  @IsString()
  conversationId: string;
}
