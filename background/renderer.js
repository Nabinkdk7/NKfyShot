/**
 * Native-resolution crop + annotation renderer.
 * Runs entirely in the service worker with OffscreenCanvas — no offscreen
 * document, no separate message hop, no state that can be lost on restart.
 *
 * The editor supplies `crop` in exact bitmap pixels and `strokeScale` in
 * bitmap-pixels-per-CSS-pixel. Using those directly avoids any resampling of
 * the crop, so the exported PNG is pixel-identical to the selected area.
 */
import '../shared/annotation-engine.js';

const Engine = globalThis.NKfyShotEngine;

function base64ToBytes(base64) {
  const raw = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function blobToBase64(blob) {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  });
}

export async function renderAnnotated({ screenshot, crop, rect, strokes = [], strokeScale, viewport = {} }) {
  if (!Engine) throw new Error('Image engine unavailable.');
  if (!screenshot || (!crop && !rect)) throw new Error('Capture data missing.');

  const bytes = base64ToBytes(screenshot);
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  try {
    let scale = Number(strokeScale) > 0 ? Number(strokeScale) : 1;
    let region = crop;

    // Legacy callers may still send a CSS-pixel rect plus viewport metrics.
    if (!region) {
      const scaleX = bitmap.width / (viewport.width || bitmap.width);
      const scaleY = bitmap.height / (viewport.height || bitmap.height);
      scale = scaleX;
      region = {
        x: Math.round(rect.x * scaleX),
        y: Math.round(rect.y * scaleY),
        w: Math.round(rect.w * scaleX),
        h: Math.round(rect.h * scaleY)
      };
    }

    const x = Math.max(0, Math.min(bitmap.width - 1, Math.floor(region.x)));
    const y = Math.max(0, Math.min(bitmap.height - 1, Math.floor(region.y)));
    const width = Math.max(1, Math.min(bitmap.width - x, Math.round(region.w)));
    const height = Math.max(1, Math.min(bitmap.height - y, Math.round(region.h)));

    const canvas = Engine.surface(width, height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // 1:1 source-to-destination copy — no stretching, no blur, no offset.
    ctx.drawImage(bitmap, x, y, width, height, 0, 0, width, height);

    Engine.renderAll(ctx, strokes, scale);
    return await blobToBase64(await canvas.convertToBlob({ type: 'image/png' }));
  } finally {
    bitmap.close?.();
  }
}
