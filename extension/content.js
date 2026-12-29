(() => {
  if (window.__aistudioImageOffloadLoaded) return;
  window.__aistudioImageOffloadLoaded = true;

  const sleep = (ms) => {
    if (document.visibilityState === 'hidden' && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      return chrome.runtime
        .sendMessage({ type: 'SW_SLEEP', ms })
        .catch(() => new Promise((r) => setTimeout(r, ms)));
    }
    return new Promise((r) => setTimeout(r, ms));
  };

  function normText(s) {
    return String(s || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (el.offsetParent !== null && rect.width > 0 && rect.height > 0) return true;
    if (window.innerWidth === 0 || window.innerHeight === 0) {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const st = window.getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        cur = cur.parentElement;
      }
      return true;
    }
    return false;
  }

  function queryAllDeep(selector, root = document) {
    const out = [];
    const seen = new Set();
    const stack = [root];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || !cur.querySelectorAll) continue;
      let matches = [];
      try {
        matches = cur.querySelectorAll(selector);
      } catch {
        matches = [];
      }
      for (const el of matches) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
      const all = cur.querySelectorAll('*');
      for (let i = all.length - 1; i >= 0; i -= 1) {
        if (all[i].shadowRoot) stack.push(all[i].shadowRoot);
      }
    }
    return out;
  }

  function assertNotBlocked() {
    const url = location.href;
    const captcha = document.querySelector('iframe[src*="recaptcha"], iframe[src*="turnstile"]');
    if (url.includes('accounts.google.com') || url.includes('/sorry/') || isVisible(captcha)) {
      throw new Error('Google AI Studio requires manual sign-in or human verification in this tab.');
    }
  }

  // ============================================================================
  // Right-side "Run settings" Panel Helpers
  // ============================================================================
  function getRunSettingsPanel() {
    const candidates = [
      'ms-right-side-panel',
      'ms-run-settings',
      '[aria-label*="Run settings" i]',
      '[class*="right-panel"]',
      '[class*="run-settings"]',
      'aside',
    ];
    for (const sel of candidates) {
      const el = queryAllDeep(sel).find(isVisible);
      if (el && /Run settings|运行设置|Output format|Aspect ratio|Resolution/i.test(el.innerText || '')) {
        return el;
      }
    }
    // Fallback: locate the "Run settings" heading and climb to its panel container
    const heading = queryAllDeep('h1, h2, h3, span, div, p').find(
      (el) => isVisible(el) && /^(Run settings|运行设置)$/i.test(normText(el.innerText)),
    );
    if (heading) {
      let cur = heading.parentElement;
      for (let i = 0; i < 6 && cur; i += 1) {
        if (/Output format|Aspect ratio|Resolution|Background/i.test(cur.innerText || '')) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
    return document.body;
  }

  async function ensureRunSettingsOpen() {
    let panel = getRunSettingsPanel();
    if (panel && panel !== document.body) return panel;
    const toggleBtn = queryAllDeep('button').find((b) => {
      if (!isVisible(b)) return false;
      const aria = `${b.getAttribute('aria-label') || ''} ${b.innerText || ''}`;
      return /Run settings|Toggle run settings|tune|运行设置/i.test(aria);
    });
    if (toggleBtn) {
      toggleBtn.click();
      await sleep(400);
      panel = getRunSettingsPanel();
    }
    return panel || document.body;
  }

  function getActiveModelText(panel) {
    const root = panel || getRunSettingsPanel();
    const match = (root.innerText || '').match(/(Nano Banana[^\n]*|gemini-[a-z0-9._-]+)/i);
    return match ? normText(match[1]) : null;
  }

  function findLabelNode(panel, regex) {
    const nodes = queryAllDeep('label, span, div, p, h3, h4, h5', panel).filter((el) => {
      if (!isVisible(el)) return false;
      if (el.closest('#agy-aistudio-island')) return false;
      const t = normText(el.textContent);
      return t.length > 0 && t.length <= 48 && regex.test(t);
    });
    // Prefer deepest leaf node matching the label
    nodes.sort((a, b) => (a.children?.length || 0) - (b.children?.length || 0));
    return nodes[0] || null;
  }

  async function closeOverlays() {
    for (let i = 0; i < 3; i += 1) {
      const backdrop = document.querySelector('.cdk-overlay-backdrop');
      if (backdrop) {
        backdrop.click();
        await sleep(150);
      } else {
        break;
      }
    }
  }

  async function setDropdownSetting(panel, labelRegex, targetValue) {
    const labelNode = findLabelNode(panel, labelRegex);
    if (!labelNode) return { ok: false, reason: 'label_not_found' };

    let trigger = null;
    let cur = labelNode.parentElement;
    for (let depth = 0; depth < 5 && cur && cur !== document.body; depth += 1) {
      trigger = queryAllDeep('mat-select, [role="combobox"], button[aria-haspopup="listbox"], select', cur).find(
        isVisible,
      );
      if (trigger) break;
      cur = cur.parentElement;
    }
    if (!trigger) return { ok: false, reason: 'dropdown_not_found' };

    const targetNorm = normText(targetValue).toLowerCase();
    const currentText = normText(trigger.innerText || trigger.textContent).toLowerCase();
    if (currentText === targetNorm || currentText.startsWith(`${targetNorm} `)) {
      return { ok: true, alreadySet: true, value: normText(trigger.innerText) };
    }

    if (trigger.tagName === 'SELECT') {
      const opt = [...trigger.options].find((o) => normText(o.text).toLowerCase() === targetNorm);
      if (!opt) return { ok: false, reason: `option_${targetValue}_not_found` };
      trigger.value = opt.value;
      trigger.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(200);
      return { ok: true, value: opt.text };
    }

    trigger.click();
    await sleep(300);

    const deadline = Date.now() + 3500;
    let options = [];
    while (Date.now() < deadline) {
      options = queryAllDeep('mat-option, [role="option"], .cdk-overlay-pane button, .cdk-overlay-pane [role="menuitem"]')
        .filter(isVisible);
      if (options.length > 0) break;
      await sleep(150);
    }

    const exact = options.find((o) => normText(o.innerText).toLowerCase() === targetNorm);
    const partial =
      exact ||
      options.find((o) => {
        const txt = normText(o.innerText).toLowerCase();
        return txt.startsWith(targetNorm) || txt.includes(targetNorm);
      });

    if (!partial) {
      const available = options.map((o) => normText(o.innerText)).slice(0, 12);
      await closeOverlays();
      return { ok: false, reason: `option_not_found`, available };
    }

    partial.click();
    await sleep(250);
    await closeOverlays();
    return { ok: true, value: normText(partial.innerText) };
  }

  async function setSegmentedSetting(panel, labelRegex, targetValue) {
    const labelNode = findLabelNode(panel, labelRegex);
    if (!labelNode) return { ok: false, reason: 'label_not_found' };

    const targetNorm = normText(targetValue).toLowerCase();
    let buttons = [];
    let cur = labelNode.parentElement;
    for (let depth = 0; depth < 5 && cur && cur !== document.body; depth += 1) {
      buttons = queryAllDeep('button, mat-button-toggle, [role="radio"], [role="tab"]', cur).filter(isVisible);
      if (buttons.some((b) => normText(b.innerText).toLowerCase().includes(targetNorm))) {
        break;
      }
      cur = cur.parentElement;
    }

    const match =
      buttons.find((b) => normText(b.innerText).toLowerCase() === targetNorm) ||
      buttons.find((b) => normText(b.innerText).toLowerCase().includes(targetNorm));

    if (!match) return { ok: false, reason: `button_${targetValue}_not_found` };

    const isSelected =
      match.getAttribute('aria-pressed') === 'true' ||
      match.getAttribute('aria-checked') === 'true' ||
      match.getAttribute('aria-selected') === 'true' ||
      match.classList.contains('mat-button-toggle-checked') ||
      match.classList.contains('selected') ||
      match.classList.contains('active');

    if (isSelected) {
      return { ok: true, alreadySet: true, value: normText(match.innerText) };
    }

    const clickable = match.querySelector('button') || match;
    clickable.click();
    await sleep(250);
    return { ok: true, value: normText(match.innerText) };
  }

  async function setSlideToggle(panel, labelRegex, desiredState) {
    // Ensure Tools / 工具 section is expanded if collapsed
    const toolsHeader = findLabelNode(panel, /^(Tools|工具)$/i);
    if (toolsHeader) {
      const expBtn = toolsHeader.closest('button, [aria-expanded], mat-expansion-panel-header');
      if (expBtn && expBtn.getAttribute('aria-expanded') === 'false') {
        expBtn.click();
        await sleep(300);
      }
    }

    const labelNode = findLabelNode(panel, labelRegex);
    if (!labelNode) return { ok: false, reason: 'toggle_label_not_found' };

    let toggle = null;
    let cur = labelNode.parentElement;
    for (let depth = 0; depth < 5 && cur && cur !== document.body; depth += 1) {
      toggle = queryAllDeep('button[role="switch"], input[type="checkbox"], mat-slide-toggle', cur).find(isVisible);
      if (toggle) break;
      cur = cur.parentElement;
    }
    if (!toggle) return { ok: false, reason: 'toggle_control_not_found' };

    const switchEl = toggle.matches('button[role="switch"], input[type="checkbox"]')
      ? toggle
      : toggle.querySelector('button[role="switch"], input[type="checkbox"]') || toggle;

    const currentChecked =
      switchEl.getAttribute('aria-checked') === 'true' ||
      Boolean(switchEl.checked) ||
      toggle.classList.contains('mat-mdc-slide-toggle-checked');

    if (currentChecked === Boolean(desiredState)) {
      return { ok: true, alreadySet: true, value: Boolean(desiredState) };
    }

    switchEl.click();
    await sleep(250);
    return { ok: true, value: Boolean(desiredState) };
  }

  async function setSystemInstructions(panel, text) {
    const card = findLabelNode(panel, /^(System instructions|系统指令)$/i);
    if (!card) return { ok: false, reason: 'system_instructions_not_found' };
    const clickable = card.closest('button, [role="button"], .system-instructions, div') || card;
    clickable.click();
    await sleep(300);

    const textarea = queryAllDeep('textarea').find(
      (ta) => isVisible(ta) && /system|instruction|tone|style|系统/i.test(`${ta.placeholder} ${ta.getAttribute('aria-label') || ''}`),
    );
    if (!textarea) return { ok: false, reason: 'system_instructions_textarea_not_found' };

    setNativeInputValue(textarea, text);
    await sleep(200);
    return { ok: true, length: text.length };
  }

  function setNativeInputValue(el, value) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      el.textContent = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    }
  }

  // ============================================================================
  // Prompt Input, Reference Image Upload & Run Button
  // ============================================================================
  async function waitForPromptInput(timeoutMs = 15000) {
    const selectors = [
      'ms-autosize-textarea textarea',
      'textarea[aria-label*="Type something" i]',
      'textarea[aria-label*="Start typing" i]',
      'textarea[aria-label*="prompt" i]',
      'footer textarea',
      'ms-prompt-input-wrapper textarea',
      'textarea.textarea',
      'main textarea',
      '[contenteditable="true"][role="textbox"]',
    ];
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const sel of selectors) {
        const el = queryAllDeep(sel).find((node) => {
          if (!isVisible(node)) return false;
          const aria = `${node.getAttribute('aria-label') || ''} ${node.placeholder || ''}`;
          if (/system instruction/i.test(aria)) return false;
          return true;
        });
        if (el) return el;
      }
      await sleep(300);
    }
    return null;
  }

  function base64ToFile(base64, name, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], name || 'reference.png', { type: mimeType || 'image/png' });
  }

  async function attachReferenceImages(inputEl, referenceImages) {
    if (!Array.isArray(referenceImages) || referenceImages.length === 0) return { ok: true, count: 0 };

    const files = referenceImages.map((img) => base64ToFile(img.base64, img.name, img.mimeType));
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);

    const beforeImgs = queryAllDeep('img').length;

    // Strategy 1: Paste event on prompt input (Angular/AI Studio supports image paste natively)
    inputEl.focus();
    const pasteEvt = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    inputEl.dispatchEvent(pasteEvt);

    // Wait up to 2s for paste preview images to appear before falling back to file input
    let pasted = false;
    const waitDeadline = Date.now() + 2000;
    while (Date.now() < waitDeadline) {
      await sleep(300);
      if (queryAllDeep('img').length > beforeImgs || document.querySelector('ms-prompt-chunk img, .attachment-preview, .media-chip, [class*="media-preview"], [class*="file-preview"]')) {
        pasted = true;
        break;
      }
    }

    // Strategy 2: Only if paste produced zero new preview images, try input[type="file"]
    if (!pasted) {
      const fileInput = queryAllDeep('input[type="file"]').find((inp) => !inp.disabled);
      if (fileInput) {
        try {
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(1000);
        } catch {
          // Ignore if browser blocks programmatic file assignment.
        }
      }
    }
    return { ok: true, count: files.length, method: pasted ? 'paste' : 'file_input' };
  }

  function findRunButton() {
    const selectors = [
      'ms-run-button button',
      'button[aria-label="Run"]',
      'button[aria-label="运行"]',
      'button.run-button',
    ];
    for (const sel of selectors) {
      const btn = queryAllDeep(sel).find(isVisible);
      if (btn) return btn;
    }
    return queryAllDeep('button').find(
      (b) => isVisible(b) && /^(Run|运行)(\s*Ctrl|$)/i.test(normText(b.innerText)),
    );
  }

  function isGeneratingNow() {
    const stopBtn = queryAllDeep('button').find((b) => {
      if (!isVisible(b)) return false;
      const label = `${b.getAttribute('aria-label') || ''} ${normText(b.innerText)}`;
      return /^(Stop|Cancel|停止|取消)$/i.test(label) || /Stop generating|停止生成/i.test(label);
    });
    if (stopBtn) return true;

    const runBtn = findRunButton();
    if (runBtn) {
      const txt = normText(runBtn.innerText);
      if (/Stop|Cancel|Running|停止|生成中/i.test(txt)) return true;
      if (runBtn.querySelector('mat-spinner, mat-progress-spinner, [role="progressbar"]')) return true;
    }
    return false;
  }

  // ============================================================================
  // Generated Image Discovery & Lossless Extraction
  // ============================================================================
  function findGeneratedImageElements() {
    return queryAllDeep('img').filter((img) => {
      if (!isVisible(img)) return false;
      if (img.closest('#agy-aistudio-island, header, nav, aside, ms-right-side-panel, .avatar, [class*="avatar"]')) {
        return false;
      }
      const src = img.currentSrc || img.src || '';
      if (!src) return false;
      // Generated images in AI Studio are data:image/*, blob:https://aistudio..., or googleusercontent URLs
      const isCandidateSrc =
        src.startsWith('data:image/') ||
        src.startsWith('blob:') ||
        src.includes('googleusercontent.com') ||
        src.includes('aistudio.google.com');
      if (!isCandidateSrc) return false;
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      return (w >= 128 && h >= 48) || (w >= 256 && h >= 32);
    });
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
    }
    return btoa(parts.join(''));
  }

  async function extractImagePayload(img) {
    const src = img.currentSrc || img.src || '';
    const width = img.naturalWidth || img.width || null;
    const height = img.naturalHeight || img.height || null;

    // 1. Direct data URI (100% lossless, preserves alpha transparency)
    const dataMatch = src.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (dataMatch) {
      return {
        mimeType: dataMatch[1],
        base64: dataMatch[2],
        width,
        height,
      };
    }

    // 2. Fetch blob: or authenticated URL (100% lossless original bytes)
    try {
      const resp = await fetch(src, { credentials: 'include' });
      if (resp.ok) {
        const blob = await resp.blob();
        const buf = await blob.arrayBuffer();
        return {
          mimeType: blob.type || 'image/png',
          base64: arrayBufferToBase64(buf),
          width,
          height,
        };
      }
    } catch {
      // Fall back to canvas extraction below
    }

    // 3. Offscreen canvas fallback (preserves PNG alpha channel)
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    const commaIdx = dataUrl.indexOf(',');
    return {
      mimeType: 'image/png',
      base64: dataUrl.slice(commaIdx + 1),
      width: canvas.width,
      height: canvas.height,
    };
  }

  function collectModelText() {
    const turns = queryAllDeep('ms-chat-turn, .model-prompt-container, [data-turn-role="Model"]').filter(isVisible);
    if (turns.length === 0) return '';
    return normText(turns[turns.length - 1].innerText || '');
  }

  function probeDomSummary() {
    const panel = getRunSettingsPanel();
    const selects = queryAllDeep('mat-select, [role="combobox"]', panel)
      .filter(isVisible)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        aria: el.getAttribute('aria-label') || '',
        text: normText(el.innerText).slice(0, 60),
      }));
    const toggles = queryAllDeep('button[role="switch"], mat-slide-toggle', panel)
      .filter(isVisible)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        aria: el.getAttribute('aria-label') || '',
        checked: el.getAttribute('aria-checked'),
      }));
    const runBtn = findRunButton();
    return {
      url: location.href,
      activeModel: getActiveModelText(panel),
      hasRunSettingsPanel: panel !== document.body,
      selectsCount: selects.length,
      selects: selects.slice(0, 10),
      togglesCount: toggles.length,
      toggles: toggles.slice(0, 10),
      runButtonFound: Boolean(runBtn),
      runButtonText: runBtn ? normText(runBtn.innerText) : null,
      existingImagesCount: findGeneratedImageElements().length,
    };
  }

  // ============================================================================
  // Job Execution
  // ============================================================================
  const jobs = new Map();

  async function runGenerationJob(jobId, payload) {
    const job = jobs.get(jobId);
    const warnings = [];
    const appliedSettings = {};

    try {
      assertNotBlocked();

      job.debug = { stage: 'open_run_settings' };
      const panel = await ensureRunSettingsOpen();

      // Apply Run settings matching the user's AI Studio panel
      if (payload.outputFormat) {
        job.debug = { stage: 'set_output_format', value: payload.outputFormat };
        const r = await setSegmentedSetting(panel, /^(Output format|输出格式)$/i, payload.outputFormat);
        appliedSettings.outputFormat = r;
        if (!r.ok) warnings.push(`outputFormat (${payload.outputFormat}): ${r.reason}`);
      }

      if (payload.aspectRatio) {
        job.debug = { stage: 'set_aspect_ratio', value: payload.aspectRatio };
        const r = await setDropdownSetting(panel, /^(Aspect ratio|宽高比)$/i, payload.aspectRatio);
        appliedSettings.aspectRatio = r;
        if (!r.ok) warnings.push(`aspectRatio (${payload.aspectRatio}): ${r.reason}`);
      }

      if (payload.resolution) {
        job.debug = { stage: 'set_resolution', value: payload.resolution };
        const r = await setDropdownSetting(panel, /^(Resolution|分辨率)$/i, payload.resolution);
        appliedSettings.resolution = r;
        if (!r.ok) warnings.push(`resolution (${payload.resolution}): ${r.reason}`);
      }

      if (payload.background) {
        job.debug = { stage: 'set_background', value: payload.background };
        const r = await setSegmentedSetting(panel, /^(Background|背景)$/i, payload.background);
        appliedSettings.background = r;
        if (!r.ok) warnings.push(`background (${payload.background}): ${r.reason}`);
      }

      if (payload.thinkingLevel) {
        const mappedThinking = /^low$/i.test(payload.thinkingLevel) ? 'Minimal' : payload.thinkingLevel;
        job.debug = { stage: 'set_thinking_level', value: mappedThinking };
        const r = await setDropdownSetting(panel, /^(Thinking level|思考等级)$/i, mappedThinking);
        appliedSettings.thinkingLevel = r;
        if (!r.ok) warnings.push(`thinkingLevel (${payload.thinkingLevel}): ${r.reason}`);
      }

      if (typeof payload.systemInstructions === 'string' && payload.systemInstructions.trim()) {
        job.debug = { stage: 'set_system_instructions' };
        const r = await setSystemInstructions(panel, payload.systemInstructions.trim());
        appliedSettings.systemInstructions = r;
        if (!r.ok) warnings.push(`systemInstructions: ${r.reason}`);
      }

      if (typeof payload.groundingSearch === 'boolean') {
        job.debug = { stage: 'set_grounding_search', value: payload.groundingSearch };
        const r = await setSlideToggle(panel, /Grounding with Google Search/i, payload.groundingSearch);
        appliedSettings.groundingSearch = r;
        if (!r.ok) warnings.push(`groundingSearch: ${r.reason}`);
      }

      if (typeof payload.imageSearch === 'boolean') {
        job.debug = { stage: 'set_image_search', value: payload.imageSearch };
        const r = await setSlideToggle(panel, /^Image search$/i, payload.imageSearch);
        appliedSettings.imageSearch = r;
        if (!r.ok) warnings.push(`imageSearch: ${r.reason}`);
      }

      job.debug = { stage: 'locate_prompt_input' };
      const inputEl = await waitForPromptInput(15000);
      if (!inputEl) {
        throw new Error('Could not find Google AI Studio prompt input box. Ensure you are logged in.');
      }

      if (Array.isArray(payload.referenceImages) && payload.referenceImages.length > 0) {
        job.debug = { stage: 'attach_reference_images', count: payload.referenceImages.length };
        await attachReferenceImages(inputEl, payload.referenceImages);
        await sleep(1000);
      }

      job.debug = { stage: 'fill_prompt' };
      setNativeInputValue(inputEl, payload.prompt);
      await sleep(500);

      // Snapshot existing images AFTER attaching reference images & filling prompt
      // so uploaded reference previews are never mistaken for generated outputs.
      const beforeSrcs = new Set(findGeneratedImageElements().map((img) => img.currentSrc || img.src));

      job.debug = { stage: 'click_run' };
      let runBtn = null;
      const runReadyDeadline = Date.now() + 10000;
      while (Date.now() < runReadyDeadline) {
        runBtn = findRunButton();
        if (runBtn && !runBtn.disabled && runBtn.getAttribute('aria-disabled') !== 'true') {
          break;
        }
        await sleep(300);
      }
      if (runBtn && !runBtn.disabled && runBtn.getAttribute('aria-disabled') !== 'true') {
        runBtn.click();
      } else {
        inputEl.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }),
        );
      }

      // Wait for generation to start & finish
      const timeoutMs = Number(payload.timeoutMs || 180000);
      const runClickedAt = Date.now();
      const deadline = runClickedAt + timeoutMs;
      let sawGenerating = false;
      let stableImageChecks = 0;
      let newImages = [];

      job.debug = { stage: 'waiting_for_image' };
      while (Date.now() < deadline) {
        await sleep(600);
        assertNotBlocked();

        const generating = isGeneratingNow();
        if (generating) sawGenerating = true;

        const currentImages = findGeneratedImageElements();
        newImages = currentImages.filter((img) => {
          const src = img.currentSrc || img.src;
          return src && !beforeSrcs.has(src) && img.complete && (img.naturalWidth || 0) >= 128;
        });

        job.debug = {
          stage: 'waiting_for_image',
          generating,
          sawGenerating,
          newImageCount: newImages.length,
        };

        const waitedLongEnough = sawGenerating || Date.now() - runClickedAt > 2500;
        if (newImages.length > 0 && !generating && waitedLongEnough) {
          stableImageChecks += 1;
          if (stableImageChecks >= 2) break;
        } else {
          stableImageChecks = 0;
        }

        // After generation stops (Stop -> Run), Nano Banana 3 can take 15-35s to
        // finish inserting/decoding the image (or briefly flicker out of "generating"
        // between thinking and rendering). Poll up to 45s (respecting job deadline)
        // and exit immediately as soon as the image is ready.
        if (sawGenerating && !generating && newImages.length === 0) {
          const graceDeadline = Math.min(deadline, Date.now() + 90000);
          while (Date.now() < graceDeadline) {
            await sleep(500);
            if (isGeneratingNow()) {
              // Generation resumed; return to the outer wait loop.
              break;
            }
            const graceCurrent = findGeneratedImageElements();
            const graceReady = graceCurrent.filter((img) => {
              const src = img.currentSrc || img.src;
              return src && !beforeSrcs.has(src) && img.complete && (img.naturalWidth || 0) >= 128;
            });
            const graceIncomplete = graceCurrent.filter((img) => {
              const src = img.currentSrc || img.src;
              return src && !beforeSrcs.has(src) && (!img.complete || (img.naturalWidth || 0) < 128);
            });
            job.debug = {
              stage: 'grace_waiting_for_image',
              beforeCount: beforeSrcs.size,
              currentCount: graceCurrent.length,
              readyCount: graceReady.length,
              incompleteCount: graceIncomplete.length,
            };
            if (graceReady.length > 0) {
              newImages = graceReady;
              break;
            }
          }
          if (newImages.length > 0 || !isGeneratingNow()) {
            break;
          }
        }
      }

      job.debug = { stage: 'extracting_images', count: newImages.length };
      const extracted = [];
      for (const img of newImages) {
        const payloadImg = await extractImagePayload(img);
        if (payloadImg?.base64) extracted.push(payloadImg);
      }

      job.status = 'done';
      job.result = {
        images: extracted,
        text: collectModelText(),
        activeModel: getActiveModelText(panel),
        appliedSettings,
        warnings,
      };
    } catch (err) {
      job.status = 'error';
      job.error = err?.message || String(err);
    }
  }

  // ============================================================================
  // In-Page Control Island
  // ============================================================================
  function shouldShowIsland() {
    const u = location.href;
    if (/omni|veo|video|agy_role=chat|agy_role=video/i.test(u)) return false;
    if (/nano-banana|imagen|image|agy_role=image/i.test(u)) return true;
    const model = getActiveModelText();
    return Boolean(model && /nano\s*banana|imagen/i.test(model));
  }

  function mountIsland() {
    const existing = document.getElementById('agy-aistudio-island');
    if (!shouldShowIsland()) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    const root = document.createElement('div');
    root.id = 'agy-aistudio-island';
    root.innerHTML = `
      <span class="agy-dot" data-state="offline"></span>
      <span class="agy-label">AI Studio 生图外脑</span>
      <span class="agy-badge">Nano Banana 3</span>
      <span class="agy-status">连接中...</span>
      <button type="button" class="agy-btn" data-action="pause">暂停</button>
    `;
    root.querySelector('[data-action="pause"]').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'TOGGLE_PAUSE' }).then(renderIslandState).catch(() => {});
    });
    document.body.appendChild(root);

    chrome.runtime.sendMessage({ type: 'GET_ISLAND_STATE' }).then(renderIslandState).catch(() => {});
  }

  function renderIslandState(state) {
    const root = document.getElementById('agy-aistudio-island');
    if (!root || !state) return;
    const dot = root.querySelector('.agy-dot');
    const badge = root.querySelector('.agy-badge');
    const status = root.querySelector('.agy-status');
    const pauseBtn = root.querySelector('[data-action="pause"]');

    if (badge && state.modelLabel) {
      badge.textContent = state.modelLabel;
    }
    if (state.paused) {
      dot.dataset.state = 'paused';
      status.textContent = '已暂停';
      pauseBtn.textContent = '恢复';
    } else if (!state.connected) {
      dot.dataset.state = 'offline';
      status.textContent = '未连接';
      pauseBtn.textContent = '暂停';
    } else if (state.busy) {
      dot.dataset.state = 'busy';
      status.textContent = '生图中...';
      pauseBtn.textContent = '暂停';
    } else {
      dot.dataset.state = 'online';
      status.textContent = '就绪';
      pauseBtn.textContent = '暂停';
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'ISLAND_STATE') {
      mountIsland();
      renderIslandState(msg);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'STATUS') {
      mountIsland();
      const panel = getRunSettingsPanel();
      const resp = {
        url: location.href,
        title: document.title,
        currentModel: getActiveModelText(panel),
        hasRunSettings: panel !== document.body,
        inputReady: Boolean(document.querySelector('textarea')),
      };
      if (msg.probeDom) {
        resp.domProbe = probeDomSummary();
      }
      sendResponse(resp);
      return false;
    }

    if (msg.type === 'GEN_START') {
      const { jobId, payload } = msg;
      jobs.set(jobId, { status: 'running', debug: { stage: 'queued' } });
      runGenerationJob(jobId, payload);
      sendResponse({ accepted: true, jobId });
      return false;
    }

    if (msg.type === 'GEN_POLL') {
      const job = jobs.get(msg.jobId);
      if (!job) {
        sendResponse({ status: 'error', error: 'Unknown jobId' });
        return false;
      }
      if (job.status === 'done') {
        const res = job.result;
        jobs.delete(msg.jobId);
        sendResponse({ status: 'done', result: res });
        return false;
      }
      if (job.status === 'error') {
        const err = job.error;
        jobs.delete(msg.jobId);
        sendResponse({ status: 'error', error: err });
        return false;
      }
      sendResponse({ status: 'running', debug: job.debug });
      return false;
    }

    return false;
  });

  if (document.body) {
    mountIsland();
  } else {
    window.addEventListener('DOMContentLoaded', mountIsland, { once: true });
  }
})();
