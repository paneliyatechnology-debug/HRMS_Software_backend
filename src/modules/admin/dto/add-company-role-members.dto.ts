import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsString } from 'class-validator';

export class AddCompanyRoleMembersDto {
  @ApiProperty({ example: ['user-1794907266461'], description: 'Employees to place in this role' })
  @IsArray()
  @IsString({ each: true })
  userIds: string[];
}
