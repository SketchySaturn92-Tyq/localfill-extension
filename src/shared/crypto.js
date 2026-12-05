const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const PBKDF2_ITERATIONS = 310000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;

/**
 * Encode a Uint8Array into a base64 string without overflowing call stacks.
 */
export function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Decode a base64 string into a Uint8Array.
 */
export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Generate cryptographically secure random bytes.
 */
export function randomBytes(length) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/**
 * Derive an AES-256-GCM key from a master password using PBKDF2-SHA256.
 */
export async function deriveKey(masterPassword, saltUint8, iterations = PBKDF2_ITERATIONS, extractable = true) {
  if (typeof masterPassword !== 'string' || masterPassword.length === 0) {
    throw new Error('EMPTY_MASTER_PASSWORD');
  }
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(masterPassword),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltUint8,
      iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    extractable,
    ['encrypt', 'decrypt']
  );
}

/**
 * Export an AES-GCM CryptoKey to JWK for session-only caching.
 */
export async function exportSessionKey(cryptoKey) {
  return globalThis.crypto.subtle.exportKey('jwk', cryptoKey);
}

/**
 * Import an AES-GCM CryptoKey from a cached JWK.
 */
export async function importSessionKey(keyJwk) {
  return globalThis.crypto.subtle.importKey(
    'jwk',
    keyJwk,
    { name: 'AES-GCM' },
    true,
    ['encrypt', 'decrypt']
  );
}

/**
 * Re-encrypt a vault object with an already-derived session CryptoKey and a fresh IV.
 */
export async function encryptWithKey(vaultObj, cryptoKey, saltBase64, iterations = PBKDF2_ITERATIONS) {
  const iv = randomBytes(IV_BYTES);
  const plaintext = textEncoder.encode(JSON.stringify(vaultObj));
  const cipherBuffer = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    plaintext
  );

  return {
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations,
    cipher: 'AES-256-GCM',
    salt: saltBase64,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer))
  };
}

/**
 * Encrypt a vault object from scratch with a new random salt, IV, and master password.
 */
export async function encryptVault(vaultObj, masterPassword, iterations = PBKDF2_ITERATIONS) {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(masterPassword, salt, iterations, true);
  const payload = await encryptWithKey(vaultObj, key, bytesToBase64(salt), iterations);
  const keyJwk = await exportSessionKey(key);
  return { payload, keyJwk };
}

/**
 * Decrypt a stored encrypted vault payload using the master password.
 */
export async function decryptVault(encryptedPayload, masterPassword) {
  if (!encryptedPayload || typeof encryptedPayload !== 'object') {
    throw new Error('INVALID_PAYLOAD');
  }
  const salt = base64ToBytes(encryptedPayload.salt);
  const iv = base64ToBytes(encryptedPayload.iv);
  const ciphertext = base64ToBytes(encryptedPayload.ciphertext);
  const iterations = Number(encryptedPayload.iterations) || PBKDF2_ITERATIONS;

  const key = await deriveKey(masterPassword, salt, iterations, true);

  let plainBuffer;
  try {
    plainBuffer = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext
    );
  } catch {
    throw new Error('INVALID_PASSWORD');
  }

  const vault = JSON.parse(textDecoder.decode(plainBuffer));
  const keyJwk = await exportSessionKey(key);
  return { vault, keyJwk };
}

/**
 * Uniform random index in [0, max) using rejection sampling to prevent modulo bias.
 */
function randomIndex(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  while (true) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      return buf[0] % max;
    }
  }
}

/**
 * Generate a cryptographically strong random password with guaranteed class diversity.
 */
export function generatePassword(options = {}) {
  const length = Math.max(8, Math.min(32, Number(options.length) || 16));
  const sets = [];
  if (options.uppercase !== false) sets.push('ABCDEFGHJKLMNPQRSTUVWXYZ');
  if (options.lowercase !== false) sets.push('abcdefghijkmnopqrstuvwxyz');
  if (options.numbers !== false) sets.push('23456789');
  if (options.symbols !== false) sets.push('!@#$%^&*_-+=?');

  if (sets.length === 0) {
    sets.push('abcdefghijkmnopqrstuvwxyz', '23456789');
  }

  const pool = sets.join('');
  const chars = [];

  for (const set of sets) {
    if (chars.length < length) {
      chars.push(set[randomIndex(set.length)]);
    }
  }

  while (chars.length < length) {
    chars.push(pool[randomIndex(pool.length)]);
  }

  // Fisher-Yates shuffle with unbiased CSPRNG
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}
