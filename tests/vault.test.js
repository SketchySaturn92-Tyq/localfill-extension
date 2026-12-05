import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyVault,
  normalizeDomain,
  upsertItem,
  deleteItem,
  validateEncryptedBackup
} from '../src/shared/vault.js';

test('normalizeDomain strips protocol, www, port, and path', () => {
  assert.equal(normalizeDomain('https://www.GitHub.com:443/login?next=/'), 'github.com');
  assert.equal(normalizeDomain('http://mail.163.com/index.htm'), 'mail.163.com');
  assert.equal(normalizeDomain(''), '');
});

test('upsertItem and deleteItem manage vault items cleanly', () => {
  let vault = createEmptyVault();
  vault = upsertItem(vault, {
    category: 'phone',
    label: '日常手机',
    value: '13900001111',
    domain: 'https://www.example.com/login'
  });
  assert.equal(vault.items.length, 1);
  assert.equal(vault.items[0].domain, 'example.com');

  const id = vault.items[0].id;
  vault = upsertItem(vault, {
    id,
    category: 'phone',
    label: '工作手机',
    value: '13900002222'
  });
  assert.equal(vault.items.length, 1);
  assert.equal(vault.items[0].label, '工作手机');
  assert.equal(vault.items[0].value, '13900002222');

  vault = deleteItem(vault, id);
  assert.equal(vault.items.length, 0);

  // Optional label: empty for password, auto-generated for others
  vault = upsertItem(vault, { category: 'password', value: 'MyStrongPass!99' });
  assert.equal(vault.items[0].label, '');
  vault = upsertItem(vault, { category: 'email', value: 'user@example.com' });
  assert.equal(vault.items[0].label, 'user@example.com');

  // Duplicate detection rejects identical content, allows editing self
  assert.throws(
    () => upsertItem(vault, { category: 'password', value: 'MyStrongPass!99' }),
    { message: 'DUPLICATE_ITEM' }
  );
  assert.throws(
    () => upsertItem(vault, { category: 'email', value: 'user@example.com', label: '工作邮箱' }),
    { message: 'DUPLICATE_ITEM' }
  );
  const emailId = vault.items[0].id;
  vault = upsertItem(vault, { id: emailId, category: 'email', value: 'user@example.com', label: '工作邮箱' });
  assert.equal(vault.items[0].label, '工作邮箱');
});

test('validateEncryptedBackup accepts valid payloads and rejects malformed ones', () => {
  assert.equal(
    validateEncryptedBackup({
      version: 1,
      iterations: 310000,
      salt: 'abc',
      iv: 'def',
      ciphertext: 'ghi'
    }),
    true
  );
  assert.equal(validateEncryptedBackup(null), false);
  assert.equal(validateEncryptedBackup({ version: 2, salt: 'a', iv: 'b', ciphertext: 'c', iterations: 310000 }), false);
  assert.equal(validateEncryptedBackup({ version: 1, salt: '', iv: 'b', ciphertext: 'c', iterations: 310000 }), false);
});
