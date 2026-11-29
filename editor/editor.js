import { CAPTURE, FULLPAGE } from '../config.js';

const ICONS = globalThis.NKfyShotIcons || {};
const ENGINE = globalThis.NKfyShotEngine;
const PALETTE = ['#FFC107', '#FF3B30', '#34C759', '#007AFF', '#FFFFFF', '#111111'];
const KEY_TO_TOOL = {
  p: 'pen',
  l: 'line',
  a: 'arrow',
  r: 'rect',
  h: 'highlighter',
  m: 'mark',
  t: 'text',
  b: 'blur'
};
const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
const storageKey = (id) => `${CAPTURE.storagePrefix}${String(id)}`;

let state = null;
let els = null;
let drag = null;
let toastTimer = null;
let spaceHeld = false;
let touchPan = null;

/* --------------------------------------------------------------------- shell */

function hydrateIcons() {
  document.querySelectorAll('[data-icon]').forEach((node) => {
    const icon = ICONS[node.dataset.icon];
    if (icon) node.insertAdjacentHTML('afterbegin', icon);
  });
}

function collectElements() {
  return {
    root: document.getElementById('root'),
    capture: document.getElementById('capture'),
    center: document.getElementById('center'),
    dims: {
      top: document.querySelector('[data-dim="top"]'),
      left: document.querySelector('[data-dim="left"]'),
      right: document.querySelector('[data-dim="right"]'),
      bottom: document.querySelector('[data-dim="bottom"]')
    },
    selection: document.getElementById('selection'),
    canvas: document.getElementById('canvas'),
    badge: document.getElementById('sizeBadge'),
    tools: document.getElementById('tools'),
    actions: document.getElementById('actions'),
    colorPop: document.getElementById('colorPop'),
    widthPop: document.getElementById('widthPop'),
    colorInput: document.getElementById('colorInput'),
    textInput: document.getElementById('textInput'),
    toast: document.getElementById('toast'),
    zoomBar: document.getElementById('zoomBar'),
    zoomLabel: document.getElementById('zoomLabel'),
    error: document.getElementById('error'),
    errorMessage: document.getElementById('errorMessage'),
    errorClose: document.getElementById('errorClose')
  };
}

function icon(name) {
  return ICONS[name] || '';
}

function showError(message) {
  if (!els) return;
  els.center.hidden = true;
  els.selection.hidden = true;
  els.badge.hidden = true;
  els.tools.hidden = true;
  els.actions.hidden = true;
  els.colorPop.hidden = true;
  els.widthPop.hidden = true;
  els.toast.hidden = true;
  if (els.zoomBar) els.zoomBar.hidden = true;
  els.errorMessage.textContent = message;
  els.error.hidden = false;
  state = null;
}

function removeStoredCapture(id) {
  if (!id) return;
  try {
    // The service worker also removes the id from the cleanup index.
    chrome.runtime.sendMessage({ type: 'NKFY_CLEANUP_CAPTURE', id }).catch(() => {});
    chrome.storage.local.remove(storageKey(id)).catch(() => {});
  } catch {
    // The extension context may already be gone during unload.
  }
}

function closeEditor() {
  const id = state?.id;
  cancelText();
  state = null;
  drag = null;
  removeStoredCapture(id);
  try {
    window.close();
  } catch {
    showError('You can close this tab now.');
  }
}

async function boot() {
  hydrateIcons();
  els = collectElements();
  els.errorClose.addEventListener('click', closeEditor);
  attachListeners();

  const id = new URLSearchParams(location.search).get('id');
  if (!id) {
    showError('No capture id was supplied. Press Alt+S to start a new capture.');
    return;
  }

  let record = null;
  try {
    const stored = await chrome.storage.local.get(storageKey(id));
    record = stored[storageKey(id)];
  } catch {
    showError('Temporary capture storage is unavailable.');
    return;
  }
  if (!record?.screenshot) {
    showError('This capture has expired. Press Alt+S to take a new one.');
    return;
  }

  const viewport = {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio || 1
  };
  state = {
    id: String(id),
    screenshot: record.screenshot,
    mode: record.mode === 'fullpage' ? 'fullpage' : 'area',
    sourceTabId: record.sourceTabId || null,
    sourceUrl: record.sourceUrl || null,
    image: null,
    imageRect: null,
    viewport,
    scaleX: 1,
    scaleY: 1,
    rect: null,
    strokes: [],
    tool: 'pen',
    color: PALETTE[0],
    width: 4,
    editing: false,
    textOrigin: null,
    zoom: 1,
    fitZoom: 1,
    pan: { x: 0, y: 0 },
    fullPageBusy: false
  };

  if (state.mode === 'fullpage' && els.zoomBar) els.zoomBar.hidden = false;
  updateDims(null);
  setTool('pen', false);
  syncPopovers();
  loadPreview();
}

/**
 * The <img> is the single source of truth for the captured bitmap. It is
 * displayed with `object-fit: contain`, so its rendered area (`imageRect`)
 * preserves the bitmap's aspect ratio. All selection coordinates are mapped
 * through that rect into native bitmap pixels — independent of DPR, editor
 * window size, or a DevTools docked viewport that differs from the capture.
 */
function loadPreview() {
  const image = els.capture;
  image.onload = () => {
    if (!state || state.image) return;
    state.image = image;
    if (state.mode === 'fullpage') {
      state.fitZoom = clamp(Math.min(1, state.viewport.width / image.naturalWidth), FULLPAGE.minZoom, FULLPAGE.maxZoom);
      state.zoom = state.fitZoom;
      state.pan = { x: 0, y: 0 };
      updateImageRect();
      // Full-page captures skip area selection entirely: the whole bitmap is
      // the editable crop, so every action exports the complete stitch.
      state.rect = { ...state.imageRect };
      updateUI();
      showEditorChrome();
    } else {
      updateImageRect();
      redraw();
    }
    updateZoomUI();
  };
  image.onerror = () => showError('The captured image could not be decoded. Press Alt+S to try again.');
  image.src = state.screenshot;
}

