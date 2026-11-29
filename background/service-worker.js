import { BRAND, CAPTURE } from '../config.js';
import { captureTab } from './capture.js';
import { captureFullPage } from './fullpage.js';
import { renderAnnotated } from './renderer.js';
import { timestampedFilename, uploadImage } from './upload.js';

let capturing = false;

const captureKey = (id) => `${CAPTURE.storagePrefix}${id}`;

async function getCaptureIndex() {
  const stored = await chrome.storage.local.get(CAPTURE.captureIndexKey);
  return Array.isArray(stored[CAPTURE.captureIndexKey]) ? stored[CAPTURE.captureIndexKey] : [];
}

async function setCaptureIndex(index, previous = []) {
  const next = index.slice(-40);
  const nextIds = new Set(next.map((entry) => entry.id));
  const dropped = previous.filter((entry) => !nextIds.has(entry.id)).map((entry) => captureKey(entry.id));
  if (dropped.length) await chrome.storage.local.remove(dropped);
  await chrome.storage.local.set({ [CAPTURE.captureIndexKey]: next });
}

function newCaptureId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function removeCapture(id) {
  if (!id) return;
  const key = captureKey(String(id));
  await chrome.storage.local.remove(key);
  const index = await getCaptureIndex();
  await setCaptureIndex(index.filter((entry) => entry.id !== String(id)), index);
}

async function cleanupCaptures() {
  const cutoff = Date.now() - CAPTURE.maxAgeMs;
  const index = await getCaptureIndex();
  const stale = index.filter((entry) => !(entry?.createdAt > cutoff));
  if (!stale.length) return;
  await chrome.storage.local.remove(stale.map((entry) => captureKey(entry.id)));
  await setCaptureIndex(index.filter((entry) => entry.createdAt > cutoff), index);
}

chrome.runtime.onInstalled.addListener(() => cleanupCaptures());
chrome.runtime.onStartup.addListener(() => cleanupCaptures());

async function resolveTab(tab, tabId) {
  if (tabId) {
    const numeric = Number(tabId);
    if (Number.isFinite(numeric)) {
      try {
        const found = await chrome.tabs.get(numeric);
        if (found?.id) return found;
      } catch {
        // Fall through to the active tab; the source tab may have been closed.
      }
    }
  }
  if (tab?.id) return tab;
  const [current] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return current;
}

async function claimCapture() {
  if (capturing) throw new Error('A capture is already in progress.');
  capturing = true;
}

async function storeCapture(id, screenshot, tab, mode) {
  // High-DPI PNG data URLs can be large; unlimitedStorage keeps this safe.
  const createdAt = Date.now();
  await chrome.storage.local.set({
    [captureKey(id)]: {
      id,
      screenshot,
      createdAt,
      mode,
      sourceTabId: tab?.id ?? null,
      sourceWindowId: tab?.windowId ?? null,
      sourceUrl: tab?.url ?? null
    }
  });
  const index = await getCaptureIndex();
  const fresh = [...index.filter((entry) => entry.createdAt > createdAt - CAPTURE.maxAgeMs), { id, createdAt }];
  await setCaptureIndex(fresh, index);
}

async function openEditor(id) {
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`screenshot.html?id=${encodeURIComponent(id)}`),
    active: true
  });
}

/** Icon click and Alt+S: capture the visible area, then open the editor. */
async function captureArea(tab) {
  await claimCapture();
  try {
    await cleanupCaptures();
    const active = await resolveTab(tab);
    if (!active?.id) throw new Error('No active tab to capture.');

    const id = newCaptureId();
    const screenshot = await captureTab(active);
    await storeCapture(id, screenshot, active, 'area');
    await openEditor(id);
    return { id, tabId: active.id };
  } finally {
    capturing = false;
  }
}

function reportProgress(payload) {
  const message = payload?.message || 'Capturing full page…';
  try {
    const sent = chrome.runtime.sendMessage({ type: 'NKFY_FULLPAGE_PROGRESS', ...payload, message });
    if (sent?.catch) sent.catch(() => {});
  } catch {
    // No popup/editor is listening; the notification below still reports it.
  }
  try {
    chrome.notifications
      .create('nkfyshot-progress', {
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'NKfyShot — Full-page capture',
        message: String(message).slice(0, 240)
      })
      .catch(() => {});
  } catch {
    // Notifications can be disabled; progress is best-effort.
  }
}

