import {
  VAULT_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  SESSION_STATE_KEY,
  LOCK_CHECK_ALARM,
  DEFAULT_SETTINGS,
  ITEM_CATEGORIES
} from '../shared/constants.js';
import {
  encryptVault,
  encryptWithKey,
  decryptVault,
  importSessionKey,
  PBKDF2_ITERATIONS
} from '../shared/crypto.js';
import {
  createEmptyVault,
  upsertItem,
  deleteItem,
  validateEncryptedBackup
} from '../shared/vault.js';
import { detectFieldType, rankItemsForField } from '../shared/field-detector.js';

const CONTEXT_ROOT_ID = 'localfill-root';
const CONTEXT_LOCKED_ID = 'localfill-locked';
const CONTEXT_ITEM_PREFIX = 'localfill-item:';

async function getSettings() {
  const res = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  return { ...DEFAULT_SETTINGS, ...(res[SETTINGS_STORAGE_KEY] || {}) };
}

async function getEncryptedVault() {
  const res = await chrome.storage.local.get(VAULT_STORAGE_KEY);
  return res[VAULT_STORAGE_KEY] || null;
}

async function getSessionState() {
  const res = await chrome.storage.session.get(SESSION_STATE_KEY);
  const session = res[SESSION_STATE_KEY] || null;
  if (!session) return null;

  const settings = await getSettings();
  const timeoutMs = Math.max(1, Number(settings.autoLockMinutes) || 15) * 60_000;
  if (Date.now() - (session.lastActivityAt || 0) > timeoutMs) {
    await lockVault();
    return null;
  }
  return session;
}

async function touchSessionActivity(session) {
  if (!session) return;
  await chrome.storage.session.set({
    [SESSION_STATE_KEY]: {
      ...session,
      lastActivityAt: Date.now()
    }
  });
}

async function saveSessionState({ vault, keyJwk, salt, iterations }) {
  await chrome.storage.session.set({
    [SESSION_STATE_KEY]: {
      vault,
      keyJwk,
      salt,
      iterations,
      lastActivityAt: Date.now()
    }
  });
}

async function lockVault() {
  await chrome.storage.session.remove(SESSION_STATE_KEY);
  await rebuildContextMenus();
}

async function persistVault(vault, session) {
  const cryptoKey = await importSessionKey(session.keyJwk);
  const payload = await encryptWithKey(
    vault,
    cryptoKey,
    session.salt,
    session.iterations || PBKDF2_ITERATIONS
  );
  await chrome.storage.local.set({ [VAULT_STORAGE_KEY]: payload });
  await saveSessionState({
    vault,
    keyJwk: session.keyJwk,
    salt: session.salt,
    iterations: session.iterations || PBKDF2_ITERATIONS
  });
  await rebuildContextMenus();
}

function removeAllContextMenus() {
  return new Promise((resolve) => {
    chrome.contextMenus.removeAll(() => resolve());
  });
}

