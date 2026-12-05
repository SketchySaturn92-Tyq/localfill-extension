import { ITEM_CATEGORIES, DEFAULT_SETTINGS } from '../shared/constants.js';
import { generatePassword } from '../shared/crypto.js';
import { normalizeDomain } from '../shared/vault.js';
import { doesDomainMatch } from '../shared/field-detector.js';

const ERROR_TEXT = {
  INVALID_PASSWORD: '主密码错误，无法解密本地保险库',
  PASSWORD_TOO_SHORT: '主密码至少需要 4 位字符',
  LABEL_REQUIRED: '请输入名称标签',
  VALUE_REQUIRED: '请输入需要保存的内容',
  ACCOUNT_CREDENTIALS_REQUIRED: '请至少填写账号或密码',
  DUPLICATE_ITEM: '该内容已经被存入，无需重复添加',
  INVALID_BACKUP_FORMAT: '备份文件格式无效，请选择 LocalFill 导出的 .json 文件',
  VAULT_LOCKED: '保险库已锁定，请重新解锁'
};

const state = {
  vault: { items: [] },
  settings: { ...DEFAULT_SETTINGS },
  currentCategory: 'all',
  searchQuery: '',
  currentHostname: '',
  revealedIds: new Set(),
  pendingBackup: null,
  clipboardTimer: null
};

const views = {
  setup: document.getElementById('view-setup'),
  unlock: document.getElementById('view-unlock'),
  vault: document.getElementById('view-vault'),
  editor: document.getElementById('view-editor'),
  generator: document.getElementById('view-generator'),
  settings: document.getElementById('view-settings')
};

const topbarActions = document.getElementById('topbar-actions');

function sendBg(type, data = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, ...data }, (response) => {
      if (chrome.runtime.lastError || !response) {
        resolve({ ok: false, error: chrome.runtime.lastError?.message || 'BACKGROUND_ERROR' });
        return;
      }
      resolve(response);
    });
  });
}

function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.add('hidden'), 2200);
}

function showView(name) {
  Object.entries(views).forEach(([key, el]) => {
    el.classList.toggle('hidden', key !== name);
  });
  const unlockedViews = new Set(['vault', 'editor', 'generator', 'settings']);
  topbarActions.classList.toggle('hidden', !unlockedViews.has(name));
}

function humanError(code) {
  return ERROR_TEXT[code] || code || '操作失败';
}

function showError(el, msg) {
  if (!msg) {
    el.textContent = '';
    el.classList.add('hidden');
  } else {
    el.textContent = msg;
    el.classList.remove('hidden');
  }
}

async function getActiveTabInfo() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return { tabId: null, hostname: '' };
    const url = new URL(tab.url);
    return {
      tabId: tab.id,
      hostname: normalizeDomain(url.hostname)
    };
  } catch {
    return { tabId: null, hostname: '' };
  }
}

function evaluateStrength(pwd) {
  let score = 0;
  if (pwd.length >= 6) score++;
  if (pwd.length >= 10) score++;
  if (/[A-Z]/.test(pwd) && /[a-z]/.test(pwd)) score++;
  if (/\d/.test(pwd)) score++;
  if (/[^A-Za-z0-9]/.test(pwd)) score++;
  return score;
}

function maskSecret(text) {
  if (!text) return '';
  return '•'.repeat(Math.min(12, Math.max(6, text.length)));
}

function formatDisplayValue(item, revealed) {
  if (item.category === 'account') {
    const pwdPart = revealed ? item.password : maskSecret(item.password);
    if (item.username && item.password) return `${item.username}  /  ${pwdPart}`;
    return item.username || pwdPart;
  }
  if (item.category === 'password') {
    return revealed ? item.value : maskSecret(item.value);
  }
  return item.value;
}

async function copyWithAutoClear(text, label) {
  await navigator.clipboard.writeText(text);
  const clearSec = Number(state.settings.autoClearClipboardSeconds) || 0;
  if (clearSec > 0) {
    showToast(`已复制${label}（${clearSec}秒后自动清空）`);
    clearTimeout(state.clipboardTimer);
    state.clipboardTimer = setTimeout(async () => {
      try {
        const current = await navigator.clipboard.readText();
        if (current === text) {
          await navigator.clipboard.writeText('');
        }
      } catch {
        // Ignore clipboard read permission errors when popup closes
      }
    }, clearSec * 1000);
  } else {
    showToast(`已复制${label}`);
  }
}

