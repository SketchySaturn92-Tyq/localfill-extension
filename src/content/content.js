(() => {
  if (globalThis.__localfillLoaded) return;
  globalThis.__localfillLoaded = true;

  const IGNORED_INPUT_TYPES = new Set([
    'hidden',
    'checkbox',
    'radio',
    'submit',
    'button',
    'file',
    'range',
    'color',
    'date',
    'datetime-local',
    'month',
    'time',
    'week',
    'image',
    'reset'
  ]);

  const CATEGORY_META = {
    account: { icon: '🔐', name: '账号' },
    phone: { icon: '📱', name: '手机' },
    email: { icon: '📧', name: '邮箱' },
    password: { icon: '🔑', name: '密码' },
    custom: { icon: '📝', name: '文本' }
  };

  let activeInput = null;
  let hostEl = null;
  let shadowRoot = null;
  let triggerBtn = null;
  let popoverEl = null;
  let popoverOpen = false;
  let hideTimer = null;

  function isEligibleField(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.disabled || el.readOnly) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag !== 'INPUT') return false;
    const type = (el.type || 'text').toLowerCase();
    return !IGNORED_INPUT_TYPES.has(type);
  }

  function getLabelText(el) {
    if (el.id) {
      const explicit = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (explicit) return explicit.textContent.trim();
    }
    const parentLabel = el.closest('label');
    return parentLabel ? parentLabel.textContent.trim() : '';
  }

  function extractFieldMeta(el) {
    return {
      type: el.type || 'text',
      name: el.name || '',
      id: el.id || '',
      autocomplete: el.getAttribute('autocomplete') || '',
      placeholder: el.getAttribute('placeholder') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      inputMode: el.getAttribute('inputmode') || '',
      labelText: getLabelText(el)
    };
  }

  function ensureShadowUI() {
    if (hostEl && document.documentElement.contains(hostEl)) return;
    hostEl = document.createElement('div');
    hostEl.id = 'localfill-extension-host';
    hostEl.style.all = 'initial';
    shadowRoot = hostEl.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
      .lf-trigger {
        position: fixed;
        z-index: 2147483646;
        width: 24px;
        height: 24px;
        border-radius: 6px;
        border: 1px solid rgba(79, 70, 229, 0.25);
        background: linear-gradient(135deg, #4f46e5, #3730a3);
        color: #fff;
        font-size: 12px;
        font-weight: 700;
        display: none;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        box-shadow: 0 2px 6px rgba(55, 48, 163, 0.28);
        transition: transform 0.12s ease, box-shadow 0.12s ease;
        padding: 0;
        line-height: 1;
      }
      .lf-trigger:hover {
        transform: scale(1.06);
        box-shadow: 0 3px 10px rgba(55, 48, 163, 0.38);
      }
      .lf-popover {
        position: fixed;
        z-index: 2147483647;
        width: 290px;
        max-height: 320px;
        overflow-y: auto;
        background: #ffffff;
        color: #111827;
        border: 1px solid #e5e7eb;
        border-radius: 10px;
        box-shadow: 0 12px 30px rgba(17, 24, 39, 0.16);
        display: none;
        padding: 6px;
      }
      .lf-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 8px;
        font-size: 11px;
        font-weight: 600;
        color: #374151;
        border-bottom: 1px solid #f3f4f6;
        margin-bottom: 4px;
      }
      .lf-badge {
        background: #eef2ff;
        color: #4338ca;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
      }
      .lf-item {
        width: 100%;
        text-align: left;
        border: none;
        background: transparent;
        padding: 8px;
        border-radius: 7px;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 8px;
        transition: background 0.1s ease;
      }
      .lf-item:hover {
        background: #eef2ff;
      }
      .lf-item-icon {
        font-size: 15px;
        flex-shrink: 0;
      }
      .lf-item-body {
        min-width: 0;
        flex: 1;
      }
      .lf-item-title {
        font-size: 13px;
        font-weight: 600;
        color: #111827;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .lf-domain-match {
        font-size: 10px;
        background: #dcfce7;
        color: #15803d;
        padding: 1px 5px;
        border-radius: 4px;
        font-weight: 600;
        flex-shrink: 0;
      }
      .lf-item-sub {
        font-size: 11px;
        color: #6b7280;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        margin-top: 2px;
      }
      .lf-empty {
        padding: 14px 10px;
        text-align: center;
        font-size: 12px;
        color: #374151;
        line-height: 1.5;
      }
      .lf-lock-title {
        font-weight: 600;
        color: #111827;
        margin-bottom: 4px;
      }
    `;

    triggerBtn = document.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'lf-trigger';
    triggerBtn.title = 'LocalFill 本地快填 (Alt+Shift+F)';
    triggerBtn.textContent = '⚡';

    triggerBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearHideTimer();
    });

    triggerBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (popoverOpen) {
        closePopover();
      } else {
        openSuggestionsPopover();
      }
    });

    popoverEl = document.createElement('div');
    popoverEl.className = 'lf-popover';
    popoverEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearHideTimer();
    });

    shadowRoot.appendChild(style);
    shadowRoot.appendChild(triggerBtn);
    shadowRoot.appendChild(popoverEl);
    (document.documentElement || document.body).appendChild(hostEl);
  }

  function clearHideTimer() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function positionTrigger() {
    if (!activeInput || !triggerBtn || !document.contains(activeInput)) {
      hideAll();
      return;
    }
    const rect = activeInput.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 18 || rect.bottom < 0 || rect.top > window.innerHeight) {
      triggerBtn.style.display = 'none';
      return;
    }
    const top = Math.round(rect.top + (rect.height - 24) / 2);
    const left = Math.round(Math.min(window.innerWidth - 30, rect.right - 28));
    triggerBtn.style.top = `${Math.max(4, top)}px`;
    triggerBtn.style.left = `${Math.max(4, left)}px`;
    triggerBtn.style.display = 'flex';
  }

  function positionPopover() {
    if (!activeInput || !popoverEl) return;
    const rect = activeInput.getBoundingClientRect();
    const width = 290;
    let left = rect.left;
    if (left + width > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - width - 8);
    }
    let top = rect.bottom + 6;
    if (top + 260 > window.innerHeight && rect.top > 200) {
      top = Math.max(8, rect.top - 220);
    }
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  }

  function closePopover() {
    popoverOpen = false;
    if (popoverEl) popoverEl.style.display = 'none';
  }

  function hideAll() {
    closePopover();
    if (triggerBtn) triggerBtn.style.display = 'none';
  }

  function sendRuntimeMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (response) => {
          if (chrome.runtime.lastError || !response) {
            resolve({ ok: false, error: chrome.runtime.lastError?.message || 'NO_RESPONSE' });
            return;
          }
          resolve(response);
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || 'RUNTIME_ERROR' });
      }
    });
  }

  /**
   * Set value cleanly so React, Vue, Angular, and vanilla listeners all see the update.
   */
  function setNativeValue(element, value) {
    if (!element) return false;
    const proto = element.tagName === 'TEXTAREA'
      ? globalThis.HTMLTextAreaElement.prototype
      : globalThis.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(element, value);
    } else {
      element.value = value;
    }

    element.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
    element.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));

    // Subtle confirmation flash
    const prevOutline = element.style.outline;
    const prevTransition = element.style.transition;
    element.style.transition = 'outline-color 0.2s ease';
    element.style.outline = '2px solid #4f46e5';
    setTimeout(() => {
      element.style.outline = prevOutline;
      element.style.transition = prevTransition;
    }, 650);
    return true;
  }

  function isVisibleInput(el) {
    if (!isEligibleField(el)) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function findPairFields(anchorEl) {
    const scope = anchorEl.form || anchorEl.closest('form, [role="dialog"], main, body') || document.body;
    const allInputs = Array.from(scope.querySelectorAll('input')).filter(isVisibleInput);

    const anchorIsPassword = (anchorEl.type || '').toLowerCase() === 'password';
    if (anchorIsPassword) {
      const idx = allInputs.indexOf(anchorEl);
      let userEl = null;
      for (let i = idx - 1; i >= 0; i--) {
        const t = (allInputs[i].type || 'text').toLowerCase();
        if (t !== 'password') {
          userEl = allInputs[i];
          break;
        }
      }
      return { userEl, passEl: anchorEl };
    }

    const idx = allInputs.indexOf(anchorEl);
    let passEl = null;
    for (let i = Math.max(0, idx + 1); i < allInputs.length; i++) {
      if ((allInputs[i].type || '').toLowerCase() === 'password') {
        passEl = allInputs[i];
        break;
      }
    }
    if (!passEl) {
      passEl = allInputs.find((el) => (el.type || '').toLowerCase() === 'password') || null;
    }
    return { userEl: anchorEl, passEl };
  }

  function findBestTargetInput(category) {
    if (activeInput && document.contains(activeInput) && isVisibleInput(activeInput)) {
      return activeInput;
    }
    const candidates = Array.from(document.querySelectorAll('input, textarea')).filter(isVisibleInput);
    if (candidates.length === 0) return null;

    if (category === 'password') {
      return candidates.find((el) => (el.type || '').toLowerCase() === 'password') || candidates[0];
    }
    if (category === 'email') {
      return (
        candidates.find((el) => (el.type || '').toLowerCase() === 'email') ||
        candidates.find((el) => /mail|邮箱/i.test(`${el.name} ${el.id} ${el.placeholder}`)) ||
        candidates.find((el) => (el.type || '').toLowerCase() !== 'password') ||
        candidates[0]
      );
    }
    if (category === 'phone') {
      return (
        candidates.find((el) => (el.type || '').toLowerCase() === 'tel') ||
        candidates.find((el) => /phone|mobile|tel|手机/i.test(`${el.name} ${el.id} ${el.placeholder}`)) ||
        candidates.find((el) => (el.type || '').toLowerCase() !== 'password') ||
        candidates[0]
      );
    }
    return candidates.find((el) => (el.type || '').toLowerCase() !== 'password') || candidates[0];
  }

  function applyFillPayload(payload, preferredEl = null) {
    const target = preferredEl || findBestTargetInput(payload.category);
    if (!target) return false;

    if (payload.category === 'account') {
      const { userEl, passEl } = findPairFields(target);
      const targetIsPass = (target.type || '').toLowerCase() === 'password';
      let filled = false;
      if (userEl && payload.username && !targetIsPass) {
        setNativeValue(userEl, payload.username);
        filled = true;
      } else if (userEl && payload.username && targetIsPass) {
        setNativeValue(userEl, payload.username);
        filled = true;
      }
      if (passEl && payload.password) {
        setNativeValue(passEl, payload.password);
        filled = true;
      }
      if (!filled) {
        setNativeValue(target, payload.username || payload.password || '');
      }
      return true;
    }

    return setNativeValue(target, payload.value || '');
  }

  async function openSuggestionsPopover() {
    if (!activeInput) return;
    ensureShadowUI();

    const response = await sendRuntimeMessage({
      type: 'GET_SUGGESTIONS',
      hostname: location.hostname,
      fieldMeta: extractFieldMeta(activeInput)
    });

    popoverEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'lf-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = '⚡ LocalFill 本地快填';
    const badgeSpan = document.createElement('span');
    badgeSpan.className = 'lf-badge';
    badgeSpan.textContent = '纯本地加密';
    header.appendChild(titleSpan);
    header.appendChild(badgeSpan);
    popoverEl.appendChild(header);

    if (!response.ok) {
      const errBox = document.createElement('div');
      errBox.className = 'lf-empty';
      errBox.textContent = '无法连接插件后台，请刷新页面后重试。';
      popoverEl.appendChild(errBox);
    } else if (!response.data.initialized) {
      const box = document.createElement('div');
      box.className = 'lf-empty';
      const strong = document.createElement('div');
      strong.className = 'lf-lock-title';
      strong.textContent = '尚未初始化本地保险库';
      const desc = document.createElement('div');
      desc.textContent = '请点击浏览器右上角 LocalFill 图标设置主密码并添加预设信息。';
      box.appendChild(strong);
      box.appendChild(desc);
      popoverEl.appendChild(box);
    } else if (!response.data.unlocked) {
      const box = document.createElement('div');
      box.className = 'lf-empty';
      const strong = document.createElement('div');
      strong.className = 'lf-lock-title';
      strong.textContent = '🔒 保险库已锁定';
      const desc = document.createElement('div');
      desc.textContent = '为保障数据安全，请点击右上角 LocalFill 图标输入主密码解锁。';
      box.appendChild(strong);
      box.appendChild(desc);
      popoverEl.appendChild(box);
    } else if (!response.data.suggestions || response.data.suggestions.length === 0) {
      const box = document.createElement('div');
      box.className = 'lf-empty';
      box.textContent = '暂无预设信息，请点击右上角 LocalFill 图标新增常用手机号、邮箱或密码。';
      popoverEl.appendChild(box);
    } else {
      for (const item of response.data.suggestions.slice(0, 8)) {
        const meta = CATEGORY_META[item.category] || CATEGORY_META.custom;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lf-item';

        const iconEl = document.createElement('span');
        iconEl.className = 'lf-item-icon';
        iconEl.textContent = meta.icon;

        const bodyEl = document.createElement('div');
        bodyEl.className = 'lf-item-body';

        const titleEl = document.createElement('div');
        titleEl.className = 'lf-item-title';
        const labelSpan = document.createElement('span');
        labelSpan.textContent = item.category === 'password' ? item.preview : (item.label || item.preview);
        titleEl.appendChild(labelSpan);
        if (item.domainMatched) {
          const matchBadge = document.createElement('span');
          matchBadge.className = 'lf-domain-match';
          matchBadge.textContent = '当前网站';
          titleEl.appendChild(matchBadge);
        }

        const subEl = document.createElement('div');
        subEl.className = 'lf-item-sub';
        subEl.textContent = item.category === 'password'
          ? (item.domain ? `${meta.name} · ${item.domain}` : meta.name)
          : `${meta.name} · ${item.preview}`;

        bodyEl.appendChild(titleEl);
        bodyEl.appendChild(subEl);
        btn.appendChild(iconEl);
        btn.appendChild(bodyEl);

        btn.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const fillRes = await sendRuntimeMessage({
            type: 'GET_FILL_PAYLOAD',
            itemId: item.id
          });
          if (fillRes.ok && fillRes.data) {
            applyFillPayload(fillRes.data, activeInput);
            closePopover();
          }
        });

        popoverEl.appendChild(btn);
      }
    }

    positionPopover();
    popoverEl.style.display = 'block';
    popoverOpen = true;
  }

  document.addEventListener(
    'focusin',
    async (e) => {
      const target = e.target;
      if (!isEligibleField(target)) return;
      clearHideTimer();
      activeInput = target;
      ensureShadowUI();

      const res = await sendRuntimeMessage({
        type: 'GET_SUGGESTIONS',
        hostname: location.hostname,
        fieldMeta: extractFieldMeta(target)
      });
      if (res.ok && res.data && res.data.showInlineTrigger === false) {
        if (triggerBtn) triggerBtn.style.display = 'none';
        return;
      }
      if (activeInput === target) {
        positionTrigger();
        if (res.ok && res.data && res.data.unlocked && res.data.suggestions && res.data.suggestions.length > 0) {
          openSuggestionsPopover();
        }
      }
    },
    true
  );

  document.addEventListener(
    'click',
    (e) => {
      const target = e.target;
      if (target === activeInput && isEligibleField(target) && !popoverOpen) {
        sendRuntimeMessage({
          type: 'GET_SUGGESTIONS',
          hostname: location.hostname,
          fieldMeta: extractFieldMeta(target)
        }).then((res) => {
          if (
            activeInput === target &&
            res.ok &&
            res.data &&
            res.data.showInlineTrigger !== false &&
            res.data.unlocked &&
            res.data.suggestions &&
            res.data.suggestions.length > 0
          ) {
            openSuggestionsPopover();
          }
        });
      }
    },
    true
  );

  document.addEventListener(
    'focusout',
    () => {
      clearHideTimer();
      hideTimer = setTimeout(() => {
        if (document.activeElement !== activeInput) {
          hideAll();
        }
      }, 180);
    },
    true
  );

  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && e.code === 'KeyF') {
      if (activeInput && isEligibleField(activeInput)) {
        e.preventDefault();
        openSuggestionsPopover();
      }
    } else if (e.key === 'Escape' && popoverOpen) {
      closePopover();
    }
  });

  window.addEventListener(
    'scroll',
    () => {
      if (activeInput && triggerBtn && triggerBtn.style.display !== 'none') {
        positionTrigger();
      }
      if (popoverOpen) {
        positionPopover();
      }
    },
    true
  );

  window.addEventListener('resize', () => {
    if (activeInput && triggerBtn && triggerBtn.style.display !== 'none') {
      positionTrigger();
    }
    if (popoverOpen) {
      positionPopover();
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'FILL_FROM_BACKGROUND' || message?.type === 'FILL_FROM_POPUP') {
      const success = applyFillPayload(message.payload || {});
      sendResponse({ ok: success });
      return false;
    }
    return false;
  });
})();
