import bcrypt from 'bcryptjs';
import * as crypto from 'crypto';

const SALT_ROUNDS = 10;

/**
 * Hash a plain text password with bcrypt.
 * If already a bcrypt hash, returns as-is to prevent double hashing.
 */
export function generateLoginPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(10);
  let password = '';
  for (let index = 0; index < bytes.length; index += 1) {
    password += alphabet[bytes[index] % alphabet.length];
  }
  return password;
}

export function hashPassword(plainText?: string): string {
  if (!plainText) return '';
  if (plainText.startsWith('$2a$') || plainText.startsWith('$2b$')) {
    return plainText;
  }
  return bcrypt.hashSync(plainText, SALT_ROUNDS);
}

/**
 * Securely compare plain text password against hashed or plain text password.
 */
export function comparePassword(plainText: string, storedPassword?: string): boolean {
  if (!plainText || !storedPassword) return false;
  if (storedPassword.startsWith('$2a$') || storedPassword.startsWith('$2b$')) {
    return bcrypt.compareSync(plainText, storedPassword);
  }
  return plainText === storedPassword;
}
