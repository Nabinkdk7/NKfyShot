/**
 * Full-page (scrolling) capture engine.
 *
 * Scriptable tabs use a tiny helper injected into Chrome's isolated world.
 * PDFs, local files without file access, and other viewer documents fall back
 * to the same helper installed through CDP, which can also scan shadow roots.
 * The only page-side behavior is measurement, scrolling and temporary hiding
 * of sticky/fixed elements; all screenshot UI stays in the extension editor.
 *
 * Chrome's native `Page.captureScreenshot(captureBeyondViewport: true)` is the
 * primary path because it renders the entire document in one pass. When that
 * is unavailable, viewport frames are captured with `captureVisibleTab` or CDP
 * and stitched 1:1 on an OffscreenCanvas. Scroll offsets are converted with the
 * measured bitmap/CSS ratio (DPR), overlaps are row-matched at bitmap scale,
 * and only exact non-duplicated rows are copied, so the result keeps original
 * device-resolution pixels with no resampling, gaps, or shifted sections.
 */
import { FULLPAGE } from '../config.js';
import { captureTab } from './capture.js';
import { createCdpHelper } from './cdp-helper.js';

const PNG_PREFIX = 'data:image/png;base64,';

/**
 * Serialized into the tab. It must not close over anything in this module.
 */
function installFullPageHelper() {
  const state = {
    active: false,
    hidden: [],
    behavior: [],
    startX: 0,
    startY: 0
  };

  function collectElements() {
    const found = [];
    const visit = (root) => {
      if (!root?.querySelectorAll) return;
      for (const element of root.querySelectorAll('*')) {
        found.push(element);
        if (element.shadowRoot) visit(element.shadowRoot);
      }
    };
    visit(document);
    return found;
  }

  function forceInstantScroll() {
    for (const element of [document.documentElement, document.body]) {
      if (!element || state.behavior.some((item) => item.element === element)) continue;
      state.behavior.push({
        element,
        value: element.style.getPropertyValue('scroll-behavior'),
        priority: element.style.getPropertyPriority('scroll-behavior')
      });
      element.style.setProperty('scroll-behavior', 'auto', 'important');
    }
  }

  const helper = {
    measure() {
      const root = document.documentElement;
      const body = document.body;
      const windowWidth = Math.max(1, window.innerWidth || 0);
      const windowHeight = Math.max(1, window.innerHeight || 0);
      return {
        viewportWidth: windowWidth,
        viewportHeight: windowHeight,
        windowWidth,
        windowHeight,
        viewportLeft: 0,
        viewportTop: 0,
        scrollWidth: Math.max(1, root?.scrollWidth || 0, body?.scrollWidth || 0),
        scrollHeight: Math.max(
          1,
          root?.scrollHeight || 0,
          body?.scrollHeight || 0,
          (window.scrollY || 0) + windowHeight
        ),
        dpr: window.devicePixelRatio || 1,
        scrollX: window.scrollX || 0,
        scrollY: window.scrollY || 0,
        isRootScroller: true
      };
    },

    async scrollTo(y, pauseMs) {
      const top = Math.max(0, Number(y) || 0);
      window.scrollTo({ top, left: 0, behavior: 'instant' });
      // A timer works even when animation frames are throttled (minimized
      // window, background tab, docked DevTools) and still lets Chrome paint
      // the new scroll position before the frame is captured.
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
      return { x: window.scrollX || 0, y: window.scrollY || 0 };
    },

    async prepare(pauseMs) {
      if (state.active) helper.restore();
      state.active = true;
      state.hidden = [];
      state.behavior = [];
      state.startX = window.scrollX || 0;
      state.startY = window.scrollY || 0;
      forceInstantScroll();
      await helper.scrollTo(0, pauseMs);
      return helper.measure();
    },

    hideSticky() {
      let hidden = 0;
      for (const element of collectElements()) {
        if (element.getAttribute('data-nkfy-hidden') === '1') continue;
        let position = '';
        try {
          position = window.getComputedStyle(element).position;
        } catch {
          continue;
        }
        if (position !== 'fixed' && position !== 'sticky') continue;
        const previous = element.style.getPropertyValue('visibility');
        const priority = element.style.getPropertyPriority('visibility');
        element.style.setProperty('visibility', 'hidden', 'important');
        element.setAttribute('data-nkfy-hidden', '1');
        state.hidden.push({ element, previous, priority });
        hidden += 1;
      }
      return hidden;
    },

    restore() {
      if (!state.active) return { x: window.scrollX || 0, y: window.scrollY || 0 };
      for (const item of state.hidden.reverse()) {
        if (item.previous) item.element.style.setProperty('visibility', item.previous, item.priority);
        else item.element.style.removeProperty('visibility');
        item.element.removeAttribute('data-nkfy-hidden');
      }
      state.hidden = [];
      // Jump back before restoring `scroll-behavior`, so this restore is never
      // animated and the visitor returns to exactly where they were.
      window.scrollTo({ top: state.startY, left: state.startX, behavior: 'instant' });
      for (const item of state.behavior.reverse()) {
        if (item.priority) item.element.style.setProperty('scroll-behavior', item.value, item.priority);
        else if (item.value) item.element.style.setProperty('scroll-behavior', item.value);
        else item.element.style.removeProperty('scroll-behavior');
      }
      state.behavior = [];
      state.active = false;
      return { x: window.scrollX || 0, y: window.scrollY || 0 };
    }
  };

  window.__nkfyFullPageHelper = helper;
  return true;
}