function createContextMenuItem(props) {
  return new Promise((resolve) => {
    chrome.contextMenus.create(props, () => {
      // Ignore duplicate ID errors during rapid rebuilds
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

let menuRebuildQueue = Promise.resolve();

function rebuildContextMenus() {
  menuRebuildQueue = menuRebuildQueue.then(async () => {
    await removeAllContextMenus();
    await createContextMenuItem({
      id: CONTEXT_ROOT_ID,
      title: 'LocalFill 本地快填',
      contexts: ['editable']
    });

    const session = await getSessionState();
    if (!session || !session.vault) {
      await createContextMenuItem({
        id: CONTEXT_LOCKED_ID,
        parentId: CONTEXT_ROOT_ID,
        title: '🔒 请先点击右上角插件图标解锁',
        contexts: ['editable'],
        enabled: false
      });
      return;
    }

    const items = session.vault.items || [];
    if (items.length === 0) {
      await createContextMenuItem({
        id: 'localfill-empty',
        parentId: CONTEXT_ROOT_ID,
        title: '暂无预设信息，请在插件弹窗中添加',
        contexts: ['editable'],
        enabled: false
      });
      return;
    }

    for (const item of items.slice(0, 15)) {
      const cat = ITEM_CATEGORIES[item.category] || ITEM_CATEGORIES.custom;
      const domainHint = item.domain ? ` (${item.domain})` : '';
      await createContextMenuItem({
        id: `${CONTEXT_ITEM_PREFIX}${item.id}`,
        parentId: CONTEXT_ROOT_ID,
        title: `${cat.icon} ${item.label}${domainHint}`,
        contexts: ['editable']
      });
    }
  });
  return menuRebuildQueue;
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(LOCK_CHECK_ALARM);
  if (!existing) {
    chrome.alarms.create(LOCK_CHECK_ALARM, { periodInMinutes: 1 });
  }
}

function isExtensionPageSender(sender) {
  return sender && sender.id === chrome.runtime.id && !sender.tab;
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureAlarm();
  await rebuildContextMenus();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureAlarm();
  await rebuildContextMenus();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === LOCK_CHECK_ALARM) {
    await getSessionState();
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id || !String(info.menuItemId).startsWith(CONTEXT_ITEM_PREFIX)) {
    return;
  }
  const itemId = String(info.menuItemId).slice(CONTEXT_ITEM_PREFIX.length);
  const session = await getSessionState();
  if (!session || !session.vault) {
    return;
  }
  const item = (session.vault.items || []).find((entry) => entry.id === itemId);
  if (!item) return;

  await touchSessionActivity(session);
  try {
    await chrome.tabs.sendMessage(
      tab.id,
      {
        type: 'FILL_FROM_BACKGROUND',
        payload: {
          id: item.id,
          category: item.category,
          label: item.label,
          value: item.value || '',
          username: item.username || '',
          password: item.password || ''
        }
      },
      info.frameId !== undefined ? { frameId: info.frameId } : undefined
    );
  } catch {
    // Ignore tabs where content script cannot run (e.g. chrome://)
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => sendResponse({ ok: true, data: result }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || 'UNKNOWN_ERROR' }));
  return true;
});

async function handleMessage(message, sender) {
  const type = message?.type;
  await ensureAlarm();

  // Actions callable by content scripts (strictly limited surface)
  if (type === 'GET_SUGGESTIONS') {
    const settings = await getSettings();
    const encrypted = await getEncryptedVault();
    const session = await getSessionState();

    if (!session || !session.vault) {
      return {
        initialized: Boolean(encrypted),
        unlocked: false,
        showInlineTrigger: settings.showInlineTrigger,
        fieldType: 'generic',
        suggestions: []
      };
    }

    const fieldType = detectFieldType(message.fieldMeta || {});
    const suggestions = rankItemsForField(
      session.vault.items || [],
      fieldType,
      message.hostname || ''
    );

    return {
      initialized: Boolean(encrypted),
      unlocked: true,
      showInlineTrigger: settings.showInlineTrigger,
      fieldType,
      suggestions
    };
  }

  if (type === 'GET_FILL_PAYLOAD') {
    const session = await getSessionState();
    if (!session || !session.vault) {
      throw new Error('VAULT_LOCKED');
    }
    const item = (session.vault.items || []).find((entry) => entry.id === message.itemId);
    if (!item) {
      throw new Error('ITEM_NOT_FOUND');
    }
    await touchSessionActivity(session);
    return {
      id: item.id,
      category: item.category,
      label: item.label,
      value: item.value || '',
      username: item.username || '',
      password: item.password || ''
    };
  }

  // All remaining actions are strictly restricted to extension pages (popup)
  if (!isExtensionPageSender(sender)) {
    throw new Error('FORBIDDEN_SENDER');
  }

  switch (type) {
    case 'GET_STATUS': {
      const encrypted = await getEncryptedVault();
      const session = await getSessionState();
      const settings = await getSettings();
      return {
        initialized: Boolean(encrypted),
        unlocked: Boolean(session && session.vault),
        itemCount: session?.vault?.items?.length || 0,
        settings
      };
    }

    case 'INITIALIZE_VAULT': {
      const existing = await getEncryptedVault();
      if (existing) {
        throw new Error('ALREADY_INITIALIZED');
      }
      const masterPassword = String(message.masterPassword || '');
      if (masterPassword.length < 4) {
        throw new Error('PASSWORD_TOO_SHORT');
      }
      const vault = createEmptyVault();
      const { payload, keyJwk } = await encryptVault(vault, masterPassword);
      await chrome.storage.local.set({ [VAULT_STORAGE_KEY]: payload });
      await saveSessionState({
        vault,
        keyJwk,
        salt: payload.salt,
        iterations: payload.iterations
      });
      await rebuildContextMenus();
      return { initialized: true, unlocked: true };
    }

    case 'UNLOCK_VAULT': {
      const encrypted = await getEncryptedVault();
      if (!encrypted) {
        throw new Error('NOT_INITIALIZED');
      }
      const masterPassword = String(message.masterPassword || '');
      const { vault, keyJwk } = await decryptVault(encrypted, masterPassword);
      await saveSessionState({
        vault,
        keyJwk,
        salt: encrypted.salt,
        iterations: encrypted.iterations
      });
      await rebuildContextMenus();
      return { unlocked: true, itemCount: vault.items?.length || 0 };
    }

    case 'LOCK_VAULT': {
      await lockVault();
      return { unlocked: false };
    }

    case 'GET_VAULT': {
      const session = await getSessionState();
      if (!session || !session.vault) {
        throw new Error('VAULT_LOCKED');
      }
      await touchSessionActivity(session);
      const settings = await getSettings();
      return {
        vault: session.vault,
        settings
      };
    }

    case 'SAVE_ITEM': {
      const session = await getSessionState();
      if (!session || !session.vault) {
        throw new Error('VAULT_LOCKED');
      }
      const nextVault = upsertItem(session.vault, message.item);
      await persistVault(nextVault, session);
      return { vault: nextVault };
    }

    case 'DELETE_ITEM': {
      const session = await getSessionState();
      if (!session || !session.vault) {
        throw new Error('VAULT_LOCKED');
      }
      const nextVault = deleteItem(session.vault, message.itemId);
      await persistVault(nextVault, session);
      return { vault: nextVault };
    }

    case 'CHANGE_MASTER_PASSWORD': {
      const encrypted = await getEncryptedVault();
      if (!encrypted) throw new Error('NOT_INITIALIZED');

      const oldPassword = String(message.oldPassword || '');
      const newPassword = String(message.newPassword || '');
      if (newPassword.length < 4) {
        throw new Error('PASSWORD_TOO_SHORT');
      }
      const { vault } = await decryptVault(encrypted, oldPassword);
      const { payload, keyJwk } = await encryptVault(vault, newPassword);
      await chrome.storage.local.set({ [VAULT_STORAGE_KEY]: payload });
      await saveSessionState({
        vault,
        keyJwk,
        salt: payload.salt,
        iterations: payload.iterations
      });
      return { changed: true };
    }

    case 'UPDATE_SETTINGS': {
      const current = await getSettings();
      const next = {
        ...current,
        ...message.settings
      };
      next.autoLockMinutes = Math.max(1, Math.min(120, Number(next.autoLockMinutes) || 15));
      next.autoClearClipboardSeconds = Math.max(0, Math.min(120, Number(next.autoClearClipboardSeconds) || 0));
      next.showInlineTrigger = Boolean(next.showInlineTrigger);
      await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
      return { settings: next };
    }

    case 'EXPORT_BACKUP': {
      const encrypted = await getEncryptedVault();
      if (!encrypted) throw new Error('NOT_INITIALIZED');
      return {
        app: 'LocalFill',
        exportedAt: new Date().toISOString(),
        encryptedVault: encrypted
      };
    }

    case 'IMPORT_BACKUP': {
      const backupObj = message.backup?.encryptedVault || message.backup;
      if (!validateEncryptedBackup(backupObj)) {
        throw new Error('INVALID_BACKUP_FORMAT');
      }
      const masterPassword = String(message.masterPassword || '');
      const { vault, keyJwk } = await decryptVault(backupObj, masterPassword);
      await chrome.storage.local.set({ [VAULT_STORAGE_KEY]: backupObj });
      await saveSessionState({
        vault,
        keyJwk,
        salt: backupObj.salt,
        iterations: backupObj.iterations
      });
      await rebuildContextMenus();
      return { imported: true, itemCount: vault.items?.length || 0 };
    }

    default:
      throw new Error('UNKNOWN_MESSAGE_TYPE');
  }
}
