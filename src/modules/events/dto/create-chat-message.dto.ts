import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString } from 'class-validator';

export class CreateChatMessageDto {
  @ApiProperty({ example: 'msg-1' })
  @IsString()
  id: string;

  @ApiProperty({ example: 'conv-general' })
  @IsString()
  conversationId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  senderName?: string;

  @ApiPropertyOptional({ enum: ['admin', 'employee'] })
  @IsOptional()
  @IsString()
  senderRole?: string;

  @ApiProperty({ example: 'company-admin' })
  @IsString()
  recipientId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  recipientName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  content?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  timestamp?: string;

  @ApiPropertyOptional({ type: 'array' })
  @IsOptional()
  @IsArray()
  attachments?: any[];
}