async function invokeInjected(tabId, method, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'ISOLATED',
    func: (name, params) => {
      const helper = globalThis.__nkfyFullPageHelper;
      if (!helper || typeof helper[name] !== 'function') {
        throw new Error('The full-page helper is unavailable on this tab.');
      }
      return helper[name](...params);
    },
    args: [method, args]
  });
  return results?.[0]?.result;
}

async function createInjectedHelper(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'ISOLATED',
    func: installFullPageHelper
  });
  return {
    mode: 'injected',
    measure: () => invokeInjected(tabId, 'measure'),
    prepare: (pauseMs) => invokeInjected(tabId, 'prepare', [pauseMs]),
    scrollTo: (y, pauseMs) => invokeInjected(tabId, 'scrollTo', [y, pauseMs]),
    hideSticky: () => invokeInjected(tabId, 'hideSticky'),
    restore: () => invokeInjected(tabId, 'restore'),
    detach: async () => {}
  };
}

function isUnsupportedPage(url) {
  return /^(chrome|chrome-search|edge|about|data|javascript):/i.test(url || '');
}

async function acquireHelper(tab) {
  const url = tab?.url || '';
  if (isUnsupportedPage(url)) {
    throw new Error('Full-page capture is unavailable on browser internal pages.');
  }

  // Extension documents (including Chrome's PDF viewer) cannot be scripted
  // reliably, so go straight to the CDP helper for them.
  if (/^chrome-extension:/i.test(url)) {
    try {
      return await createCdpHelper(tab.id);
    } catch (error) {
      throw new Error(`Full-page capture could not attach to this document: ${error?.message || error}`);
    }
  }

  try {
    return await createInjectedHelper(tab.id);
  } catch {
    try {
      return await createCdpHelper(tab.id);
    } catch (error) {
      throw new Error(
        `Full-page capture is unavailable on this tab. Close DevTools or enable file access, then try again. ${
          error?.message || error
        }`
      );
    }
  }
}

function dataUrlToBytes(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_PREFIX)) {
    throw new Error('A viewport frame was not a valid PNG.');
  }
  const binary = atob(dataUrl.slice(PNG_PREFIX.length));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function decodeFrame(dataUrl) {
  return createImageBitmap(new Blob([dataUrlToBytes(dataUrl)], { type: 'image/png' }));
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return `${PNG_PREFIX}${bytesToBase64(bytes)}`;
}