async function fillIntoActiveTab(item) {
  const { tabId } = await getActiveTabInfo();
  if (!tabId) {
    showToast('当前标签页不支持网页填充');
    return;
  }
  chrome.tabs.sendMessage(
    tabId,
    {
      type: 'FILL_FROM_POPUP',
      payload: {
        id: item.id,
        category: item.category,
        label: item.label,
        value: item.value || '',
        username: item.username || '',
        password: item.password || ''
      }
    },
    (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        showToast('未检测到可填充输入框，请先点击网页输入框或使用复制');
        return;
      }
      showToast(`已填入：${item.label}`);
      setTimeout(() => window.close(), 350);
    }
  );
}

function renderVaultList() {
  const listEl = document.getElementById('item-list');
  listEl.innerHTML = '';

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = (state.vault.items || []).filter((item) => {
    if (state.currentCategory !== 'all' && item.category !== state.currentCategory) {
      return false;
    }
    if (!q) return true;
    const hay = [
      item.label,
      item.domain,
      item.notes,
      item.category === 'account' ? item.username : item.category === 'password' ? '' : item.value
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  // Sort matched domain items to the top
  filtered.sort((a, b) => {
    const aMatch = doesDomainMatch(a.domain, state.currentHostname) ? 1 : 0;
    const bMatch = doesDomainMatch(b.domain, state.currentHostname) ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent =
      (state.vault.items || []).length === 0
        ? '还没有保存任何预设信息，点击右上角「+ 新增」添加手机号、邮箱或账号密码。'
        : '没有匹配当前搜索条件的预设项。';
    listEl.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const cat = ITEM_CATEGORIES[item.category] || ITEM_CATEGORIES.custom;
    const domainMatched = doesDomainMatch(item.domain, state.currentHostname);
    const revealed = state.revealedIds.has(item.id);
    const hasSecret = item.category === 'password' || item.category === 'account';

    const card = document.createElement('div');
    card.className = `item-card${domainMatched ? ' domain-matched' : ''}`;

    const top = document.createElement('div');
    top.className = 'item-top';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'item-title-wrap';
    const icon = document.createElement('span');
    icon.textContent = cat.icon;
    const label = document.createElement('span');
    label.className = 'item-label';
    label.textContent = item.label || (item.domain || cat.label);
    titleWrap.append(icon, label);

    top.appendChild(titleWrap);

    if (domainMatched) {
      const b = document.createElement('span');
      b.className = 'badge match';
      b.textContent = '当前网站';
      top.appendChild(b);
    } else if (item.domain) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = item.domain;
      top.appendChild(b);
    }

    const valBox = document.createElement('div');
    valBox.className = 'item-value-box';
    const valSpan = document.createElement('span');
    valSpan.textContent = formatDisplayValue(item, revealed);
    valBox.appendChild(valSpan);

    if (hasSecret) {
      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = 'btn ghost small';
      eyeBtn.textContent = revealed ? '隐藏' : '显示';
      eyeBtn.addEventListener('click', () => {
        if (state.revealedIds.has(item.id)) state.revealedIds.delete(item.id);
        else state.revealedIds.add(item.id);
        renderVaultList();
      });
      valBox.appendChild(eyeBtn);
    }

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const leftActions = document.createElement('div');
    leftActions.className = 'item-actions-left';

    const fillBtn = document.createElement('button');
    fillBtn.type = 'button';
    fillBtn.className = 'btn primary small';
    fillBtn.textContent = '填入网页';
    fillBtn.addEventListener('click', () => fillIntoActiveTab(item));
    leftActions.appendChild(fillBtn);

    if (item.category === 'account') {
      if (item.username) {
        const copyUserBtn = document.createElement('button');
        copyUserBtn.type = 'button';
        copyUserBtn.className = 'btn secondary small';
        copyUserBtn.textContent = '复制账号';
        copyUserBtn.addEventListener('click', () => copyWithAutoClear(item.username, '账号'));
        leftActions.appendChild(copyUserBtn);
      }
      if (item.password) {
        const copyPassBtn = document.createElement('button');
        copyPassBtn.type = 'button';
        copyPassBtn.className = 'btn secondary small';
        copyPassBtn.textContent = '复制密码';
        copyPassBtn.addEventListener('click', () => copyWithAutoClear(item.password, '密码'));
        leftActions.appendChild(copyPassBtn);
      }
    } else {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn secondary small';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', () => copyWithAutoClear(item.value, cat.label));
      leftActions.appendChild(copyBtn);
    }

    const rightActions = document.createElement('div');
    rightActions.className = 'item-actions-right';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn ghost small';
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => openEditor(item));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn danger-ghost small';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', async () => {
      const res = await sendBg('DELETE_ITEM', { itemId: item.id });
      if (res.ok) {
        state.vault = res.data.vault;
        renderVaultList();
        showToast('已删除');
      }
    });

    rightActions.append(editBtn, delBtn);
    actions.append(leftActions, rightActions);

    card.append(top, valBox, actions);
    listEl.appendChild(card);
  }
}

