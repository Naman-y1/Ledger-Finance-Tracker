import crypto from 'node:crypto';

const ENC_PREFIX = 'enc:v1:';

function deriveKeyFromEnv(): Buffer | null {
  const raw = process.env.APP_ENCRYPTION_KEY?.trim();
  if (!raw) return null;

  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }

  // Support standard/url-safe base64 32-byte keys
  const maybeB64 = Buffer.from(raw, 'base64');
  if (maybeB64.length === 32 && raw.length >= 43 && raw.length <= 48) {
    return maybeB64;
  }

  // Fallback: SHA-256 hash of a high-entropy passphrase
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function isAtRestEncryptionConfigured(): boolean {
  return deriveKeyFromEnv() !== null;
}

export function isEncryptedAtRest(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

/**
 * Encrypts sensitive database fields (such as TOTP secrets) using AES-256-GCM
 * when APP_ENCRYPTION_KEY is configured.
 * Format: enc:v1:<iv_b64url>.<authTag_b64url>.<ciphertext_b64url>
 */
export function encryptAtRest(plaintext: string): string {
  const key = deriveKeyFromEnv();
  if (!key) return plaintext;

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENC_PREFIX}${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

/**
 * Decrypts fields encrypted with `encryptAtRest`.
 * Transparently passes through legacy unencrypted strings for backward compatibility.
 */
export function decryptAtRest(stored: string): string {
  if (!stored.startsWith(ENC_PREFIX)) {
    return stored;
  }

  const key = deriveKeyFromEnv();
  if (!key) {
    throw new Error('APP_ENCRYPTION_KEY is required to decrypt stored 2FA secrets.');
  }

  const payload = stored.slice(ENC_PREFIX.length);
  const parts = payload.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret payload.');
  }

  const iv = Buffer.from(parts[0], 'base64url');
  const authTag = Buffer.from(parts[1], 'base64url');
  const ciphertext = Buffer.from(parts[2], 'base64url');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