function measureFrame(bitmap, metrics) {
  const windowWidth = Math.max(1, Number(metrics.windowWidth) || Number(metrics.viewportWidth) || bitmap.width);
  const windowHeight = Math.max(1, Number(metrics.windowHeight) || Number(metrics.viewportHeight) || bitmap.height);
  const scaleX = bitmap.width / windowWidth;
  const scaleY = bitmap.height / windowHeight;
  if (!(scaleX > 0) || !(scaleY > 0)) throw new Error('A captured frame had invalid dimensions.');

  const outputWidth = Math.max(
    1,
    Math.min(bitmap.width, Math.round((Number(metrics.viewportWidth) || windowWidth) * scaleX))
  );
  const outputHeight = Math.max(1, Math.round((Number(metrics.scrollHeight) || 1) * scaleY));
  if (outputWidth * outputHeight > FULLPAGE.maxOutputPixels) {
    throw new Error(
      `This page is too tall for one full-page image (${outputWidth}×${outputHeight} px). Try a smaller window or capture an area.`
    );
  }
  return {
    bitmapWidth: bitmap.width,
    bitmapHeight: bitmap.height,
    windowWidth,
    windowHeight,
    scaleX,
    scaleY,
    outputWidth,
    outputHeight
  };
}

async function inspectFirstFrame(dataUrl, metrics) {
  const bitmap = await decodeFrame(dataUrl);
  try {
    return measureFrame(bitmap, metrics);
  } finally {
    bitmap.close();
  }
}

const REPEAT_PROBE_ROWS = 12;

function readProbeStrip(bitmap, top, rows = REPEAT_PROBE_ROWS) {
  const canvas = new OffscreenCanvas(bitmap.width, rows);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, top, bitmap.width, rows, 0, 0, bitmap.width, rows);
  return ctx.getImageData(0, 0, bitmap.width, rows).data;
}

function stripsMatch(top, candidate, width, rows) {
  const step = Math.max(1, Math.floor(width / 128));
  let same = 0;
  let total = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let x = 0; x < width; x += step) {
      const index = (row * width + x) * 4;
      if (
        top[index] === candidate[index] &&
        top[index + 1] === candidate[index + 1] &&
        top[index + 2] === candidate[index + 2]
      ) {
        same += 1;
      }
      total += 1;
    }
  }
  return total > 0 && same / total >= 0.95;
}

/**
 * Chrome's single-pass capture silently repeats the top of the document past a
 * GPU/texture limit (around 16,384 device pixels). The PNG still has the right
 * dimensions, so a size check cannot catch it. Reject any frame whose bottom
 * rows are an exact copy of the top rows and let scroll stitching handle it.
 */
function hasRepeatedTop(bitmap) {
  const rows = Math.min(REPEAT_PROBE_ROWS, bitmap.height - 1);
  if (rows < 4 || bitmap.width < 8) return false;
  const top = readProbeStrip(bitmap, 0, rows);

  // Fast path for the known Chrome limit.
  if (bitmap.height > 16384 + rows) {
    const atLimit = readProbeStrip(bitmap, 16384, rows);
    if (stripsMatch(top, atLimit, bitmap.width, rows)) return true;
  }

  // Some Chrome/GPU combinations use a different limit. Scan the lower part of
  // the image for an exact copy of the first rows.
  const start = Math.max(1024, Math.floor(bitmap.height * 0.1));
  const end = bitmap.height - rows;
  if (end <= start) return false;
  const maxProbes = 192;
  const stride = Math.max(128, Math.floor((end - start) / maxProbes));
  for (let y = start; y <= end; y += stride) {
    if (stripsMatch(top, readProbeStrip(bitmap, y, rows), bitmap.width, rows)) return true;
  }
  return false;
}

async function warmupLazyContent(helper, metrics, pauseMs) {
  const maxScroll = Math.max(0, Number(metrics.scrollHeight) - Number(metrics.viewportHeight));
  if (!maxScroll) return;
  const step = Math.max(1, Math.floor(Number(metrics.viewportHeight) * 0.75));
  for (let y = step; y < maxScroll; y += step) {
    await helper.scrollTo(y, 20);
  }
  await helper.scrollTo(maxScroll, pauseMs);
  await helper.scrollTo(0, pauseMs);
}

/**
 * Prefer Chrome's renderer-side full-page screenshot. It captures the document
 * in one pass, so there is no scroll rounding, seam, or duplicated sticky row.
 * Returns null whenever that path is unsafe (debugger busy, short viewport
 * frame, tall page near Chrome's repeat limit, or a repeated-content result);
 * the scrolling stitcher remains the fallback.
 */
