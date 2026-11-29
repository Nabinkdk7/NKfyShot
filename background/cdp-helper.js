/**
 * CDP fallback for tabs that cannot be content-scripted: Chrome's PDF viewer,
 * file:// tabs without file access, and other document viewers.
 *
 * The helper object is installed with Runtime.evaluate, so it can also look
 * inside shadow roots to find the real scroll container.
 */

function installCdpHelper() {
  const state = {
    active: false,
    scroller: null,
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

  function findScroller() {
    const candidates = [document.scrollingElement, document.documentElement, document.body, ...collectElements()];
    let best = null;
    let bestScore = 0;
    for (const element of candidates) {
      if (!element || element.clientHeight <= 0) continue;
      let style;
      try {
        style = window.getComputedStyle(element);
      } catch {
        continue;
      }
      if (style.overflowY === 'hidden' || style.overflowY === 'clip') continue;
      const scrollable = Math.max(0, element.scrollHeight - element.clientHeight);
      if (scrollable <= 2) continue;
      const score = scrollable * Math.min(1, element.clientHeight / Math.max(1, window.innerHeight));
      if (score > bestScore) {
        bestScore = score;
        best = element;
      }
    }
    return best || document.scrollingElement || document.documentElement;
  }

  function jump(el, top, left) {
    if (typeof el.scrollTo === 'function') el.scrollTo({ top, left, behavior: 'instant' });
    else {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
  }

  function forceInstantScroll() {
    for (const element of [document.documentElement, document.body, state.scroller]) {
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
      const el = state.scroller || findScroller();
      const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
      const windowWidth = Math.max(1, window.innerWidth || 0);
      const windowHeight = Math.max(1, window.innerHeight || 0);
      return {
        viewportWidth: Math.max(1, el.clientWidth || rect?.width || windowWidth),
        viewportHeight: Math.max(1, el.clientHeight || rect?.height || windowHeight),
        windowWidth,
        windowHeight,
        viewportLeft: rect?.left || 0,
        viewportTop: rect?.top || 0,
        scrollWidth: Math.max(1, el.scrollWidth || 0),
        scrollHeight: Math.max(1, el.scrollHeight || 0),
        dpr: window.devicePixelRatio || 1,
        scrollX: el.scrollLeft || 0,
        scrollY: el.scrollTop || 0,
        isRootScroller:
          el === document.scrollingElement || el === document.documentElement || el === document.body
      };
    },

    async prepare(pauseMs) {
      if (state.active) helper.restore();
      state.scroller = findScroller();
      state.active = true;
      state.hidden = [];
      state.behavior = [];
      state.startX = state.scroller.scrollLeft || 0;
      state.startY = state.scroller.scrollTop || 0;
      forceInstantScroll();
      jump(state.scroller, 0, 0);
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
      return helper.measure();
    },

    async scrollTo(y, pauseMs) {
      const top = Number(y) || 0;
      jump(state.scroller, top, 0);
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
      return { x: state.scroller.scrollLeft || 0, y: state.scroller.scrollTop || 0 };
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
      if (!state.active) return { x: state.scroller?.scrollLeft || 0, y: state.scroller?.scrollTop || 0 };
      for (const item of state.hidden.reverse()) {
        if (item.previous) item.element.style.setProperty('visibility', item.previous, item.priority);
        else item.element.style.removeProperty('visibility');
        item.element.removeAttribute('data-nkfy-hidden');
      }
      state.hidden = [];
      jump(state.scroller, state.startY, state.startX);
      for (const item of state.behavior.reverse()) {
        if (item.priority) item.element.style.setProperty('scroll-behavior', item.value, item.priority);
        else if (item.value) item.element.style.setProperty('scroll-behavior', item.value);
        else item.element.style.removeProperty('scroll-behavior');
      }
      state.behavior = [];
      state.active = false;
      return { x: state.scroller.scrollLeft || 0, y: state.scroller.scrollTop || 0 };
    }
  };

  window.__nkfyCdpHelper = helper;
  return true;
}

export async function createCdpHelper(tabId) {
  if (!globalThis.chrome?.debugger?.attach) {
    throw new Error('This Chrome build does not allow document-viewer capture.');
  }

  let attached = false;
  const send = (method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);
  const evaluate = async (expression) => {
    const response = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (response?.exceptionDetails) {
      const detail =
        response.exceptionDetails.exception?.description ||
        response.exceptionDetails.text ||
        'Document helper evaluation failed.';
      throw new Error(detail);
    }
    return response?.result?.value;
  };

  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attached = true;
    await send('Page.enable');
    await send('Runtime.enable');
    await evaluate(`(${installCdpHelper.toString()})()`);
  } catch (error) {
    if (attached) await chrome.debugger.detach({ tabId }).catch(() => {});
    const detail = error?.message || String(error);
    throw new Error(
      `Chrome debugger could not attach to this tab (${detail}). Close DevTools or another debugger, then try again.`
    );
  }

  return {
    mode: 'cdp',
    measure: () => evaluate('window.__nkfyCdpHelper.measure()'),
    prepare: (pauseMs) => evaluate(`window.__nkfyCdpHelper.prepare(${Number(pauseMs) || 0})`),
    scrollTo: (y, pauseMs) =>
      evaluate(`window.__nkfyCdpHelper.scrollTo(${JSON.stringify(Number(y) || 0)},${Number(pauseMs) || 0})`),
    hideSticky: () => evaluate('window.__nkfyCdpHelper.hideSticky()'),
    restore: () => evaluate('window.__nkfyCdpHelper.restore()'),
    captureFullPage: async () => {
      // Chrome can render the entire document in one renderer-side screenshot.
      // This avoids scroll rounding and seam artifacts entirely when it works.
      const attempts = [
        { format: 'png', captureBeyondViewport: true, fromSurface: true },
        { format: 'png', captureBeyondViewport: true, fromSurface: false },
        { format: 'png', captureBeyondViewport: true }
      ];
      for (const options of attempts) {
        try {
          const response = await send('Page.captureScreenshot', options);
          if (typeof response?.data === 'string' && response.data.length > 1200) {
            return `data:image/png;base64,${response.data}`;
          }
        } catch {
          // Try the next surface mode.
        }
      }
      throw new Error('Chrome debugger could not capture the full document.');
    },
    capture: async () => {
      // Page.captureScreenshot reads the renderer surface directly, so it keeps
      // working when captureVisibleTab is blocked by viewer documents or a
      // docked DevTools window. Try both surface modes before giving up.
      const attempts = [
        { format: 'png', captureBeyondViewport: false, fromSurface: true },
        { format: 'png', captureBeyondViewport: false, fromSurface: false },
        { format: 'png', captureBeyondViewport: false }
      ];
      for (const options of attempts) {
        try {
          const response = await send('Page.captureScreenshot', options);
          if (typeof response?.data === 'string' && response.data.length > 1200) {
            return `data:image/png;base64,${response.data}`;
          }
        } catch {
          // Try the next surface mode.
        }
      }
      throw new Error('Chrome debugger could not capture this document frame.');
    },
    detach: async () => {
      if (!attached) return;
      attached = false;
      await chrome.debugger.detach({ tabId }).catch(() => {});
    }
  };
}