async function loadVaultAndShow() {
  const res = await sendBg('GET_VAULT');
  if (!res.ok) {
    showView('unlock');
    return;
  }
  state.vault = res.data.vault || { items: [] };
  state.settings = { ...DEFAULT_SETTINGS, ...(res.data.settings || {}) };
  const tabInfo = await getActiveTabInfo();
  state.currentHostname = tabInfo.hostname;
  showView('vault');
  renderVaultList();
}

function updateEditorCategoryUI() {
  const cat = document.getElementById('edit-category').value;
  const labelField = document.getElementById('editor-label-field');
  const singleGroup = document.getElementById('single-value-group');
  const accountGroup = document.getElementById('account-value-group');
  const singleLabel = document.getElementById('single-value-label');
  const singleInput = document.getElementById('edit-value');
  const genSingleBtn = document.getElementById('btn-gen-single');

  if (labelField) {
    labelField.classList.toggle('hidden', cat === 'password');
  }

  if (cat === 'account') {
    singleGroup.classList.add('hidden');
    accountGroup.classList.remove('hidden');
  } else {
    singleGroup.classList.remove('hidden');
    accountGroup.classList.add('hidden');
    genSingleBtn.classList.toggle('hidden', cat !== 'password');
    singleInput.type = cat === 'password' ? 'text' : 'text';
    if (cat === 'phone') {
      singleLabel.textContent = '手机号码';
      singleInput.placeholder = '例如：13800138000';
    } else if (cat === 'email') {
      singleLabel.textContent = '电子邮箱';
      singleInput.placeholder = '例如：name@example.com';
    } else if (cat === 'password') {
      singleLabel.textContent = '常用密码';
      singleInput.placeholder = '输入密码或点击右侧随机生成';
    } else {
      singleLabel.textContent = '自定义内容';
      singleInput.placeholder = '例如：公司税号、收货地址等';
    }
  }
}

function openEditor(item = null, presetCategory = null, presetValue = '') {
  document.getElementById('edit-id').value = item?.id || '';
  document.getElementById('editor-title').textContent = item ? '编辑预设信息' : '新增预设信息';
  document.getElementById('edit-category').value = item?.category || presetCategory || 'phone';
  document.getElementById('edit-label').value = item?.label || '';
  document.getElementById('edit-value').value = item?.value || presetValue || '';
  document.getElementById('edit-username').value = item?.username || '';
  document.getElementById('edit-password').value = item?.password || '';
  document.getElementById('edit-password').type = 'password';
  document.getElementById('btn-toggle-edit-pass').textContent = '显示';
  document.getElementById('edit-domain').value = item?.domain || '';
  document.getElementById('edit-notes').value = item?.notes || '';
  showError(document.getElementById('editor-error'), '');
  updateEditorCategoryUI();
  showView('editor');
}

function refreshGeneratedPassword() {
  const pwd = generatePassword({
    length: Number(document.getElementById('gen-length').value) || 16,
    uppercase: document.getElementById('gen-upper').checked,
    lowercase: document.getElementById('gen-lower').checked,
    numbers: document.getElementById('gen-num').checked,
    symbols: document.getElementById('gen-sym').checked
  });
  document.getElementById('gen-result').textContent = pwd;
  return pwd;
}

function syncSettingsUI() {
  document.getElementById('setting-autolock').value = String(state.settings.autoLockMinutes ?? 15);
  document.getElementById('setting-clipboard').value = String(state.settings.autoClearClipboardSeconds ?? 20);
  document.getElementById('setting-inline-trigger').checked = state.settings.showInlineTrigger !== false;
}

async function init() {
  const statusRes = await sendBg('GET_STATUS');
  if (!statusRes.ok) {
    showView('unlock');
    return;
  }
  const { initialized, unlocked, settings } = statusRes.data;
  state.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };

  if (!initialized) {
    showView('setup');
    document.getElementById('setup-password').focus();
  } else if (!unlocked) {
    showView('unlock');
    document.getElementById('unlock-password').focus();
  } else {
    await loadVaultAndShow();
  }
}