function updateImageRect() {
  if (!state?.image) return;
  const bitmapWidth = state.image.naturalWidth;
  const bitmapHeight = state.image.naturalHeight;
  if (!(bitmapWidth > 0) || !(bitmapHeight > 0)) return;

  const vw = state.viewport.width || bitmapWidth;
  const vh = state.viewport.height || bitmapHeight;
  let width;
  let height;
  let x;
  let y;

  if (state.mode === 'fullpage') {
    width = bitmapWidth * state.zoom;
    height = bitmapHeight * state.zoom;
    x = width <= vw ? (vw - width) / 2 : clamp(state.pan.x, vw - width, 0);
    y = height <= vh ? (vh - height) / 2 : clamp(state.pan.y, vh - height, 0);
    state.pan = { x, y };
    els.capture.style.left = `${x}px`;
    els.capture.style.top = `${y}px`;
    els.capture.style.width = `${width}px`;
    els.capture.style.height = `${height}px`;
    els.capture.style.objectFit = 'fill';
  } else {
    const fit = Math.min(vw / bitmapWidth, vh / bitmapHeight);
    width = bitmapWidth * fit;
    height = bitmapHeight * fit;
    x = (vw - width) / 2;
    y = (vh - height) / 2;
    els.capture.style.left = '';
    els.capture.style.top = '';
    els.capture.style.width = '';
    els.capture.style.height = '';
    els.capture.style.objectFit = '';
  }

  state.imageRect = { x, y, w: width, h: height };
  state.scaleX = bitmapWidth / width;
  state.scaleY = bitmapHeight / height;
}

/** Visible bitmap area, clipped to the editor viewport. */
function bounds() {
  if (!state?.imageRect) {
    return { x: 0, y: 0, w: state?.viewport.width || 1, h: state?.viewport.height || 1 };
  }
  const box = state.imageRect;
  const left = Math.max(box.x, 0);
  const top = Math.max(box.y, 0);
  const right = Math.min(box.x + box.w, state.viewport.width);
  const bottom = Math.min(box.y + box.h, state.viewport.height);
  return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
}

function zoomLimits() {
  const min = clamp(state?.fitZoom / 2 || FULLPAGE.minZoom, FULLPAGE.minZoom, FULLPAGE.maxZoom);
  return { min, max: FULLPAGE.maxZoom };
}

function updateZoomUI() {
  if (!els.zoomBar || !state) return;
  if (state.mode !== 'fullpage') {
    els.zoomBar.hidden = true;
    return;
  }
  els.zoomBar.hidden = false;
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  els.zoomLabel.classList.toggle('at-fit', Math.abs(state.zoom - state.fitZoom) < 0.005);
}

function remapRect(oldBox, newBox, rect) {
  if (!oldBox?.w || !oldBox?.h || !rect) return rect;
  return {
    x: newBox.x + ((rect.x - oldBox.x) / oldBox.w) * newBox.w,
    y: newBox.y + ((rect.y - oldBox.y) / oldBox.h) * newBox.h,
    w: (rect.w / oldBox.w) * newBox.w,
    h: (rect.h / oldBox.h) * newBox.h
  };
}

function clampRectToBounds(rect) {
  const visible = bounds();
  if (!visible.w || !visible.h) return null;
  const w = Math.min(rect.w, visible.w);
  const h = Math.min(rect.h, visible.h);
  return {
    x: clamp(rect.x, visible.x, Math.max(visible.x, visible.x + visible.w - w)),
    y: clamp(rect.y, visible.y, Math.max(visible.y, visible.y + visible.h - h)),
    w,
    h
  };
}

function setZoom(nextZoom, anchorX = state?.viewport.width / 2, anchorY = state?.viewport.height / 2) {
  if (state?.mode !== 'fullpage' || !state.image || !state.imageRect) return;
  const { min, max } = zoomLimits();
  const target = clamp(nextZoom, min, max);
  if (Math.abs(target - state.zoom) < 0.0001) return;

  const oldBox = { ...state.imageRect };
  const oldRect = state.rect ? { ...state.rect } : null;
  const imageX = (anchorX - oldBox.x) / state.zoom;
  const imageY = (anchorY - oldBox.y) / state.zoom;

  state.zoom = target;
  state.pan = { x: anchorX - imageX * target, y: anchorY - imageY * target };
  updateImageRect();
  if (state.mode === 'fullpage') {
    state.rect = { ...state.imageRect };
  } else if (oldRect) {
    const mapped = remapRect(oldBox, state.imageRect, oldRect);
    state.rect = clampRectToBounds(mapped) || oldRect;
  }
  updateUI();
  positionToolbars();
  updateZoomUI();
}

function panBy(dx, dy) {
  if (state?.mode !== 'fullpage' || !state.image || (!dx && !dy)) return;
  const previous = { ...state.pan };
  state.pan = { x: previous.x + dx, y: previous.y + dy };
  updateImageRect();
  const appliedX = state.pan.x - previous.x;
  const appliedY = state.pan.y - previous.y;
  if (state.mode === 'fullpage') {
    state.rect = { ...state.imageRect };
  } else if (state.rect) {
    state.rect = clampRectToBounds({
      ...state.rect,
      x: state.rect.x + appliedX,
      y: state.rect.y + appliedY
    }) || state.rect;
  }
  updateUI();
  positionToolbars();
}

/* ------------------------------------------------------------------ geometry */

function updateDims(rect) {
  if (!els || !state) return;
  const { width: vw, height: vh } = state.viewport;
  const areas = rect
    ? {
        top: [0, 0, vw, rect.y],
        left: [0, rect.y, rect.x, rect.h],
        right: [rect.x + rect.w, rect.y, vw - rect.x - rect.w, rect.h],
        bottom: [0, rect.y + rect.h, vw, vh - rect.y - rect.h]
      }
    : {
        top: [0, 0, vw, vh],
        left: [0, 0, 0, 0],
        right: [0, 0, 0, 0],
        bottom: [0, 0, 0, 0]
      };

  for (const [key, [x, y, w, h]] of Object.entries(areas)) {
    const node = els.dims[key];
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
    node.style.width = `${Math.max(0, w)}px`;
    node.style.height = `${Math.max(0, h)}px`;
  }
}

function rectFromPoints(a, b) {
  const box = bounds();
  const min = Math.min(CAPTURE.minSize, box.w, box.h);
  const x = clamp(Math.min(a.x, b.x), box.x, box.x + box.w - min);
  const y = clamp(Math.min(a.y, b.y), box.y, box.y + box.h - min);
  const right = clamp(Math.max(a.x, b.x), x + min, box.x + box.w);
  const bottom = clamp(Math.max(a.y, b.y), y + min, box.y + box.h);
  return { x, y, w: right - x, h: bottom - y };
}

function resizeRect(handle, original, dx, dy) {
  const box = bounds();
  const min = Math.min(CAPTURE.minSize, box.w, box.h);
  let { x, y, w, h } = original;

  if (handle.includes('w')) {
    const next = clamp(original.x + dx, box.x, original.x + original.w - min);
    w = original.x + original.w - next;
    x = next;
  }
  if (handle.includes('e')) w = clamp(original.w + dx, min, box.x + box.w - original.x);
  if (handle.includes('n')) {
    const next = clamp(original.y + dy, box.y, original.y + original.h - min);
    h = original.y + original.h - next;
    y = next;
  }
  if (handle.includes('s')) h = clamp(original.h + dy, min, box.y + box.h - original.y);

  return { x, y, w, h };
}