async function tryNativeCapture(tab, onProgress) {
  let helper = null;
  try {
    helper = await createCdpHelper(tab.id);
    const metrics = await helper.prepare(FULLPAGE.pauseMs);
    if (!metrics || !(Number(metrics.scrollHeight) > 0) || metrics.isRootScroller === false) {
      return null;
    }

    const dpr = Number(metrics.dpr) > 0 ? Number(metrics.dpr) : 1;
    const expectedWidth = Math.round((Number(metrics.viewportWidth) || Number(metrics.windowWidth) || 1) * dpr);
    const expectedHeight = Math.round(Number(metrics.scrollHeight) * dpr);
    if (
      expectedHeight > FULLPAGE.nativeMaxDeviceHeight ||
      expectedWidth * expectedHeight > FULLPAGE.maxOutputPixels
    ) {
      return null;
    }

    // Load lazy images below the fold, then return to the exact top so sticky
    // elements are painted only in their original position.
    await warmupLazyContent(helper, metrics, FULLPAGE.pauseMs);

    onProgress({
      stage: 'capturing',
      current: 1,
      total: 1,
      message: 'Capturing full page…'
    });
    const dataUrl = await helper.captureFullPage();
    const bitmap = await decodeFrame(dataUrl);
    try {
      const tolerance = Math.max(2, Math.round(dpr * 2));
      // captureBeyondViewport is not honored by every Chrome build. Only accept
      // an image that actually reaches the measured document bottom.
      if (bitmap.width < expectedWidth - tolerance || bitmap.height < expectedHeight - tolerance) {
        return null;
      }
      if (
        bitmap.height > FULLPAGE.nativeMaxDeviceHeight ||
        bitmap.width * bitmap.height > FULLPAGE.maxOutputPixels ||
        hasRepeatedTop(bitmap)
      ) {
        return null;
      }
    } finally {
      bitmap.close();
    }

    onProgress({
      stage: 'stitching',
      current: 1,
      total: 1,
      message: 'Finalizing full page…'
    });
    return dataUrl;
  } catch {
    return null;
  } finally {
    if (helper) {
      try {
        await helper.restore();
      } catch {
        // The page is about to be recaptured through the scrolling fallback.
      }
      try {
        await helper.detach();
      } catch {
        // Nothing else depends on the debugger attachment.
      }
    }
  }
}

function refineShift(prev, next, expectedShift, srcTop, srcBottom, sourceX, copyWidth) {
  const overlap = srcBottom - srcTop - expectedShift;
  if (overlap < 24 || copyWidth < 32) return expectedShift;

  const radius = 3;
  const bandHeight = 8;
  const prevTop = srcTop + expectedShift + Math.floor((overlap - bandHeight) / 2);
  const nextBase = prevTop - expectedShift;
  if (prevTop < 0 || nextBase - radius < 0) return expectedShift;
  if (prevTop + bandHeight + radius > prev.height || nextBase + bandHeight + radius > next.height) {
    return expectedShift;
  }

  const readStrip = (bitmap, top) => {
    const strip = new OffscreenCanvas(copyWidth, bandHeight + radius * 2);
    const ctx = strip.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(
      bitmap,
      sourceX,
      top,
      copyWidth,
      bandHeight + radius * 2,
      0,
      0,
      copyWidth,
      bandHeight + radius * 2
    );
    return ctx.getImageData(0, 0, copyWidth, bandHeight + radius * 2).data;
  };

  const prevData = readStrip(prev, prevTop);
  const nextData = readStrip(next, nextBase - radius);
  const step = Math.max(1, Math.floor(copyWidth / 192));
  let bestDelta = 0;
  let bestScore = Infinity;
  let expectedScore = Infinity;

  for (let delta = -radius; delta <= radius; delta += 1) {
    let total = 0;
    let count = 0;
    for (let row = 0; row < bandHeight; row += 1) {
      for (let x = 0; x < copyWidth; x += step) {
        const prevIndex = (row * copyWidth + x) * 4;
        const nextIndex = ((row + radius + delta) * copyWidth + x) * 4;
        total += Math.abs(prevData[prevIndex] - nextData[nextIndex]);
        total += Math.abs(prevData[prevIndex + 1] - nextData[nextIndex + 1]);
        total += Math.abs(prevData[prevIndex + 2] - nextData[nextIndex + 2]);
        count += 3;
      }
    }
    const score = count ? total / count : Infinity;
    if (delta === 0) expectedScore = score;
    if (score < bestScore) {
      bestScore = score;
      bestDelta = delta;
    }
  }

  // Only correct the scroll math when a neighboring row is clearly a better
  // match; flat or animated areas keep the exact scrollY × DPR offset.
  // `bestDelta` is a shift of the *next frame's rows*. A better match at
  // +1 row means the real scroll stride was one row shorter.
  if (bestDelta !== 0 && bestScore + 3 < expectedScore) return expectedShift - bestDelta;
  return expectedShift;
}

