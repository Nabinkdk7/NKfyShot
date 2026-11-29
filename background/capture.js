import { CAPTURE } from '../config.js';

/**
 * Capture the active tab's visible surface at native device resolution.
 *
 * No content script is involved. `fromSurface:false` is tried first: it reads
 * the tab from the renderer instead of the composited window surface, which
 * is the reliable path when DevTools is docked. Subsequent retries cover
 * Chrome variants that behave differently, including chrome:// pages and
 * DevTools sitting in a separate window.
 */
function validPng(dataUrl) {
  return typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,') && dataUrl.length > 1200;
}

export async function captureTab(tab) {
  const attempts = [
    { windowId: tab?.windowId, options: { format: CAPTURE.format, fromSurface: false } },
    { windowId: tab?.windowId, options: { format: CAPTURE.format } },
    { windowId: undefined, options: { format: CAPTURE.format, fromSurface: false } },
    { windowId: undefined, options: { format: CAPTURE.format } }
  ];

  for (const { windowId, options } of attempts) {
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, options);
      if (validPng(dataUrl)) return dataUrl;
    } catch {
      // Try the next capture mode.
    }
  }
  throw new Error(
    'Chrome could not capture this tab. Try a regular web page or undock DevTools, then press Alt+S again.'
  );
}