// Setup password strength meter
document.getElementById('setup-password').addEventListener('input', (e) => {
  const score = evaluateStrength(e.target.value);
  const fill = document.getElementById('setup-strength-fill');
  const text = document.getElementById('setup-strength-text');
  const widths = ['0%', '25%', '45%', '65%', '85%', '100%'];
  const colors = ['#e2e8f0', '#ef4444', '#f97316', '#eab308', '#22c55e', '#16a34a'];
  const labels = ['请输入主密码', '强度较弱', '强度一般', '强度良好', '强度较高', '非常安全'];
  fill.style.width = widths[score];
  fill.style.background = colors[score];
  text.textContent = labels[score];
});

document.getElementById('form-setup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('setup-error');
  const pwd = document.getElementById('setup-password').value;
  const confirm = document.getElementById('setup-confirm').value;
  if (pwd !== confirm) {
    showError(errEl, '两次输入的主密码不一致');
    return;
  }
  const res = await sendBg('INITIALIZE_VAULT', { masterPassword: pwd });
  if (!res.ok) {
    showError(errEl, humanError(res.error));
    return;
  }
  showError(errEl, '');
  await loadVaultAndShow();
  showToast('本地加密保险库已创建');
});

document.getElementById('form-unlock').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('unlock-error');
  const pwd = document.getElementById('unlock-password').value;
  const res = await sendBg('UNLOCK_VAULT', { masterPassword: pwd });
  if (!res.ok) {
    showError(errEl, humanError(res.error));
    return;
  }
  document.getElementById('unlock-password').value = '';
  showError(errEl, '');
  await loadVaultAndShow();
});

document.getElementById('btn-lock-now').addEventListener('click', async () => {
  await sendBg('LOCK_VAULT');
  state.vault = { items: [] };
  state.revealedIds.clear();
  showView('unlock');
  document.getElementById('unlock-password').focus();
});

document.getElementById('search-input').addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderVaultList();
});

document.getElementById('category-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (!btn) return;
  document.querySelectorAll('#category-tabs .tab').forEach((t) => t.classList.remove('active'));
  btn.classList.add('active');
  state.currentCategory = btn.dataset.cat;
  renderVaultList();
});

document.getElementById('btn-add-item').addEventListener('click', () => {
  const defaultCat = state.currentCategory !== 'all' ? state.currentCategory : 'phone';
  openEditor(null, defaultCat);
});
document.getElementById('btn-editor-back').addEventListener('click', () => showView('vault'));
document.getElementById('btn-editor-cancel').addEventListener('click', () => showView('vault'));
document.getElementById('edit-category').addEventListener('change', updateEditorCategoryUI);

document.getElementById('btn-toggle-edit-pass').addEventListener('click', () => {
  const input = document.getElementById('edit-password');
  const btn = document.getElementById('btn-toggle-edit-pass');
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = '隐藏';
  } else {
    input.type = 'password';
    btn.textContent = '显示';
  }
});

document.getElementById('btn-gen-single').addEventListener('click', () => {
  document.getElementById('edit-value').value = generatePassword({ length: 16 });
});

document.getElementById('btn-gen-account').addEventListener('click', () => {
  const input = document.getElementById('edit-password');
  input.value = generatePassword({ length: 16 });
  input.type = 'text';
  document.getElementById('btn-toggle-edit-pass').textContent = '隐藏';
});

document.getElementById('btn-fill-current-domain').addEventListener('click', async () => {
  const { hostname } = await getActiveTabInfo();
  if (!hostname) {
    showToast('当前标签页无有效域名');
    return;
  }
  document.getElementById('edit-domain').value = hostname;
});

document.getElementById('form-editor').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('editor-error');
  const category = document.getElementById('edit-category').value;
  const item = {
    id: document.getElementById('edit-id').value || undefined,
    category,
    label: document.getElementById('edit-label').value,
    value: document.getElementById('edit-value').value,
    username: document.getElementById('edit-username').value,
    password: document.getElementById('edit-password').value,
    domain: document.getElementById('edit-domain').value,
    notes: document.getElementById('edit-notes').value
  };
  const res = await sendBg('SAVE_ITEM', { item });
  if (!res.ok) {
    showError(errEl, humanError(res.error));
    return;
  }
  state.vault = res.data.vault;
  showView('vault');
  renderVaultList();
  showToast('已加密保存到本地');
});

