import { normalizeDomain } from './vault.js';

const PASSWORD_KEYWORDS = ['password', 'passwd', 'pwd', 'passcode', '密码', '口令'];
const EMAIL_KEYWORDS = ['email', 'e-mail', 'mail', '邮箱', '电子邮箱'];
const PHONE_KEYWORDS = ['phone', 'mobile', 'tel', 'cell', 'cellphone', '手机号', '手机', '电话', '联系电话', '账号/手机'];
const USERNAME_KEYWORDS = ['user', 'username', 'account', 'login', 'uid', 'id', '账号', '用户名', '登录名'];

function hasKeyword(haystack, keywords) {
  return keywords.some((kw) => haystack.includes(kw));
}

/**
 * Infer semantic field type from HTML input attributes and labels.
 * @returns {'password' | 'email' | 'phone' | 'username' | 'generic'}
 */
export function detectFieldType(meta = {}) {
  const type = String(meta.type || 'text').toLowerCase();
  const autocomplete = String(meta.autocomplete || '').toLowerCase();
  const inputMode = String(meta.inputMode || '').toLowerCase();
  const haystack = [
    meta.name,
    meta.id,
    meta.placeholder,
    meta.ariaLabel,
    meta.labelText
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (type === 'password' || autocomplete.includes('password')) {
    return 'password';
  }
  if (type === 'email' || autocomplete === 'email') {
    return 'email';
  }
  if (type === 'tel' || autocomplete.startsWith('tel') || inputMode === 'tel') {
    return 'phone';
  }
  if (autocomplete === 'username') {
    return 'username';
  }

  if (hasKeyword(haystack, PASSWORD_KEYWORDS)) return 'password';
  if (hasKeyword(haystack, PHONE_KEYWORDS)) return 'phone';
  if (hasKeyword(haystack, EMAIL_KEYWORDS)) return 'email';
  if (hasKeyword(haystack, USERNAME_KEYWORDS)) return 'username';

  return 'generic';
}

/**
 * Produce a safe, masked preview string that NEVER reveals plaintext passwords.
 */
export function buildSafePreview(item, revealSecrets = false) {
  if (!item) return '';
  if (item.category === 'password') {
    return revealSecrets ? String(item.value || '') : '••••••••';
  }
  if (item.category === 'account') {
    const user = item.username || '';
    if (revealSecrets) {
      const pass = item.password || '';
      return user && pass ? `${user} · ${pass}` : (user || pass);
    }
    return user ? `${user} · ••••••` : '••••••••';
  }
  if (item.category === 'phone') {
    const raw = String(item.value || '');
    if (raw.length >= 7) {
      return `${raw.slice(0, 3)}****${raw.slice(-4)}`;
    }
    return raw;
  }
  if (item.category === 'custom') {
    const raw = String(item.value || '');
    return raw.length > 24 ? `${raw.slice(0, 24)}…` : raw;
  }
  return String(item.value || '');
}

/**
 * Check whether an item's domain matches the current page hostname.
 */
export function doesDomainMatch(itemDomain, currentHostname) {
  const itemHost = normalizeDomain(itemDomain);
  const pageHost = normalizeDomain(currentHostname);
  if (!itemHost || !pageHost) return false;
  return pageHost === itemHost || pageHost.endsWith(`.${itemHost}`);
}

/**
 * Score and rank vault items for a given field type and hostname.
 * Returns sanitized suggestion objects without plaintext passwords.
 */
export function rankItemsForField(items = [], fieldType = 'generic', hostname = '', options = {}) {
  const pageHost = normalizeDomain(hostname);
  const revealSecrets = Boolean(options?.revealSecrets);

  const scored = items.map((item) => {
    let score = 0;
    const domainMatches = doesDomainMatch(item.domain, pageHost);
    if (domainMatches) {
      score += 100;
    } else if (!item.domain) {
      // General presets slightly outrank unrelated domain-locked presets
      score += 10;
    }

    const looksLikeEmail = item.category === 'account' && String(item.username || '').includes('@');
    const looksLikePhone = item.category === 'account' && /^\+?\d{6,}$/.test(String(item.username || '').replace(/[\s-]/g, ''));

    if (fieldType === 'password') {
      if (item.category === 'password') score += 60;
      else if (item.category === 'account') score += 55;
    } else if (fieldType === 'phone') {
      if (item.category === 'phone') score += 65;
      else if (looksLikePhone) score += 55;
      else if (item.category === 'account') score += 25;
    } else if (fieldType === 'email') {
      if (item.category === 'email') score += 65;
      else if (looksLikeEmail) score += 55;
      else if (item.category === 'account') score += 25;
    } else if (fieldType === 'username') {
      if (item.category === 'account') score += 60;
      else if (item.category === 'email' || item.category === 'phone') score += 45;
      else if (item.category === 'custom') score += 30;
    } else {
      // generic field
      if (item.category === 'phone' || item.category === 'email') score += 35;
      else if (item.category === 'account' || item.category === 'custom') score += 30;
      else score += 10;
    }

    return {
      item,
      score,
      domainMatches
    };
  });

  scored.sort((a, b) => b.score - a.score || (b.item.updatedAt || 0) - (a.item.updatedAt || 0));

  return scored.map(({ item, domainMatches }) => ({
    id: item.id,
    category: item.category,
    label: item.label,
    domain: item.domain || '',
    domainMatched: domainMatches,
    preview: buildSafePreview(item, revealSecrets),
    canFillForm: item.category === 'account'
  }));
}
