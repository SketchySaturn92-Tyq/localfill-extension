import { ITEM_CATEGORIES } from './constants.js';

/**
 * Create a fresh empty vault structure.
 */
export function createEmptyVault() {
  return {
    version: 1,
    updatedAt: Date.now(),
    items: []
  };
}

/**
 * Normalize a domain or URL into a clean lowercase hostname without www.
 */
export function normalizeDomain(input) {
  if (!input || typeof input !== 'string') return '';
  let value = input.trim().toLowerCase();
  if (!value) return '';
  value = value.replace(/^[a-z]+:\/\//i, '');
  value = value.split('/')[0].split('?')[0].split('#')[0];
  value = value.split(':')[0];
  value = value.replace(/^www\./, '');
  return value;
}

/**
 * Generate a unique item ID using Web Crypto when available.
 */
function generateId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `lf_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Build a validated vault item from user input.
 */
export function createItem(data) {
  const category = ITEM_CATEGORIES[data?.category] ? data.category : 'custom';
  const now = Date.now();
  const domain = normalizeDomain(data?.domain || '');
  const notes = String(data?.notes || '').trim();
  let label = String(data?.label || '').trim();

  if (category === 'account') {
    const username = String(data?.username || '').trim();
    const password = String(data?.password || '');
    if (!username && !password) {
      throw new Error('ACCOUNT_CREDENTIALS_REQUIRED');
    }
    if (!label) {
      label = username || domain || ITEM_CATEGORIES.account.label;
    }
    return {
      id: data?.id || generateId(),
      category,
      label,
      value: '',
      username,
      password,
      domain,
      notes,
      createdAt: data?.createdAt || now,
      updatedAt: now
    };
  }

  const value = String(data?.value || '');
  if (!value.trim()) {
    throw new Error('VALUE_REQUIRED');
  }
  const cleanValue = category === 'password' ? value : value.trim();
  if (!label && category !== 'password') {
    label = cleanValue.length > 24 ? `${cleanValue.slice(0, 24)}…` : cleanValue;
  }
  return {
    id: data?.id || generateId(),
    category,
    label,
    value: cleanValue,
    username: '',
    password: '',
    domain,
    notes,
    createdAt: data?.createdAt || now,
    updatedAt: now
  };
}

/**
 * Find an existing item with identical content in the same category (excluding same id on edit).
 */
export function findDuplicateItem(vault, candidate) {
  const items = Array.isArray(vault?.items) ? vault.items : [];
  return items.find((item) => {
    if (candidate.id && item.id === candidate.id) return false;
    if (item.category !== candidate.category) return false;
    if (candidate.category === 'account') {
      return (item.username || '') === (candidate.username || '') &&
        (item.password || '') === (candidate.password || '');
    }
    return (item.value || '') === (candidate.value || '');
  }) || null;
}

/**
 * Add or update an item inside a vault copy, returning the updated vault.
 */
export function upsertItem(vault, data) {
  const base = vault && Array.isArray(vault.items) ? vault : createEmptyVault();
  const existingIndex = data?.id ? base.items.findIndex((item) => item.id === data.id) : -1;
  const now = Date.now();

  let nextItem;
  if (existingIndex >= 0) {
    const existing = base.items[existingIndex];
    nextItem = createItem({
      ...existing,
      ...data,
      id: existing.id,
      createdAt: existing.createdAt
    });
  } else {
    nextItem = createItem(data);
  }

  if (findDuplicateItem(base, nextItem)) {
    throw new Error('DUPLICATE_ITEM');
  }

  const items = [...base.items];
  if (existingIndex >= 0) {
    items[existingIndex] = nextItem;
  } else {
    items.unshift(nextItem);
  }

  return {
    ...base,
    updatedAt: now,
    items
  };
}

/**
 * Remove an item by ID from the vault, returning the updated vault.
 */
export function deleteItem(vault, itemId) {
  const base = vault && Array.isArray(vault.items) ? vault : createEmptyVault();
  return {
    ...base,
    updatedAt: Date.now(),
    items: base.items.filter((item) => item.id !== itemId)
  };
}

/**
 * Validate the structure of an imported encrypted backup payload.
 */
export function validateEncryptedBackup(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (Number(obj.version) !== 1) return false;
  if (typeof obj.salt !== 'string' || !obj.salt) return false;
  if (typeof obj.iv !== 'string' || !obj.iv) return false;
  if (typeof obj.ciphertext !== 'string' || !obj.ciphertext) return false;
  if (!Number.isFinite(Number(obj.iterations)) || Number(obj.iterations) < 10000) return false;
  return true;
}
