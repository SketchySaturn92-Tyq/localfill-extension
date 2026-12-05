export const VAULT_STORAGE_KEY = 'localfill_encrypted_vault';
export const SETTINGS_STORAGE_KEY = 'localfill_settings';
export const SESSION_STATE_KEY = 'localfill_session';
export const LOCK_CHECK_ALARM = 'localfill_lock_check';

export const DEFAULT_SETTINGS = Object.freeze({
  autoLockMinutes: 15,
  showInlineTrigger: true,
  autoClearClipboardSeconds: 20
});

export const ITEM_CATEGORIES = Object.freeze({
  account: { id: 'account', label: '账号套装', icon: '🔐' },
  phone: { id: 'phone', label: '手机号', icon: '📱' },
  email: { id: 'email', label: '邮箱', icon: '📧' },
  password: { id: 'password', label: '常用密码', icon: '🔑' },
  custom: { id: 'custom', label: '自定义', icon: '📝' }
});

export const CATEGORY_LIST = Object.freeze(Object.values(ITEM_CATEGORIES));