// Generator view
document.getElementById('btn-open-generator').addEventListener('click', () => {
  refreshGeneratedPassword();
  showView('generator');
});
document.getElementById('btn-gen-back').addEventListener('click', () => showView('vault'));
document.getElementById('btn-gen-refresh').addEventListener('click', refreshGeneratedPassword);
document.getElementById('gen-length').addEventListener('input', (e) => {
  document.getElementById('gen-length-val').textContent = e.target.value;
  refreshGeneratedPassword();
});
['gen-upper', 'gen-lower', 'gen-num', 'gen-sym'].forEach((id) => {
  document.getElementById(id).addEventListener('change', refreshGeneratedPassword);
});
document.getElementById('btn-gen-copy').addEventListener('click', () => {
  const pwd = document.getElementById('gen-result').textContent;
  copyWithAutoClear(pwd, '生成的密码');
});
document.getElementById('btn-gen-save-preset').addEventListener('click', () => {
  const pwd = document.getElementById('gen-result').textContent;
  openEditor(null, 'password', pwd);
});

// Settings view
document.getElementById('btn-open-settings').addEventListener('click', () => {
  syncSettingsUI();
  showView('settings');
});
document.getElementById('btn-settings-back').addEventListener('click', () => showView('vault'));

async function saveSettingsPatch(patch) {
  const res = await sendBg('UPDATE_SETTINGS', { settings: patch });
  if (res.ok) {
    state.settings = res.data.settings;
    showToast('设置已保存');
  }
}

document.getElementById('setting-autolock').addEventListener('change', (e) => {
  saveSettingsPatch({ autoLockMinutes: Number(e.target.value) });
});
document.getElementById('setting-clipboard').addEventListener('change', (e) => {
  saveSettingsPatch({ autoClearClipboardSeconds: Number(e.target.value) });
});
document.getElementById('setting-inline-trigger').addEventListener('change', (e) => {
  saveSettingsPatch({ showInlineTrigger: e.target.checked });
});

document.getElementById('form-change-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('cp-error');
  const oldPassword = document.getElementById('cp-old').value;
  const newPassword = document.getElementById('cp-new').value;
  const confirm = document.getElementById('cp-confirm').value;
  if (newPassword !== confirm) {
    showError(errEl, '两次输入的新密码不一致');
    return;
  }
  const res = await sendBg('CHANGE_MASTER_PASSWORD', { oldPassword, newPassword });
  if (!res.ok) {
    showError(errEl, humanError(res.error));
    return;
  }
  showError(errEl, '');
  e.target.reset();
  showToast('主密码已更新并重新加密');
});

document.getElementById('btn-export-backup').addEventListener('click', async () => {
  const res = await sendBg('EXPORT_BACKUP');
  if (!res.ok) {
    showToast(humanError(res.error));
    return;
  }
  const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStr = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `localfill-backup-${dateStr}.localfill.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('已导出本地加密备份');
});

function triggerBackupFilePicker() {
  const input = document.getElementById('file-import-input');
  input.value = '';
  input.click();
}

document.getElementById('btn-import-backup').addEventListener('click', triggerBackupFilePicker);
document.getElementById('btn-setup-import').addEventListener('click', triggerBackupFilePicker);

document.getElementById('file-import-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    state.pendingBackup = JSON.parse(text);
    document.getElementById('import-master-password').value = '';
    showError(document.getElementById('import-error'), '');
    document.getElementById('import-modal').classList.remove('hidden');
    document.getElementById('import-master-password').focus();
  } catch {
    showToast('无法解析备份文件，请检查是否为有效 JSON');
  }
});

document.getElementById('btn-import-cancel').addEventListener('click', () => {
  state.pendingBackup = null;
  document.getElementById('import-modal').classList.add('hidden');
});

document.getElementById('btn-import-confirm').addEventListener('click', async () => {
  const pwd = document.getElementById('import-master-password').value;
  const errEl = document.getElementById('import-error');
  const res = await sendBg('IMPORT_BACKUP', {
    backup: state.pendingBackup,
    masterPassword: pwd
  });
  if (!res.ok) {
    showError(errEl, humanError(res.error));
    return;
  }
  state.pendingBackup = null;
  document.getElementById('import-modal').classList.add('hidden');
  await loadVaultAndShow();
  showToast('备份已验证并恢复');
});

init();
