import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';

export class LeaveDayBreakdownDto {
  @ApiProperty({ example: '2026-11-21' })
  @IsString()
  @IsNotEmpty()
  date: string;

  @ApiProperty({ enum: ['FULL_DAY', 'FIRST_HALF', 'SECOND_HALF'], example: 'FIRST_HALF' })
  @IsIn(['FULL_DAY', 'FIRST_HALF', 'SECOND_HALF'])
  session: 'FULL_DAY' | 'FIRST_HALF' | 'SECOND_HALF';

  @ApiPropertyOptional({ example: 0.5 })
  @IsNumber()
  @IsOptional()
  duration?: number;
}

export class ApplyLeaveDto {
  @ApiProperty({ example: 'user-1793009147556', description: 'User ID applying for leave (from users table)' })
  @IsString()
  @IsOptional()
  userId?: string;

  @ApiPropertyOptional({ example: 'user-1793009147556', description: 'Legacy compatibility field for User ID' })
  @IsString()
  @IsOptional()
  employeeId?: string;

  @ApiProperty({ example: 'Casual Leave', description: 'Leave type name configured by the company admin' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  leaveType: string;

  @ApiProperty({ example: '2026-11-01', description: 'Leave start date (YYYY-MM-DD)' })
  @IsString()
  @IsNotEmpty()
  startDate: string;

  @ApiProperty({ example: '2026-11-03', description: 'Leave end date (YYYY-MM-DD)' })
  @IsString()
  @IsNotEmpty()
  endDate: string;

  @ApiPropertyOptional({ example: false, description: 'Is half-day leave?' })
  @IsBoolean()
  @IsOptional()
  isHalfDay?: boolean;

  @ApiPropertyOptional({ enum: ['FIRST_HALF', 'SECOND_HALF'], example: 'FIRST_HALF' })
  @IsIn(['FIRST_HALF', 'SECOND_HALF'])
  @IsOptional()
  halfDaySession?: 'FIRST_HALF' | 'SECOND_HALF';

  @ApiPropertyOptional({
    type: [LeaveDayBreakdownDto],
    description: 'Date-wise full day, first half, or second half selection',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LeaveDayBreakdownDto)
  @IsOptional()
  dayBreakdown?: LeaveDayBreakdownDto[];

  @ApiPropertyOptional({ example: 3.5, description: 'Total leave days after half-day customization' })
  @IsNumber()
  @IsOptional()
  daysCount?: number;

  @ApiProperty({ example: 'Attending personal family commitments', description: 'Reason for leave' })
  @IsString()
  @IsNotEmpty()
  reason: string;
}
