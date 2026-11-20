import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateCompanyRoleDto {
  @ApiProperty({ example: 'Manager', description: 'Role name created by the company admin' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  @ApiPropertyOptional({ example: 'Looks after a team inside the company' })
  @IsString()
  @IsOptional()
  @MaxLength(300)
  description?: string;

  @ApiPropertyOptional({
    example: ['Assign tasks', 'Review team attendance'],
    description: 'Work this role is allowed to do',
  })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  responsibilities?: string[];
}
