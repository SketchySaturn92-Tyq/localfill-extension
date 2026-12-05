import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectFieldType,
  rankItemsForField,
  buildSafePreview
} from '../src/shared/field-detector.js';

test('detectFieldType identifies password, email, phone, and username fields', () => {
  assert.equal(detectFieldType({ type: 'password' }), 'password');
  assert.equal(detectFieldType({ type: 'text', placeholder: '请输入登录密码' }), 'password');
  assert.equal(detectFieldType({ type: 'email' }), 'email');
  assert.equal(detectFieldType({ type: 'text', placeholder: '请输入您的电子邮箱' }), 'email');
  assert.equal(detectFieldType({ type: 'tel' }), 'phone');
  assert.equal(detectFieldType({ type: 'text', name: 'mobile', placeholder: '请输入手机号' }), 'phone');
  assert.equal(detectFieldType({ type: 'text', autocomplete: 'username' }), 'username');
  assert.equal(detectFieldType({ type: 'text', placeholder: '搜索关键词' }), 'generic');
});

test('rankItemsForField prioritizes current domain and masks secrets in previews', () => {
  const items = [
    { id: '1', category: 'phone', label: '主力手机', value: '13812345678', domain: '', updatedAt: 100 },
    { id: '2', category: 'account', label: 'GitHub 账号', username: 'saturn@example.com', password: 'SuperSecretPassword!', domain: 'github.com', updatedAt: 200 },
    { id: '3', category: 'password', label: '通用密码', value: 'AnotherSecret999', domain: '', updatedAt: 300 }
  ];

  const rankedForGitHubPass = rankItemsForField(items, 'password', 'gist.github.com');
  assert.equal(rankedForGitHubPass[0].id, '2');
  assert.equal(rankedForGitHubPass[0].domainMatched, true);

  // Ensure plaintext passwords never appear in suggestion previews
  const serialized = JSON.stringify(rankedForGitHubPass);
  assert.ok(!serialized.includes('SuperSecretPassword!'));
  assert.ok(!serialized.includes('AnotherSecret999'));

  const rankedForPhone = rankItemsForField(items, 'phone', 'example.cn');
  assert.equal(rankedForPhone[0].id, '1');
  assert.equal(buildSafePreview(items[0]), '138****5678');

  const revealed = rankItemsForField(items, 'password', 'gist.github.com', { revealSecrets: true });
  assert.ok(revealed[0].preview.includes('SuperSecretPassword!'));
});
