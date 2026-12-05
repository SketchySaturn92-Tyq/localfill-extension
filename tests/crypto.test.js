import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encryptVault,
  decryptVault,
  encryptWithKey,
  importSessionKey,
  generatePassword
} from '../src/shared/crypto.js';

test('encryptVault and decryptVault round-trip preserves vault data', async () => {
  const vault = {
    version: 1,
    updatedAt: 1700000000000,
    items: [
      { id: '1', category: 'phone', label: '主力手机', value: '13800138000' },
      { id: '2', category: 'account', label: 'GitHub', username: 'dev@example.com', password: 'S3cur3!Password' }
    ]
  };

  // Use lower iteration count in unit test for speed while keeping full PBKDF2-SHA256 path
  const { payload, keyJwk } = await encryptVault(vault, 'MasterPass#2026', 10000);
  assert.equal(payload.version, 1);
  assert.equal(payload.cipher, 'AES-256-GCM');
  assert.ok(!JSON.stringify(payload).includes('13800138000'));
  assert.ok(!JSON.stringify(payload).includes('S3cur3!Password'));
  assert.ok(keyJwk.k);

  const decrypted = await decryptVault(payload, 'MasterPass#2026');
  assert.deepEqual(decrypted.vault, vault);
});

test('decryptVault rejects wrong password and tampered ciphertext', async () => {
  const vault = { version: 1, items: [{ id: '1', category: 'email', label: 'Mail', value: 'a@b.com' }] };
  const { payload } = await encryptVault(vault, 'CorrectHorseBattery', 10000);

  await assert.rejects(() => decryptVault(payload, 'WrongPassword'), {
    message: 'INVALID_PASSWORD'
  });

  const tampered = {
    ...payload,
    ciphertext: payload.ciphertext.slice(0, -2) + (payload.ciphertext.endsWith('AA') ? 'BB' : 'AA')
  };
  await assert.rejects(() => decryptVault(tampered, 'CorrectHorseBattery'), {
    message: 'INVALID_PASSWORD'
  });
});

test('encryptWithKey generates fresh IV on every save and stays decryptable', async () => {
  const vault1 = { version: 1, items: [{ id: '1', value: 'first' }] };
  const vault2 = { version: 1, items: [{ id: '1', value: 'second' }] };
  const { payload: p1, keyJwk } = await encryptVault(vault1, 'MySecretKey', 10000);
  const sessionKey = await importSessionKey(keyJwk);

  const p2 = await encryptWithKey(vault2, sessionKey, p1.salt, p1.iterations);
  assert.notEqual(p1.iv, p2.iv);
  assert.notEqual(p1.ciphertext, p2.ciphertext);

  const decrypted = await decryptVault(p2, 'MySecretKey');
  assert.deepEqual(decrypted.vault, vault2);
});

test('generatePassword obeys length and character class diversity', () => {
  const pwd = generatePassword({
    length: 20,
    uppercase: true,
    lowercase: true,
    numbers: true,
    symbols: true
  });
  assert.equal(pwd.length, 20);
  assert.match(pwd, /[A-Z]/);
  assert.match(pwd, /[a-z]/);
  assert.match(pwd, /[0-9]/);
  assert.match(pwd, /[!@#$%^&*_\-+=?]/);

  const digitsOnly = generatePassword({
    length: 10,
    uppercase: false,
    lowercase: false,
    numbers: true,
    symbols: false
  });
  assert.equal(digitsOnly.length, 10);
  assert.match(digitsOnly, /^[2-9]+$/);
});