async function clearProgress() {
  try {
    await chrome.notifications.clear('nkfyshot-progress');
  } catch {
    // Ignore notifications that are unavailable.
  }
  try {
    const sent = chrome.runtime.sendMessage({ type: 'NKFY_FULLPAGE_PROGRESS', done: true });
    if (sent?.catch) sent.catch(() => {});
  } catch {
    // No listener is fine.
  }
}

/** Full-page mode: scroll, stitch, then open the same editor. */
async function captureFull(tabId) {
  await claimCapture();
  try {
    await cleanupCaptures();
    const target = await resolveTab(null, tabId);
    if (!target?.id) throw new Error('No active tab to capture.');

    reportProgress({ stage: 'starting', current: 0, total: 0, message: 'Preparing full-page capture…' });
    const screenshot = await captureFullPage(target, reportProgress);

    const id = newCaptureId();
    await storeCapture(id, screenshot, target, 'fullpage');
    await openEditor(id);
    await clearProgress();
    return { id, tabId: target.id };
  } catch (error) {
    await clearProgress();
    throw error;
  } finally {
    capturing = false;
  }
}

function fireAndForget(promise) {
  promise.catch((error) => {
    const detail = error?.message || 'NKfyShot capture failed.';
    console.warn('[NKfyShot] Capture failed:', error);
    notifyError(detail);
  });
}

// With a popup installed Chrome opens it instead of firing onClicked, but this
// keeps the direct-capture fallback on builds that omit the popup.
chrome.action.onClicked.addListener((tab) => fireAndForget(captureArea(tab)));

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'capture_area') fireAndForget(captureArea(tab));
  else if (command === 'capture_full_page') fireAndForget(captureFull(tab?.id));
});

async function saveBase64(base64) {
  const filename = timestampedFilename(BRAND.filePrefix);
  await chrome.downloads.download({
    url: `data:image/png;base64,${base64}`,
    filename,
    conflictAction: 'uniquify',
    saveAs: false
  });
  return filename;
}

async function getCaptureScreenshot(captureId) {
  if (!captureId) throw new Error('Capture expired — take a new one to try again.');
  const stored = await chrome.storage.local.get(captureKey(String(captureId)));
  const screenshot = stored[captureKey(String(captureId))]?.screenshot;
  if (!screenshot) throw new Error('Capture expired — take a new one to try again.');
  return screenshot;
}

async function handleProcess(payload) {
  const { action, captureId, crop, rect, strokes = [], strokeScale } = payload || {};
  if (!crop && !rect) throw new Error('No area selected.');

  const screenshot = await getCaptureScreenshot(captureId);
  const base64 = await renderAnnotated({ screenshot, crop, rect, strokes, strokeScale });

  if (action === 'copy') return { ok: true, base64 };
  if (action === 'save') return { ok: true, filename: await saveBase64(base64) };
  if (action === 'upload') {
    try {
      const url = await uploadImage(base64, { name: timestampedFilename(BRAND.filePrefix) });
      return { ok: true, url };
    } catch (error) {
      const detail = error?.message || String(error);
      console.error('[NKfyShot] Upload action failed:', error);
      notifyError(`Upload failed: ${detail}`);
      throw error;
    }
  }
  throw new Error('Unknown NKfyShot action.');
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'NKFY_CAPTURE_AREA') {
    captureArea(message.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || 'Area capture failed.' }));
    return true;
  }

  if (message?.type === 'NKFY_CAPTURE_FULL') {
    captureFull(message.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || 'Full-page capture failed.' }));
    return true;
  }

  if (message?.type === 'NKFY_PROCESS') {
    handleProcess(message.payload)
      .then(sendResponse)
      .catch((error) => {
        const detail = error?.message || 'Processing failed.';
        console.error('[NKfyShot] NKFY_PROCESS failed:', error);
        sendResponse({ ok: false, error: detail });
      });
    return true;
  }

  if (message?.type === 'NKFY_SAVE_DATA') {
    saveBase64(message.base64)
      .then((filename) => sendResponse({ ok: true, filename }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || 'Save failed.' }));
    return true;
  }

  if (message?.type === 'NKFY_CLEANUP_CAPTURE') {
    removeCapture(message.id)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});

function notifyError(message) {
  chrome.notifications
    .create('nkfyshot-error', {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'NKfyShot',
      message: String(message).slice(0, 240)
    })
    .catch((error) => {
      // Notifications can be disabled by the user; keep the reason in console.
      console.warn('[NKfyShot] Could not show notification:', error);
    });
}
