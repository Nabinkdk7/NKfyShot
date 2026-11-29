/**
 * NKfyShot configuration.
 *
 * Uploads use ImgBB out of the box. The key is a built-in constant; there is
 * no setup screen. Advanced users can change it here before loading the
 * extension. The temporary capture lives in chrome.storage.local under
 * `${storagePrefix}${id}`.
 */

export const IMGBB = Object.freeze({
  uploadUrl: 'https://api.imgbb.com/1/upload',
  apiKey: '2b9cf098578d85e45444f5bd38e9956b'
});

export const CAPTURE = Object.freeze({
  format: 'png',
  minSelection: 8,
  minSize: 24,
  toolbarGap: 12,
  storagePrefix: 'nkfyshot.capture.',
  captureIndexKey: 'nkfyshot.captures',
  maxAgeMs: 30 * 60 * 1000
});

export const FULLPAGE = Object.freeze({
  pauseMs: 90,
  // Source frames overlap by 32 CSS px so sub-pixel scroll offsets can be
  // reconciled at bitmap resolution. The overlap is cropped during stitching.
  overlapPx: 32,
  maxFrames: 500,
  maxOutputPixels: 120 * 1000 * 1000,
  // Chrome's single-pass capture repeats the top of the document after roughly
  // 16,384 device pixels. Stay well below that so the primary path is only used
  // when it is guaranteed to be correct; taller pages use scroll stitching.
  nativeMaxDeviceHeight: 15000,
  minZoom: 0.05,
  maxZoom: 4
});

export const BRAND = Object.freeze({
  accent: '#FFC107',
  filePrefix: 'nkfyshot'
});
