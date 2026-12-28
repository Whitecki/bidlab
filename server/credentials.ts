import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

const SECRET_BYTES = 32;

export function createSecret(): string {
  return randomBytes(SECRET_BYTES).toString('base64url');
}

export function digest(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

export const hashPassword = (password: string): Promise<string> => hash(password);

const unknownUserHash = await hashPassword(createSecret());

export function verifyPassword(storedHash: string | undefined, password: string): Promise<boolean> {
  return verify(storedHash ?? unknownUserHash, password);
}