function insideRect(rect, x, y) {
  return rect && x >= rect.x && y >= rect.y && x <= rect.x + rect.w && y <= rect.y + rect.h;
}

function overlaps(a, b, gap = 0) {
  return !(
    a.x + a.w + gap <= b.x ||
    b.x + b.w + gap <= a.x ||
    a.y + a.h + gap <= b.y ||
    b.y + b.h + gap <= a.y
  );
}

/* ------------------------------------------------------------------- drawing */

function redraw() {
  if (!state?.rect || !state.imageRect) return;
  const rect = state.rect;
  const box = state.imageRect;

  const sx = (rect.x - box.x) * state.scaleX;
  const sy = (rect.y - box.y) * state.scaleY;
  const sw = rect.w * state.scaleX;
  const sh = rect.h * state.scaleY;

  const canvas = els.canvas;
  const width = Math.max(1, Math.round(sw));
  const height = Math.max(1, Math.round(sh));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  canvas.style.width = `${rect.w}px`;
  canvas.style.height = `${rect.h}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(state.image, sx, sy, sw, sh, 0, 0, width, height);

  // Strokes are stored in CSS pixels relative to the selection; one uniform
  // bitmap factor maps them exactly the same way as the cropped source image.
  if (ENGINE) ENGINE.renderAll(ctx, state.strokes, state.scaleX);
}

function updateUI() {
  if (!state?.rect) return;
  const rect = state.rect;
  updateDims(rect);

  els.center.hidden = true;
  els.selection.hidden = false;
  els.selection.classList.toggle('nk-fullpage', state.mode === 'fullpage');
  els.selection.style.left = `${rect.x}px`;
  els.selection.style.top = `${rect.y}px`;
  els.selection.style.width = `${rect.w}px`;
  els.selection.style.height = `${rect.h}px`;

  els.badge.hidden = false;
  els.badge.textContent = state.mode === 'fullpage'
    ? `${Math.round(rect.w * state.scaleX)} × ${Math.round(rect.h * state.scaleY)} px`
    : `${Math.round(rect.w)} × ${Math.round(rect.h)}`;
  if (state.mode === 'fullpage') {
    // The crop is the whole (often taller than viewport) page, so pin its
    // size badge to the viewport instead of the offscreen crop edge.
    els.badge.style.left = 'auto';
    els.badge.style.right = '12px';
    els.badge.style.top = '14px';
  } else {
    els.badge.style.right = '';
    els.badge.style.left = `${clamp(rect.x, 8, state.viewport.width - 100)}px`;
    els.badge.style.top = `${rect.y >= 28 ? rect.y - 26 : rect.y + rect.h + 7}px`;
  }

  redraw();
}

function clearSelection() {
  if (!state) return;
  state.rect = null;
  state.strokes = [];
  drag = null;
  els.center.hidden = false;
  els.selection.hidden = true;
  els.badge.hidden = true;
  els.tools.hidden = true;
  els.actions.hidden = true;
  hidePopovers();
  updateDims(null);
}

function showEditorChrome() {
  els.tools.hidden = false;
  els.actions.hidden = false;
  positionToolbars();
  requestAnimationFrame(positionToolbars);
}

/* ------------------------------------------------------------ toolbar layout */

/**
 * Choose a placement for each toolbar from a set of candidates around the
 * selection. A candidate is valid only when it clears the selection's handle
 * hit-areas and the other toolbar. The lowest-scoring valid pair wins, so the
 * bars stay outside the crop, flip inward near edges, and never collide.
 */
function positionToolbars() {
  if (!state?.rect) return;
  const sel = state.rect;
  const vw = state.viewport.width;
  const vh = state.viewport.height;
  const gap = CAPTURE.toolbarGap;
  const edge = 10;
  const handlePad = 8;
  const barGap = 8;

  const safe = {
    x: sel.x - handlePad,
    y: sel.y - handlePad,
    w: sel.w + handlePad * 2,
    h: sel.h + handlePad * 2
  };

  const zoomEl = state.mode === 'fullpage' ? els.zoomBar : null;
  const zoomBounds = zoomEl && !zoomEl.hidden ? zoomEl.getBoundingClientRect() : null;
  const zoomObstacle = zoomBounds
    ? { x: zoomBounds.left, y: zoomBounds.top, w: zoomBounds.width, h: zoomBounds.height }
    : null;
  const zoomPenalty = (rect) => (zoomObstacle && overlaps(rect, zoomObstacle, barGap) ? 1000 : 0);

  // If the selection is very tall, shrink the vertical toolbar to the space
  // above or below it. `.nk-tools` scrolls, so it never has to cover handles.
  els.tools.style.maxHeight = '';
  let th = els.tools.offsetHeight;
  const spaceAbove = Math.max(0, safe.y - edge);
  const spaceBelow = Math.max(0, vh - edge - (safe.y + safe.h));
  const available = Math.max(spaceAbove, spaceBelow);
  if (th > available && available >= 120) {
    // Leave 1 px of rounding slack: viewport clamping can render a fractional
    // CSS pixel just inside a handle's hit-area otherwise.
    els.tools.style.maxHeight = `${Math.max(48, Math.floor(available) - 1)}px`;
    th = els.tools.offsetHeight;
  }
  const tw = els.tools.offsetWidth;
  const aw = els.actions.offsetWidth;
  const ah = els.actions.offsetHeight;
  if (!tw || !th || !aw || !ah) return;

  const clampRect = (x, y, w, h) => ({
    x: clamp(x, edge, Math.max(edge, vw - w - edge)),
    y: clamp(y, edge, Math.max(edge, vh - h - edge)),
    w,
    h
  });

  const toolCandidates = [];
  for (const side of ['right', 'left']) {
    const x = side === 'right' ? sel.x + sel.w + gap : sel.x - tw - gap;
    const sidePref = side === 'right' ? 0 : 2;
    const vertical = [
      ['center', sel.y + sel.h / 2 - th / 2, 0],
      ['top', sel.y - edge, 2],
      ['bottom', sel.y + sel.h - th + edge, 2]
    ];
    for (const [, y, alignPref] of vertical) {
      toolCandidates.push({ x, y, pref: sidePref + alignPref, side });
    }
  }

  const actionCandidates = [];
  for (const side of ['bottom', 'top']) {
    const y = side === 'bottom' ? sel.y + sel.h + gap : sel.y - ah - gap;
    const sidePref = side === 'bottom' ? 0 : 2;
    const horizontal = [
      ['center', sel.x + sel.w / 2 - aw / 2, 0],
      ['left', sel.x - edge, 2],
      ['right', sel.x + sel.w - aw + edge, 2]
    ];
    for (const [, x, alignPref] of horizontal) {
      actionCandidates.push({ x, y, pref: sidePref + alignPref });
    }
  }

  let best = null;
  const offsets = [
    0, -4, 4, -8, 8, -12, 12, -16, 16, -24, 24, -32, 32, -48, 48, -64, 64,
    -96, 96, -128, 128, -160, 160, -200, 200, -240, 240, -320, 320
  ];

  const register = (score, tr, ar, side) => {
    const total = score + zoomPenalty(tr) + zoomPenalty(ar);
    if (!best || total < best.score) best = { score: total, tr, ar, side };
  };

  for (const tool of toolCandidates) {
    const tr = clampRect(tool.x, tool.y, tw, th);
    for (const action of actionCandidates) {
      const ar = clampRect(action.x, action.y, aw, ah);
      const base =
        tool.pref +
        action.pref +
        Math.abs(tr.x - tool.x) +
        Math.abs(tr.y - tool.y) +
        Math.abs(ar.x - action.x) +
        Math.abs(ar.y - action.y);

      // Shift a bar just enough to clear the other one. The exact separating
      // offsets are included, so even a wide action bar beside a small
      // selection near a viewport corner finds a collision-free spot.
      const toolX = new Set(offsets);
      const toolY = new Set(offsets);
      const actionX = new Set(offsets);
      const actionY = new Set(offsets);
      toolX.add(ar.x + aw + barGap - tr.x);
      toolX.add(ar.x - barGap - tr.x - tw);
      toolY.add(ar.y + ah + barGap - tr.y);
      toolY.add(ar.y - barGap - tr.y - th);
      actionX.add(tr.x + tw + barGap - ar.x);
      actionX.add(tr.x - barGap - ar.x - aw);
      actionY.add(tr.y + th + barGap - ar.y);
      actionY.add(tr.y - barGap - ar.y - ah);

      // The action-nudge branch keeps the original tool bar, so that bar
      // must already clear the crop; otherwise the tool branch below can
      // nudge it into a clear position instead.
      if (!overlaps(tr, safe)) {
        for (const dx of actionX) {
          for (const dy of actionY) {
            const shifted = clampRect(ar.x + dx, ar.y + dy, aw, ah);
            if (overlaps(shifted, safe) || overlaps(tr, shifted, barGap)) continue;
            register(base + Math.abs(dx) + Math.abs(dy), tr, shifted, tool.side);
          }
        }
      }
      // The tool-nudge branch keeps the original action bar, so that bar must
      // already clear the crop and its handles.
      if (!overlaps(ar, safe)) {
        for (const dx of toolX) {
          for (const dy of toolY) {
            if (!dx && !dy) continue;
            const shifted = clampRect(tr.x + dx, tr.y + dy, tw, th);
            if (overlaps(shifted, safe) || overlaps(shifted, ar, barGap)) continue;
            register(base + Math.abs(dx) + Math.abs(dy) + 1, shifted, ar, tool.side);
          }
        }
      }
    }
  }

  // Relax the crop-clearance rule only if no pair fits at all, still keeping
  // the two toolbars away from each other and inside the viewport.
  if (!best) {
    for (const tool of toolCandidates) {
      const tr = clampRect(tool.x, tool.y, tw, th);
      for (const action of actionCandidates) {
        const ar = clampRect(action.x, action.y, aw, ah);
        if (overlaps(tr, ar, barGap)) continue;
        const penalty = (overlaps(tr, safe) ? 1000 : 0) + (overlaps(ar, safe) ? 1000 : 0);
        register(
          penalty + tool.pref + action.pref + Math.abs(tr.x - tool.x) + Math.abs(tr.y - tool.y),
          tr,
          ar,
          tool.side
        );
      }
    }
  }

  // Last resort for very small viewports: pin the bars to opposite edges.
  if (!best) {
    const tr = clampRect(vw - tw - edge, sel.y + sel.h / 2 - th / 2, tw, th);
    let ar = clampRect(sel.x + sel.w / 2 - aw / 2, vh - ah - edge, aw, ah);
    if (overlaps(tr, ar, barGap)) ar = clampRect(sel.x + sel.w / 2 - aw / 2, edge, aw, ah);
    if (overlaps(tr, ar, barGap)) ar = clampRect(edge, edge, aw, ah);
    best = { tr, ar, side: 'right' };
  }

  els.tools.style.left = `${best.tr.x}px`;
  els.tools.style.top = `${best.tr.y}px`;
  els.tools.dataset.side = best.side;
  els.actions.style.left = `${best.ar.x}px`;
  els.actions.style.top = `${best.ar.y}px`;

  // Final fit: once the action bar is placed, cap the tool stack to the lane
  // beside it. A short crop near an edge now scrolls inside `.nk-tools`
  // instead of tucking its bottom icons behind the action bar.
  const horizontalBandOverlap =
    best.tr.x <= best.ar.x + best.ar.w + barGap + 1 && best.ar.x <= best.tr.x + best.tr.w + barGap + 1;
  if (horizontalBandOverlap) {
    const bottom = best.tr.y + best.tr.h;
    const lanes = [];
    const addLane = (top, height, bonus = 0) => {
      const laneTop = Math.round(top);
      const laneHeight = Math.floor(Math.min(height, best.tr.h, vh - edge - laneTop));
      if (laneHeight >= 48) lanes.push({ top: laneTop, height: laneHeight, score: laneHeight + bonus });
    };

    // Keep the top and stop above the action bar; otherwise keep the bottom
    // and start below it. Both options stay inside the already-approved rect.
    addLane(best.tr.y, best.ar.y - barGap - best.tr.y, 8);
    const belowTop = Math.max(best.tr.y, best.ar.y + best.ar.h + barGap);
    addLane(belowTop, bottom - belowTop);

    if (!lanes.length) {
      // Extremely tight viewport: shift upward and keep the full stack if it
      // still clears the viewport edge.
      const aboveTop = Math.max(edge, best.ar.y - barGap - best.tr.h);
      addLane(aboveTop, best.ar.y - barGap - aboveTop, -8);
    }

    if (lanes.length) {
      lanes.sort((a, b) => b.score - a.score);
      const fit = lanes[0];
      els.tools.style.top = `${fit.top}px`;
      els.tools.style.maxHeight = `${fit.height}px`;
      best.tr.y = fit.top;
      best.tr.h = fit.height;
    }
  }

  placeBadge(best.tr, best.ar, edge, vw, vh);
  repositionPopovers();
}

function placeBadge(toolRect, actionRect, edge, vw, vh) {
  if (state.mode === 'fullpage') {
    // The whole bitmap is selected, so anchoring the badge to crop corners
    // would place it offscreen on tall pages. Keep it pinned to the viewport.
    els.badge.style.left = 'auto';
    els.badge.style.right = '12px';
    els.badge.style.top = '14px';
    els.badge.style.bottom = '';
    return;
  }
  const sel = state.rect;
  const bw = els.badge.offsetWidth || 76;
  const bh = els.badge.offsetHeight || 20;
  const zoomEl = state.mode === 'fullpage' ? els.zoomBar : null;
  const zoomRect = zoomEl && !zoomEl.hidden ? zoomEl.getBoundingClientRect() : null;
  const zoomBox = zoomRect
    ? { x: zoomRect.left, y: zoomRect.top, w: zoomRect.width, h: zoomRect.height }
    : null;
  const candidates = [
    { x: sel.x, y: sel.y - bh - 6 },
    { x: sel.x, y: sel.y + sel.h + 6 },
    { x: sel.x + sel.w - bw, y: sel.y - bh - 6 },
    { x: sel.x + sel.w - bw, y: sel.y + sel.h + 6 }
  ];
  const free = (candidate) =>
    !overlaps(candidate, toolRect, 2) &&
    !overlaps(candidate, actionRect, 2) &&
    !(zoomBox && overlaps(candidate, zoomBox, 2));
  const spot = candidates.find(free) || candidates.find((candidate) => !overlaps(candidate, zoomBox || { x: -999, y: -999, w: 0, h: 0 }, 2)) || candidates[0];
  els.badge.style.left = `${clamp(spot.x, edge, Math.max(edge, vw - bw - edge))}px`;
  els.badge.style.top = `${clamp(spot.y, edge, Math.max(edge, vh - bh - edge))}px`;
}

function placePopover(pop, x, y) {
  const pw = pop.offsetWidth || 220;
  const ph = pop.offsetHeight || 40;
  pop.style.left = `${clamp(x, 8, Math.max(8, state.viewport.width - pw - 8))}px`;
  pop.style.top = `${clamp(y, 8, Math.max(8, state.viewport.height - ph - 8))}px`;
}

/** Keep color/width flyouts on the outside of the annotation toolbar. */
function repositionPopovers() {
  if (!state || !els) return;
  const box = els.tools.getBoundingClientRect();
  const side = els.tools.dataset.side || 'right';
  for (const pop of [els.colorPop, els.widthPop]) {
    if (pop.hidden) continue;
    const x = side === 'right' ? box.right + 10 : box.left - pop.offsetWidth - 10;
    placePopover(pop, x, Number(pop.dataset.anchorY) || box.top);
  }
}

/* ---------------------------------------------------------------- interaction */

function beginDraw(event, point) {
  let stroke;
  if (state.tool === 'blur') {
    stroke = { tool: 'blur', mode: event.altKey ? 'soft' : 'pixel', x: point.x, y: point.y, w: 0, h: 0 };
  } else {
    stroke = { tool: state.tool, color: state.color, width: state.width, points: [point, point] };
    if (state.tool === 'pen' || state.tool === 'highlighter') stroke.points = [point];
  }
  state.strokes.push(stroke);
  drag = { mode: 'draw', stroke, start: point };
  redraw();
}

function updateDraw(event) {
  const rect = state.rect;
  const point = {
    x: clamp(event.clientX - rect.x, 0, rect.w),
    y: clamp(event.clientY - rect.y, 0, rect.h)
  };
  const { stroke, start } = drag;

  if (stroke.tool === 'blur') {
    stroke.x = Math.min(start.x, point.x);
    stroke.y = Math.min(start.y, point.y);
    stroke.w = Math.abs(point.x - start.x);
    stroke.h = Math.abs(point.y - start.y);
  } else if (stroke.tool === 'pen' || stroke.tool === 'highlighter') {
    const last = stroke.points[stroke.points.length - 1];
    if (Math.hypot(point.x - last.x, point.y - last.y) >= 1.5) stroke.points.push(point);
  } else {
    stroke.points[1] = point;
  }
  redraw();
}

function openTextInput(clientX, clientY) {
  commitText();
  state.textOrigin = { x: clientX - state.rect.x, y: clientY - state.rect.y };
  state.editing = true;
  els.textInput.value = '';
  els.textInput.hidden = false;
  els.textInput.style.left = `${clamp(clientX, 8, state.viewport.width - 240)}px`;
  els.textInput.style.top = `${clamp(clientY, 8, state.viewport.height - 40)}px`;
  els.textInput.focus();
}

function commitText() {
  if (!state?.editing) return;
  const value = els.textInput.value.trim();
  if (value && state.textOrigin) {
    state.strokes.push({
      tool: 'text',
      x: state.textOrigin.x,
      y: state.textOrigin.y,
      text: value,
      color: state.color,
      size: 16
    });
    redraw();
  }
  state.editing = false;
  state.textOrigin = null;
  els.textInput.hidden = true;
}

function cancelText() {
  if (!state) return;
  state.editing = false;
  state.textOrigin = null;
  els.textInput.hidden = true;
}

function undo() {
  if (!state?.strokes.length) return;
  commitText();
  state.strokes.pop();
  redraw();
}

function clearAnnotations() {
  if (!state) return;
  cancelText();
  state.strokes = [];
  redraw();
}

function setTool(tool, updateButtons = true) {
  if (!state) return;
  commitText();
  state.tool = tool;
  if (updateButtons) {
    document.querySelectorAll('[data-tool]').forEach((button) => {
      button.classList.toggle('active', button.dataset.tool === tool);
    });
  }
  els.canvas.style.cursor = tool === 'text' ? 'text' : 'crosshair';
}

function onPointerDown(event) {
  if (!state || !state.imageRect || event.button !== 0 || !els.error.hidden) return;
  const target = event.target;

  if (target.closest?.('.nk-glass, .nk-pop, .nk-toast, .nk-error')) return;
  if (state.editing) {
    commitText();
    return;
  }

  if (state.mode === 'fullpage' && (event.button === 1 || (spaceHeld && event.button === 0))) {
    event.preventDefault();
    drag = {
      mode: 'pan',
      start: { x: event.clientX, y: event.clientY },
      startPan: { ...state.pan }
    };
    return;
  }

  const fullpage = state.mode === 'fullpage';
  const handle = target.dataset?.handle;
  if (!fullpage && handle && state.rect) {
    event.preventDefault();
    drag = {
      mode: 'resize',
      handle,
      startRect: { ...state.rect },
      start: { x: event.clientX, y: event.clientY }
    };
    return;
  }

  if (!fullpage && target.dataset?.action === 'move' && state.rect) {
    event.preventDefault();
    drag = {
      mode: 'move',
      startRect: { ...state.rect },
      start: { x: event.clientX, y: event.clientY }
    };
    return;
  }

  if (insideRect(state.rect, event.clientX, event.clientY)) {
    if (event.altKey && !fullpage) {
      event.preventDefault();
      drag = {
        mode: 'move',
        startRect: { ...state.rect },
        start: { x: event.clientX, y: event.clientY }
      };
      return;
    }
    if (target === els.canvas || (fullpage && target === els.capture)) {
      event.preventDefault();
      beginDraw(event, { x: event.clientX - state.rect.x, y: event.clientY - state.rect.y });
      return;
    }
  }

  // Full-page mode has no selection step to redo; clicking outside the image
  // must never clear the whole-page crop.
  if (!fullpage && (target.classList?.contains('nk-dim') || target === els.root || target === els.capture)) {
    event.preventDefault();
    drag = { mode: 'create', start: { x: event.clientX, y: event.clientY } };
    state.rect = null;
    state.strokes = [];
    els.center.hidden = true;
    els.selection.hidden = true;
    els.badge.hidden = true;
    els.tools.hidden = true;
    els.actions.hidden = true;
    hidePopovers();
    updateDims(null);
  }
}

function onPointerMove(event) {
  if (!drag || !state) return;
  if (drag.mode === 'pan') {
    panBy(
      drag.startPan.x + (event.clientX - drag.start.x) - state.pan.x,
      drag.startPan.y + (event.clientY - drag.start.y) - state.pan.y
    );
    return;
  }
  if (drag.mode === 'create') {
    state.rect = rectFromPoints(drag.start, { x: event.clientX, y: event.clientY });
    updateUI();
    return;
  }
  if (drag.mode === 'resize' || drag.mode === 'move') {
    const dx = event.clientX - drag.start.x;
    const dy = event.clientY - drag.start.y;
    if (drag.mode === 'resize') {
      state.rect = resizeRect(drag.handle, drag.startRect, dx, dy);
    } else {
      const box = bounds();
      state.rect = {
        ...drag.startRect,
        x: clamp(drag.startRect.x + dx, box.x, box.x + box.w - drag.startRect.w),
        y: clamp(drag.startRect.y + dy, box.y, box.y + box.h - drag.startRect.h)
      };
    }
    updateUI();
    positionToolbars();
    return;
  }
  if (drag.mode === 'draw') updateDraw(event);
}

function onPointerUp() {
  if (!drag || !state) return;
  const mode = drag.mode;
  drag = null;
  if (mode === 'create') {
    if (state.rect && state.rect.w >= CAPTURE.minSize && state.rect.h >= CAPTURE.minSize) {
      updateUI();
      showEditorChrome();
    } else {
      clearSelection();
    }
  }
}

function onKeyDown(event) {
  if (!state || state.editing) return;
  const key = event.key.toLowerCase();
  if (state.mode === 'fullpage' && key === ' ') spaceHeld = true;
  if ([' ', 'arrowup', 'arrowdown', 'pageup', 'pagedown', 'home', 'end'].includes(key)) event.preventDefault();
  if (state.mode === 'fullpage' && (key === '=' || key === '+') && !event.ctrlKey && !event.metaKey) {
    setZoom(state.zoom * 1.15);
    return;
  }
  if (state.mode === 'fullpage' && key === '-' && !event.ctrlKey && !event.metaKey) {
    setZoom(state.zoom / 1.15);
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    closeEditor();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && key === 'z') {
    event.preventDefault();
    undo();
    return;
  }
  if (!event.ctrlKey && !event.metaKey && !event.altKey && KEY_TO_TOOL[key]) setTool(KEY_TO_TOOL[key]);
}

function onKeyUp(event) {
  if (event.key === ' ') spaceHeld = false;
}

function wheelDelta(event) {
  const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? state.viewport.height : 1;
  return { x: (event.deltaX || 0) * factor, y: (event.deltaY || 0) * factor };
}

function blockScroll(event) {
  // The editor page itself must not scroll, but the annotation stack does.
  // Let wheel/trackpad/touch events through when they start inside it.
  if (event.target?.closest?.('.nk-tools, .nk-zoom')) return;
  event.preventDefault();

  if (state?.mode !== 'fullpage') return;
  const touch = event.touches?.[0] || event.changedTouches?.[0];
  const point = touch ? { x: touch.clientX, y: touch.clientY, deltaX: 0, deltaY: 0 } : null;

  if (event.type === 'touchstart') {
    touchPan = point ? { x: point.x, y: point.y } : null;
    return;
  }
  if (event.type === 'touchend' || event.type === 'touchcancel') {
    touchPan = null;
    return;
  }
  if (event.type === 'touchmove') {
    if (!touch || !touchPan) return;
    panBy(touch.clientX - touchPan.x, touch.clientY - touchPan.y);
    touchPan = { x: touch.clientX, y: touch.clientY };
    return;
  }

  const delta = wheelDelta(event);
  if (event.ctrlKey || event.metaKey) {
    setZoom(state.zoom * (delta.y < 0 ? 1.12 : 1 / 1.12), event.clientX, event.clientY);
  } else {
    panBy(-delta.x, -delta.y);
  }
}

/** Resize the editor without losing the exact portion of the bitmap selected. */
function onViewportChange() {
  if (!state) return;
  const previousRect = state.rect ? { ...state.rect } : null;
  const previousBox = state.imageRect;
  let fraction = null;
  if (previousRect && previousBox && previousBox.w > 0 && previousBox.h > 0) {
    fraction = {
      x: (previousRect.x - previousBox.x) / previousBox.w,
      y: (previousRect.y - previousBox.y) / previousBox.h,
      w: previousRect.w / previousBox.w,
      h: previousRect.h / previousBox.h
    };
  }

  state.viewport = {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio || 1
  };
  if (state.mode === 'fullpage' && state.image) {
    state.fitZoom = clamp(
      Math.min(1, state.viewport.width / state.image.naturalWidth),
      FULLPAGE.minZoom,
      FULLPAGE.maxZoom
    );
  }
  updateImageRect();

  if (state.mode === 'fullpage' && state.imageRect) {
    state.rect = { ...state.imageRect };
  } else if (fraction && state.imageRect) {
    const box = state.imageRect;
    const w = Math.min(box.w, Math.max(CAPTURE.minSize, fraction.w * box.w));
    const h = Math.min(box.h, Math.max(CAPTURE.minSize, fraction.h * box.h));
    state.rect = {
      x: clamp(box.x + fraction.x * box.w, box.x, box.x + box.w - w),
      y: clamp(box.y + fraction.y * box.h, box.y, box.y + box.h - h),
      w,
      h
    };
  } else if (state.rect) {
    const box = bounds();
    state.rect = {
      x: clamp(state.rect.x, box.x, box.x + box.w - state.rect.w),
      y: clamp(state.rect.y, box.y, box.y + box.h - state.rect.h),
      w: Math.min(state.rect.w, box.w),
      h: Math.min(state.rect.h, box.h)
    };
  }

  updateUI();
  positionToolbars();
  updateZoomUI();
}

/* ------------------------------------------------------------------ popovers */

function hidePopovers() {
  if (!els) return;
  els.colorPop.hidden = true;
  els.widthPop.hidden = true;
  document.querySelectorAll('[data-tool="color"], [data-tool="width"]').forEach((button) => button.classList.remove('active'));
}

function togglePopover(kind, button) {
  const pop = kind === 'color' ? els.colorPop : els.widthPop;
  const willOpen = pop.hidden;
  hidePopovers();
  if (!willOpen) return;
  pop.hidden = false;
  pop.dataset.anchorY = String(clamp(button.getBoundingClientRect().top - 4, 8, state.viewport.height - 60));
  button.classList.add('active');
  repositionPopovers();
  syncPopovers();
}

function syncPopovers() {
  if (!els || !state) return;
  els.colorPop.querySelectorAll('.nk-swatch').forEach((swatch) => {
    swatch.classList.toggle('active', swatch.dataset.color.toLowerCase() === state.color.toLowerCase());
  });
  els.widthPop.querySelectorAll('.nk-width-btn').forEach((button) => {
    button.classList.toggle('active', Number(button.dataset.width) === state.width);
  });
  els.colorInput.value = /^#[0-9a-f]{6}$/i.test(state.color) ? state.color : PALETTE[0];
}

/* -------------------------------------------------------------------- toasts */

function toast({ message, link, busy, check, duration = 3200 }) {
  if (!els) return;
  clearTimeout(toastTimer);
  els.toast.replaceChildren();

  if (busy) {
    const spinner = document.createElement('div');
    spinner.className = 'nk-spinner';
    els.toast.append(spinner);
  } else if (check) {
    const badge = document.createElement('span');
    badge.className = 'nk-check';
    badge.innerHTML = icon('check');
    els.toast.append(badge);
  }

  const text = document.createElement('span');
  text.className = 'nk-msg';
  text.textContent = message;
  if (link) {
    const anchor = document.createElement('a');
    anchor.className = 'nk-link';
    anchor.href = link;
    anchor.textContent = link;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    text.append(document.createElement('br'), anchor);
  }
  els.toast.append(text);
  els.toast.hidden = false;
  if (duration > 0) toastTimer = setTimeout(() => { els.toast.hidden = true; }, duration);
}

function decodeBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Start the clipboard write in the click handler; fill it after rendering. */
function startDeferredClipboard(items) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    return Promise.resolve({ ok: false, error: 'Clipboard API is unavailable.' });
  }
  try {
    return navigator.clipboard.write([new ClipboardItem(items)]).then(
      () => ({ ok: true }),
      (error) => ({ ok: false, error: error?.message || String(error) })
    );
  } catch (error) {
    return Promise.resolve({ ok: false, error: error?.message || String(error) });
  }
}

/** Retry a text copy after the upload finishes, if the deferred write failed. */
async function copyTextFallback(text) {
  if (!navigator.clipboard?.writeText) return { ok: false, error: 'Clipboard API is unavailable.' };
  try {
    await navigator.clipboard.writeText(text);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

/** Open the uploaded image in a new tab without relying on popup timing. */
async function openShareLink(url) {
  if (!/^https:\/\//i.test(url || '')) {
    return { ok: false, error: 'Invalid URL returned by the image host.' };
  }
  if (globalThis.chrome?.tabs?.create) {
    try {
      await chrome.tabs.create({ url, active: true });
      return { ok: true };
    } catch (error) {
      const detail = error?.message || String(error);
      console.error('[NKfyShot] Could not open share link:', error);
      return { ok: false, error: detail };
    }
  }
  try {
    window.open(url, '_blank', 'noopener,noreferrer');
    return { ok: true };
  } catch (error) {
    const detail = error?.message || String(error);
    console.error('[NKfyShot] Could not open share link:', error);
    return { ok: false, error: detail };
  }
}

function setBusy(busy) {
  els.actions.querySelectorAll('[data-action]:not([data-action="close"])').forEach((button) => {
    button.disabled = busy;
  });
}

async function performAction(action) {
  if (!state?.rect || !state.imageRect || !state.image || !ENGINE) return;
  if (state.editing) commitText();

  // Map the CSS selection into native bitmap pixels once, here. The renderer
  // receives this exact crop, so copy/save/upload all match the preview.
  const rect = state.rect;
  const box = state.imageRect;
  const bitmapWidth = state.image.naturalWidth;
  const bitmapHeight = state.image.naturalHeight;
  const crop = {
    x: clamp(Math.round((rect.x - box.x) * state.scaleX), 0, bitmapWidth - 1),
    y: clamp(Math.round((rect.y - box.y) * state.scaleY), 0, bitmapHeight - 1),
    w: Math.max(1, Math.round(rect.w * state.scaleX)),
    h: Math.max(1, Math.round(rect.h * state.scaleY))
  };
  crop.w = Math.min(crop.w, bitmapWidth - crop.x);
  crop.h = Math.min(crop.h, bitmapHeight - crop.y);

  const payload = {
    action,
    captureId: state.id,
    crop,
    strokes: JSON.parse(JSON.stringify(state.strokes)),
    strokeScale: state.scaleX
  };
  const message = action === 'upload' ? 'Uploading to image host…' : 'Rendering image…';
  setBusy(true);
  toast({ message, busy: true, duration: 0 });

  // Preserve transient user activation across async render/upload work.
  let clipboardWrite = null;
  let pendingValue = null;
  if (action === 'copy') {
    pendingValue = deferred();
    clipboardWrite = startDeferredClipboard({ 'image/png': pendingValue.promise });
  } else if (action === 'upload') {
    pendingValue = deferred();
    clipboardWrite = startDeferredClipboard({ 'text/plain': pendingValue.promise });
  }

  try {
    const response = await chrome.runtime.sendMessage({ type: 'NKFY_PROCESS', payload });
    if (!state) {
      if (clipboardWrite && pendingValue) pendingValue.reject(new Error('Editor closed.'));
      return;
    }
    if (!response?.ok) throw new Error(response?.error || 'Action failed.');
    setBusy(false);

    if (action === 'copy') {
      if (clipboardWrite && pendingValue) {
        pendingValue.resolve(new Blob([decodeBase64(response.base64)], { type: 'image/png' }));
        const copied = await clipboardWrite;
        if (copied.ok) {
          toast({ message: 'Image copied — paste with Ctrl+V.', check: true });
          return;
        }
        console.error('[NKfyShot] Image clipboard write failed:', copied.error);
      }
      const saved = await chrome.runtime.sendMessage({ type: 'NKFY_SAVE_DATA', base64: response.base64 });
      toast({
        message: saved?.ok ? `Clipboard blocked — saved ${saved.filename}.` : 'Clipboard blocked by Chrome.',
        check: Boolean(saved?.ok),
        duration: 4200
      });
    } else if (action === 'upload') {
      if (clipboardWrite && pendingValue) pendingValue.resolve(response.url);
      let copied = clipboardWrite ? await clipboardWrite : { ok: false, error: 'Clipboard API is unavailable.' };
      let copyError = copied.error;
      if (!copied.ok) {
        const fallback = await copyTextFallback(response.url);
        if (fallback.ok) {
          copied = { ok: true };
          copyError = null;
        } else {
          copyError = copied.error || fallback.error;
          console.error('[NKfyShot] URL clipboard write failed:', copied.error, fallback.error);
        }
      }

      const opened = await openShareLink(response.url);
      const details = [];
      if (!copied.ok) details.push(`clipboard blocked (${copyError})`);
      if (!opened.ok) details.push(`tab open failed (${opened.error})`);
      toast({
        message: details.length
          ? `Link ready — ${details.join('; ')}. Click the link below to copy it.`
          : 'Link copied and opened in a new tab.',
        link: response.url,
        check: true,
        duration: details.length ? 10000 : 6500
      });
      return;
    } else if (action === 'save') {
      toast({ message: `Saved ${response.filename}.`, check: true });
    }
  } catch (error) {
    if (clipboardWrite && pendingValue) pendingValue.reject(error);
    if (state) {
      setBusy(false);
      const detail = error?.message || String(error);
      console.error(`[NKfyShot] ${action} action failed:`, error);
      toast({ message: detail, duration: 6500 });
    }
  }
}

/* ------------------------------------------------------------------ listeners */

function attachListeners() {
  els.root.addEventListener('pointerdown', onPointerDown);
  els.textInput.addEventListener('keydown', onTextKeyDown);
  els.textInput.addEventListener('blur', onTextBlur);
  els.tools.addEventListener('click', onToolClick);
  els.zoomBar?.addEventListener('click', onZoomClick);
  els.actions.addEventListener('click', onActionClick);
  els.colorPop.addEventListener('click', onColorClick);
  els.widthPop.addEventListener('click', onWidthClick);
  els.colorInput.addEventListener('input', onColorInput);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('wheel', blockScroll, { passive: false, capture: true });
  window.addEventListener('touchstart', blockScroll, { passive: false, capture: true });
  window.addEventListener('touchmove', blockScroll, { passive: false, capture: true });
  window.addEventListener('touchend', blockScroll, { passive: false, capture: true });
  window.addEventListener('touchcancel', blockScroll, { passive: false, capture: true });
  window.addEventListener('beforeunload', () => removeStoredCapture(state?.id));

  if (globalThis.chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type !== 'NKFY_FULLPAGE_PROGRESS' || !state?.fullPageBusy) return;
      if (message.done) return;
      if (message.message) toast({ message: message.message, busy: true, duration: 0 });
    });
  }
}

function onTextKeyDown(event) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    commitText();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    cancelText();
  }
}

function onTextBlur() {
  commitText();
}

function onToolClick(event) {
  const button = event.target.closest('[data-tool]');
  if (!button) return;
  const tool = button.dataset.tool;
  if (tool === 'color' || tool === 'width') {
    togglePopover(tool, button);
  } else if (tool === 'undo') {
    undo();
  } else if (tool === 'clear') {
    clearAnnotations();
  } else {
    setTool(tool);
  }
}

function onZoomClick(event) {
  const button = event.target.closest('[data-zoom]');
  if (!button || state?.mode !== 'fullpage') return;
  hidePopovers();
  if (button.dataset.zoom === 'out') setZoom(state.zoom / 1.25);
  else if (button.dataset.zoom === 'in') setZoom(state.zoom * 1.25);
  else if (button.dataset.zoom === 'fit') setZoom(state.fitZoom, state.viewport.width / 2, 0);
}

async function captureFullPageFromEditor() {
  if (!state || state.fullPageBusy) return;
  state.fullPageBusy = true;
  setBusy(true);
  toast({ message: 'Preparing full-page capture…', busy: true, duration: 0 });
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'NKFY_CAPTURE_FULL',
      tabId: state.sourceTabId || null
    });
    if (!response?.ok) throw new Error(response?.error || 'Full-page capture failed.');
    if (state) toast({ message: 'Full-page capture ready — opening editor…', check: true });
  } catch (error) {
    const detail = error?.message || String(error);
    console.warn('[NKfyShot] Full-page capture failed:', error);
    if (state) toast({ message: detail, duration: 6500 });
  } finally {
    if (state) {
      state.fullPageBusy = false;
      setBusy(false);
    }
  }
}

function onActionClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  hidePopovers();
  if (button.dataset.action === 'close') closeEditor();
  else if (button.dataset.action === 'fullpage') captureFullPageFromEditor();
  else performAction(button.dataset.action);
}

function onColorClick(event) {
  const swatch = event.target.closest('.nk-swatch');
  if (!swatch || !state) return;
  state.color = swatch.dataset.color;
  syncPopovers();
  hidePopovers();
}

function onWidthClick(event) {
  const button = event.target.closest('.nk-width-btn');
  if (!button || !state) return;
  state.width = Number(button.dataset.width) || 4;
  syncPopovers();
  hidePopovers();
}

function onColorInput(event) {
  if (!state) return;
  state.color = event.target.value;
  syncPopovers();
}

boot();
