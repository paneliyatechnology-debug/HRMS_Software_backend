import { IsNotEmpty, IsString, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class ForgotPasswordRequestDto {
  @ApiProperty({ example: 'employee@gmail.com', description: 'Registered email or mobile number' })
  @IsString()
  @IsNotEmpty()
  identifier: string;
}

export class ForgotPasswordVerifyDto {
  @ApiProperty({ example: 'employee@gmail.com' })
  @IsString()
  @IsNotEmpty()
  identifier: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @IsNotEmpty()
  otp: string;
}

export class ForgotPasswordResetDto {
  @ApiProperty({ description: 'Short-lived token returned after OTP verification' })
  @IsString()
  @IsNotEmpty()
  resetToken: string;

  @ApiProperty({ minLength: 6 })
  @IsString()
  @MinLength(6, { message: 'Password must be at least 6 characters long' })
  password: string;
}
