import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from 'class-validator';

export class BulkDeactivateEmployeesDto {
  @ApiProperty({
    type: [String],
    example: ['user-employee-1', 'user-employee-2'],
    description: 'Employee IDs to deactivate',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  employeeIds: string[];
}
