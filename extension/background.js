const DEFAULT_PORT = 19224;
const DEFAULT_MODEL = 'gemini-nano-banana-3';
const AISTUDIO_NEW_CHAT_BASE = 'https://aistudio.google.com/prompts/new_chat';
const ALARM_NAME = 'aistudio-image-bridge-keepalive';

let ws = null;
let connectingPromise = null;
let connected = false;
let bridgeTabId = null;
let paused = false;
let busy = false;
let currentModelLabel = 'Nano Banana 3';

function buildNewChatUrl(model) {
  const m = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_MODEL;
  if (/^[a-z0-9][a-z0-9._-]+$/i.test(m)) {
    return `${AISTUDIO_NEW_CHAT_BASE}?model=${encodeURIComponent(m)}`;
  }
  return `${AISTUDIO_NEW_CHAT_BASE}?model=${encodeURIComponent(DEFAULT_MODEL)}`;
}

async function loadState() {
  const data = await chrome.storage.local.get(['paused', 'bridgePort', 'dedicatedTabId']);
  paused = Boolean(data.paused);
  if (bridgeTabId == null && typeof data.dedicatedTabId === 'number') {
    bridgeTabId = data.dedicatedTabId;
  }
  return {
    port: Number(data.bridgePort || DEFAULT_PORT),
    paused,
  };
}

async function setDedicatedTabId(tabId) {
  bridgeTabId = tabId ?? null;
  if (bridgeTabId != null) {
    await chrome.storage.local.set({ dedicatedTabId: bridgeTabId }).catch(() => {});
  } else {
    await chrome.storage.local.remove('dedicatedTabId').catch(() => {});
  }
}

function isImageTabUrl(url) {
  if (!url || !url.startsWith('https://aistudio.google.com')) return false;
  if (/omni|veo|video|agy_role=chat/i.test(url)) return false;
  return /nano-banana|imagen|image|agy_role=image/i.test(url);
}

function getIslandState() {
  return {
    type: 'ISLAND_STATE',
    connected,
    paused,
    busy,
    modelLabel: currentModelLabel,
  };
}

async function broadcastIslandState() {
  const tabs = await chrome.tabs.query({ url: 'https://aistudio.google.com/*' }).catch(() => []);
  const state = getIslandState();
  for (const tab of tabs) {
    if (tab.id != null) {
      chrome.tabs.sendMessage(tab.id, state).catch(() => {});
    }
  }
}

function sendOnSocket(sock, obj) {
  if (sock && sock.readyState === WebSocket.OPEN) {
    sock.send(JSON.stringify(obj));
  }
}

function sendWs(obj) {
  sendOnSocket(ws, obj);
}

function connectHub() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    return Promise.resolve(true);
  }
  if (connectingPromise) {
    return connectingPromise;
  }

  connectingPromise = (async () => {
    const { port } = await loadState();
    if (ws && ws.readyState === WebSocket.OPEN) {
      return true;
    }

    let sock;
    try {
      sock = new WebSocket(`ws://127.0.0.1:${port}/ext`);
    } catch {
      connected = false;
      await broadcastIslandState();
      return false;
    }

    ws = sock;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };

      const timeout = setTimeout(() => finish(false), 3000);

      sock.addEventListener('open', async () => {
        clearTimeout(timeout);
        if (ws !== sock) {
          sock.close(1000);
          finish(false);
          return;
        }
        connected = true;
        sendOnSocket(sock, {
          type: 'hello',
          version: chrome.runtime.getManifest().version,
          paused,
          currentModel: currentModelLabel,
        });
        await broadcastIslandState();
        finish(true);
      });

      sock.addEventListener('message', async (evt) => {
        if (ws !== sock) return;
        let msg;
        try {
          msg = JSON.parse(String(evt.data));
        } catch {
          return;
        }

        if (msg.type === 'ping') {
          sendOnSocket(sock, { type: 'pong', ts: Date.now() });
          return;
        }

        if (msg.type === 'request' && msg.id) {
          try {
            const result = await handleHubRequest(msg.action, msg.payload || {});
            sendOnSocket(sock, { type: 'response', id: msg.id, ok: true, result });
          } catch (err) {
            sendOnSocket(sock, {
              type: 'response',
              id: msg.id,
              ok: false,
              error: err?.message || String(err),
            });
          }
        }
      });

      sock.addEventListener('close', async () => {
        clearTimeout(timeout);
        if (ws === sock) {
          connected = false;
          busy = false;
          ws = null;
          await broadcastIslandState();
        }
        finish(false);
      });

      sock.addEventListener('error', () => {
        // Close listener handles state reset.
      });
    });
  })().finally(() => {
    connectingPromise = null;
  });

  return connectingPromise;
}

function waitForTabReady(tabId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poller);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };

    const timer = setTimeout(finish, timeoutMs);

    function onUpdated(id, info) {
      if (id === tabId && info.status === 'complete') {
        finish();
      }
    }

    chrome.tabs.onUpdated.addListener(onUpdated);

    const poller = setInterval(async () => {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab?.status === 'complete') {
        const pong = await chrome.tabs.sendMessage(tabId, { type: 'PING' }).catch(() => null);
        if (pong?.ok) finish();
      }
    }, 500);
  });
}