async function captureFrame(tab, helper) {
  if (helper.mode === 'cdp' && typeof helper.capture === 'function') {
    try {
      return await helper.capture();
    } catch {
      // captureVisibleTab remains a useful fallback on some Chrome builds.
    }
    try {
      return await captureTab(tab);
    } catch (error) {
      throw new Error(`Every full-page capture path failed. ${error?.message || error}`);
    }
  }
  return captureTab(tab);
}

async function stitchFrames(frames, metrics, onProgress, firstInfo = null, cleanFirstDataUrl = null) {
  if (!frames.length) throw new Error('No full-page frames were captured.');

  const first = await decodeFrame(frames[0].dataUrl);
  try {
    const info = firstInfo || measureFrame(first, metrics);
    const canvas = new OffscreenCanvas(info.outputWidth, info.outputHeight);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, info.outputWidth, info.outputHeight);
    ctx.imageSmoothingEnabled = false;

    const sourceX = Math.max(
      0,
      Math.min(info.bitmapWidth - 1, Math.round((Number(metrics.viewportLeft) || 0) * info.scaleX))
    );
    const copyWidth = Math.max(0, Math.min(info.outputWidth, info.bitmapWidth - sourceX));
    if (!copyWidth) throw new Error('The captured viewport did not overlap the page content.');

    // Source rows belonging to the document viewport. Nested viewer scrollers
    // can start below the browser viewport, so keep this offset explicit.
    const srcTop = Math.max(0, Math.round((Number(metrics.viewportTop) || 0) * info.scaleY));
    const viewportHeightBitmap = Math.max(
      1,
      Math.round((Number(metrics.viewportHeight) || info.windowHeight) * info.scaleY)
    );

    let coveredUntil = 0;
    let prevScrollY = Number(frames[0].scrollY) || 0;
    // Source row 0 of the first frame maps to this document row. `srcTop` rows
    // above the scroller are not part of the document.
    let destTop = Math.round(prevScrollY * info.scaleY) - srcTop;

    for (let index = 0; index < frames.length; index += 1) {
      const bitmap = index === 0 ? first : await decodeFrame(frames[index].dataUrl);
      try {
        if (bitmap.width !== info.bitmapWidth || bitmap.height !== info.bitmapHeight) {
          throw new Error('The captured viewport changed size during full-page capture. Try again.');
        }

        if (index > 0) {
          const scrollY = Number(frames[index].scrollY) || 0;
          // Use the scroll position Chrome actually reached, not the requested
          // one, and convert it with the measured bitmap/CSS ratio (DPR).
          let shift = Math.round((scrollY - prevScrollY) * info.scaleY);

          // Once sticky elements are hidden, consecutive frames share clean
          // overlapping rows. A tiny row match corrects sub-pixel scroll
          // rounding without ever resampling or scaling the image.
          let refineWith = null;
          if (index === 1 && cleanFirstDataUrl) {
            // The published first frame still contains sticky elements. Use a
            // second, sticky-free frame at the same scroll position for the
            // row match so a sticky footer cannot corrupt the alignment.
            refineWith = cleanFirstDataUrl;
          } else if (frames[index].stickyHidden && frames[index - 1].stickyHidden) {
            refineWith = frames[index - 1].dataUrl;
          }
          if (refineWith) {
            const previous = await decodeFrame(refineWith);
            try {
              const frameSrcBottom = Math.min(bitmap.height, srcTop + viewportHeightBitmap);
              shift = refineShift(previous, bitmap, shift, srcTop, frameSrcBottom, sourceX, copyWidth);
            } finally {
              previous.close();
            }
          }

          destTop += shift;
          prevScrollY = scrollY;
        }

        const frameSrcTop = srcTop;
        const frameSrcBottom = Math.min(bitmap.height, srcTop + viewportHeightBitmap);
        let frameDestTop = destTop;

        // The final slice is cropped to `outputHeight` below. Never shift it
        // to force coverage: that would move the entire bottom section and
        // break alignment. A sub-pixel measurement gap is trimmed afterwards.
        const srcStart = Math.max(frameSrcTop, coveredUntil - frameDestTop);
        const srcEnd = Math.min(frameSrcBottom, info.outputHeight - frameDestTop);

        if (srcEnd > srcStart) {
          const rows = srcEnd - srcStart;
          // Integer source/destination rectangles and no scaling: every copied
          // pixel is exactly what Chrome rendered.
          ctx.drawImage(
            bitmap,
            sourceX,
            srcStart,
            copyWidth,
            rows,
            0,
            frameDestTop + srcStart,
            copyWidth,
            rows
          );
          coveredUntil = Math.max(coveredUntil, frameDestTop + srcEnd);
        }
      } finally {
        if (index !== 0) bitmap.close();
      }

      onProgress({
        stage: 'stitching',
        current: index + 1,
        total: frames.length,
        message: `Stitching full page — ${index + 1}/${frames.length} frames…`
      });
    }

    const gap = info.outputHeight - coveredUntil;
    // Fractional device-pixel scroll heights can leave a few sub-row pixels
    // uncovered at the very bottom. Allow a small DPR-scaled remainder to be
    // trimmed; anything larger means a frame was actually missed.
    const gapTolerance = Math.max(2, Math.ceil(info.scaleY) * 3);
    if (gap > gapTolerance) {
      throw new Error('The full-page capture could not reach the page footer. Try again.');
    }
    if (gap > 0) {
      // The browser clamps fractional CSS scroll offsets to whole bitmap rows.
      // Trim that sub-row measurement remainder instead of shifting the final
      // section or leaving a white strip at the bottom.
      const trimmed = new OffscreenCanvas(info.outputWidth, coveredUntil);
      const trimmedCtx = trimmed.getContext('2d', { alpha: false });
      trimmedCtx.imageSmoothingEnabled = false;
      trimmedCtx.drawImage(
        canvas,
        0,
        0,
        info.outputWidth,
        coveredUntil,
        0,
        0,
        info.outputWidth,
        coveredUntil
      );
      return await blobToDataUrl(await trimmed.convertToBlob({ type: 'image/png' }));
    }
    return await blobToDataUrl(await canvas.convertToBlob({ type: 'image/png' }));
  } finally {
    first.close();
  }
}

