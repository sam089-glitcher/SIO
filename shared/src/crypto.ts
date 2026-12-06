import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function getEncryptionKeyBuffer(rawKey?: string): Buffer {
  const key = rawKey || process.env.ENCRYPTION_KEY;
  if (!key) {
    throw new Error('ENCRYPTION_KEY environment variable is not configured.');
  }
  if (/^[0-9a-fA-F]{64}$/.test(key)) {
    return Buffer.from(key, 'hex');
  }
  // Derive deterministic 32-byte key if passphrase was provided
  return crypto.createHash('sha256').update(key).digest();
}

export function encryptSecret(plaintext: string, rawKey?: string): string {
  const keyBuffer = getEncryptionKeyBuffer(rawKey);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, keyBuffer, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(ciphertext: string, rawKey?: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted secret format.');
  }
  const [ivHex, authTagHex, encryptedHex] = parts;
  const keyBuffer = getEncryptionKeyBuffer(rawKey);
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const encrypted = Buffer.from(encryptedHex, 'hex');

  const decipher = crypto.createDecipheriv(ALGORITHM, keyBuffer, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function encryptJsonCredentials(payload: Record<string, unknown>, rawKey?: string): string {
  return encryptSecret(JSON.stringify(payload), rawKey);
}

export function decryptJsonCredentials<T = Record<string, unknown>>(ciphertext: string, rawKey?: string): T {
  const json = decryptSecret(ciphertext, rawKey);
  return JSON.parse(json) as T;
}

export function hashIpAddress(ip: string, salt?: string): string {
  const secretSalt = salt || process.env.IP_HASH_SALT || 'sio-default-ip-salt';
  return crypto.createHmac('sha256', secretSalt).update(ip).digest('hex');
}