async function sendTabMessageWithRetry(tabId, message, retries = 12) {
  let lastErr;
  let reloaded = false;
  for (let i = 0; i < retries; i += 1) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
      lastErr = err;
      const errMsg = err?.message || String(err);
      if (!reloaded && /Receiving end does not exist/i.test(errMsg) && i >= 1) {
        reloaded = true;
        await chrome.tabs.reload(tabId).catch(() => {});
        await waitForTabReady(tabId, 20000);
        continue;
      }
      await new Promise((r) => setTimeout(r, 450));
    }
  }
  throw lastErr || new Error('Failed to communicate with Google AI Studio tab content script.');
}

async function getOrCreateAiStudioTab({ createIfMissing = true, targetUrl = null } = {}) {
  const urlToOpen = targetUrl || buildNewChatUrl(DEFAULT_MODEL);
  await loadState();

  if (bridgeTabId != null) {
    const existing = await chrome.tabs.get(bridgeTabId).catch(() => null);
    if (
      existing &&
      existing.url &&
      existing.url.startsWith('https://aistudio.google.com') &&
      !/omni|veo|video|agy_role=chat/i.test(existing.url)
    ) {
      return existing;
    }
    await setDedicatedTabId(null);
  }

  // Only adopt an existing tab that explicitly belongs to image generation; never hijack chat or video tabs.
  const tabs = await chrome.tabs.query({ url: 'https://aistudio.google.com/*' });
  const imageTab = tabs.find((t) => isImageTabUrl(t.url || ''));
  if (imageTab) {
    await setDedicatedTabId(imageTab.id);
    return imageTab;
  }

  if (!createIfMissing) return null;

  const normalWindows = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
  const targetWindow =
    normalWindows.find((w) => w.focused) ||
    normalWindows.find((w) => w.state !== 'minimized') ||
    normalWindows[0];

  let created = null;
  if (targetWindow?.id != null) {
    created = await chrome.tabs.create({
      windowId: targetWindow.id,
      url: urlToOpen,
      active: false,
    });
  } else {
    const win = await chrome.windows.create({
      url: urlToOpen,
      state: 'minimized',
    });
    created = win?.tabs?.[0] || null;
  }

  if (!created?.id) {
    throw new Error('Failed to create background Google AI Studio tab.');
  }
  await setDedicatedTabId(created.id);
  await waitForTabReady(created.id, 20000);
  return created;
}

async function handleHubRequest(action, payload) {
  await loadState();

  if (action === 'status') {
    const tab = await getOrCreateAiStudioTab({ createIfMissing: false });
    if (!tab) {
      return { aiStudioTabOpen: false, paused };
    }
    const res = await sendTabMessageWithRetry(tab.id, {
      type: 'STATUS',
      probeDom: Boolean(payload.probeDom),
    });
    if (res?.currentModel) currentModelLabel = res.currentModel;
    return { ...res, aiStudioTabOpen: true, paused };
  }

  if (action === 'generate_image') {
    if (paused) {
      throw new Error('AI Studio automation is currently paused via the in-page control island.');
    }

    busy = true;
    await broadcastIslandState();
    try {
      const targetUrl = buildNewChatUrl(payload.model || DEFAULT_MODEL);
      const tab = await getOrCreateAiStudioTab({ createIfMissing: true, targetUrl });

      if (payload.newChat) {
        await chrome.tabs.update(tab.id, { url: targetUrl });
        await waitForTabReady(tab.id, 20000);
        // Give Angular SPA a brief moment to hydrate Run settings.
        await new Promise((r) => setTimeout(r, 1200));
      }

      const jobId = `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const startRes = await sendTabMessageWithRetry(tab.id, {
        type: 'GEN_START',
        jobId,
        payload,
      });
      if (!startRes?.accepted) {
        throw new Error(startRes?.error || 'Google AI Studio tab rejected GEN_START.');
      }

      const timeoutMs = Number(payload.timeoutMs || 180000);
      const deadline = Date.now() + timeoutMs + 20000;
      let lastDebug = null;

      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 800));
        const poll = await sendTabMessageWithRetry(tab.id, { type: 'GEN_POLL', jobId }, 3).catch((err) => ({
          status: 'error',
          error: err?.message || String(err),
        }));

        if (poll?.debug) lastDebug = poll.debug;
        if (poll?.status === 'done') {
          if (poll.result?.activeModel) currentModelLabel = poll.result.activeModel;
          return poll.result;
        }
        if (poll?.status === 'error') {
          throw new Error(poll.error || 'Google AI Studio image generation failed.');
        }
      }

      throw new Error(`Timed out waiting for Google AI Studio image generation (${JSON.stringify(lastDebug || {})}).`);
    } finally {
      busy = false;
      await broadcastIslandState();
    }
  }

  throw new Error(`Unknown extension action: ${action}`);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'SW_SLEEP') {
    const ms = Math.min(Math.max(Number(msg.ms) || 100, 10), 10000);
    setTimeout(() => sendResponse({ ok: true }), ms);
    return true;
  }

  (async () => {
    if (msg.type === 'GET_ISLAND_STATE') {
      await loadState();
      if (!connected) {
        await connectHub();
      }
      sendResponse(getIslandState());
      return;
    }

    if (msg.type === 'TOGGLE_PAUSE') {
      paused = !paused;
      await chrome.storage.local.set({ paused });
      sendWs({ type: 'state_update', paused });
      await broadcastIslandState();
      sendResponse(getIslandState());
      return;
    }
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === bridgeTabId) {
    setDedicatedTabId(null);
  }
});

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  connectHub();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === bridgeTabId) {
    setDedicatedTabId(null);
  }
});

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  connectHub();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    connectHub();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === bridgeTabId) {
    setDedicatedTabId(null);
  }
});

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
connectHub();