/**
 * Capture the whole scrollable page of `tab` and return a PNG data URL.
 * `onProgress` receives { stage, current, total, message } updates.
 */
export async function captureFullPage(tab, onProgress = () => {}) {
  if (!tab?.id) throw new Error('No active tab is available for full-page capture.');

  await chrome.tabs.update(tab.id, { active: true });

  // Chrome can often render the whole document in one screenshot. This is the
  // cleanest path: no scrolling, no sticky repeats, no seam math.
  const native = await tryNativeCapture(tab, onProgress);
  if (native) return native;

  let helper = null;
  try {
    helper = await acquireHelper(tab);
    let metrics = await helper.prepare(FULLPAGE.pauseMs);
    if (!metrics || !(Number(metrics.scrollHeight) > 0)) {
      throw new Error('This tab did not expose a scrollable document.');
    }

    let maxScroll = 0;
    let step = 1;
    let totalFrames = 0;
    let frames = [];
    let y = 0;
    let reachedEnd = false;
    let firstInfo = null;
    let stickyHidden = false;
    let cleanFirstDataUrl = null;

    const resetCaptureState = (nextMetrics) => {
      metrics = nextMetrics;
      maxScroll = Math.max(0, Number(metrics.scrollHeight) - Number(metrics.viewportHeight));
      step = Math.max(1, Math.floor(Number(metrics.viewportHeight) - FULLPAGE.overlapPx));
      totalFrames = Math.ceil(maxScroll / step) + 1;
      if (totalFrames > FULLPAGE.maxFrames) {
        throw new Error(
          `This page is too long for seamless stitching (${totalFrames} frames). Try a smaller window or capture an area.`
        );
      }
      frames = [];
      y = 0;
      reachedEnd = false;
      firstInfo = null;
      stickyHidden = false;
      cleanFirstDataUrl = null;
    };

    resetCaptureState(metrics);

    while (true) {
      const position =
        frames.length === 0
          ? { x: metrics.scrollX, y: metrics.scrollY }
          : await helper.scrollTo(y, FULLPAGE.pauseMs);

      let dataUrl;
      try {
        dataUrl = await captureFrame(tab, helper);
      } catch (error) {
        // A regular page can still have every captureVisibleTab variant blocked
        // (for example by a docked DevTools window). Restart once through CDP,
        // which reads the renderer surface directly.
        if (helper.mode !== 'cdp') {
          try {
            await helper.restore();
          } catch {
            // The finally block below also attempts restoration.
          }
          try {
            await helper.detach();
          } catch {
            // Injected helpers have nothing to detach.
          }
          try {
            helper = await createCdpHelper(tab.id);
            const nextMetrics = await helper.prepare(FULLPAGE.pauseMs);
            if (!nextMetrics || !(Number(nextMetrics.scrollHeight) > 0)) {
              throw new Error('This tab did not expose a scrollable document.');
            }
            resetCaptureState(nextMetrics);
            continue;
          } catch (cdpError) {
            throw new Error(
              `Chrome could not capture this tab. The debugger fallback also failed: ${
                cdpError?.message || cdpError
              }`
            );
          }
        }
        throw error;
      }

      frames.push({ scrollY: Number(position?.y) || 0, dataUrl, stickyHidden });
      onProgress({
        stage: 'capturing',
        current: frames.length,
        total: totalFrames,
        message: `Capturing full page — frame ${frames.length}/${totalFrames}…`
      });

      if (frames.length === 1) {
        firstInfo = await inspectFirstFrame(dataUrl, metrics);

        // Convert the desired bitmap stride into CSS pixels so consecutive
        // frames always overlap by at least `overlapPx` original pixels.
        const viewportBitmapHeight = Math.max(
          1,
          Math.round(Number(metrics.viewportHeight) * firstInfo.scaleY)
        );
        const stridePx = Math.max(1, viewportBitmapHeight - FULLPAGE.overlapPx);
        step = Math.max(1, Math.floor(stridePx / firstInfo.scaleY));
        totalFrames = Math.ceil(maxScroll / step) + 1;
        if (totalFrames > FULLPAGE.maxFrames) {
          throw new Error(
            `This page is too long for seamless stitching (${totalFrames} frames). Try a smaller window or capture an area.`
          );
        }
      }

      if (y >= maxScroll || frames.length >= FULLPAGE.maxFrames) {
        reachedEnd = y >= maxScroll;
        break;
      }
      if (frames.length === 1 && maxScroll > 0) {
        await helper.hideSticky();
        stickyHidden = true;
        // Capture a sticky-free copy of frame 1 for overlap matching only.
        // It is never drawn into the output, which keeps the original top.
        try {
          cleanFirstDataUrl = await captureFrame(tab, helper);
        } catch {
          cleanFirstDataUrl = null;
        }
      }

      const next = Math.min(maxScroll, y + step);
      if (next <= y) break;
      y = next;
    }

    if (!reachedEnd) {
      throw new Error('The full-page capture could not reach the page footer. Try again.');
    }

    try {
      await helper.restore();
    } catch (error) {
      console.warn('[NKfyShot] Could not restore the page after capture:', error);
    }

    onProgress({
      stage: 'stitching',
      current: 0,
      total: frames.length,
      message: `Stitching full page — 0/${frames.length} frames…`
    });
    return await stitchFrames(frames, metrics, onProgress, firstInfo, cleanFirstDataUrl);
  } finally {
    if (helper) {
      try {
        await helper.restore();
      } catch (error) {
        console.warn('[NKfyShot] Could not restore the page after capture:', error);
      }
      try {
        await helper.detach();
      } catch (error) {
        console.warn('[NKfyShot] Could not detach the document helper:', error);
      }
    }
  }
}
