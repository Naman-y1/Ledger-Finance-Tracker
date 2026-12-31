import crypto from 'node:crypto';
import QRCode from 'qrcode';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/g, '').replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function generateTotpCode(secret: string, timestampMs = Date.now(), stepSec = 30): string {
  const key = base32Decode(secret);
  const counter = Math.floor(timestampMs / 1000 / stepSec);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binary % 1_000_000).padStart(6, '0');
}

export interface TotpVerificationResult {
  valid: boolean;
  matchedStep: number | null;
}

/**
 * Verifies a 6-digit RFC 6238 TOTP code with +/- 1 step (30s) clock-skew window
 * using constant-time comparison, returning the matched 30s time-step counter
 * and rejecting replays at or below `lastUsedStep`.
 */
export function verifyTotpCodeWithStep(
  secret: string,
  inputCode: string,
  timestampMs = Date.now(),
  lastUsedStep?: number | null
): TotpVerificationResult {
  const clean = inputCode.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return { valid: false, matchedStep: null };

  const currentStep = Math.floor(timestampMs / 1000 / 30);
  const inputBuf = Buffer.from(clean, 'utf8');
  let matchedStep: number | null = null;

  for (const offset of [-1, 0, 1]) {
    const step = currentStep + offset;
    const candidate = generateTotpCode(secret, step * 30_000);
    const candBuf = Buffer.from(candidate, 'utf8');
    if (candBuf.length === inputBuf.length && crypto.timingSafeEqual(candBuf, inputBuf)) {
      matchedStep = step;
    }
  }

  if (matchedStep === null) {
    return { valid: false, matchedStep: null };
  }

  if (lastUsedStep !== null && lastUsedStep !== undefined && matchedStep <= lastUsedStep) {
    return { valid: false, matchedStep: null };
  }

  return { valid: true, matchedStep };
}

/**
 * Verifies a 6-digit RFC 6238 TOTP code with +/- 1 step (30s) clock-skew window
 * using constant-time comparison.
 */
export function verifyTotpCode(
  secret: string,
  inputCode: string,
  timestampMs = Date.now()
): boolean {
  return verifyTotpCodeWithStep(secret, inputCode, timestampMs).valid;
}

export function buildOtpauthUri(username: string, secret: string): string {
  const label = encodeURIComponent(`Ledger:${username}`);
  const issuer = encodeURIComponent('Ledger');
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

export async function generateQrSvg(otpauthUri: string): Promise<string> {
  return QRCode.toString(otpauthUri, {
    type: 'svg',
    margin: 1,
    width: 196,
    color: { dark: '#18181b', light: '#ffffff' },
  });
}
