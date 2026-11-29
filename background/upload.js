import { IMGBB } from '../config.js';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function cleanBase64(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Upload failed — no image data was produced.');
  const raw = input.includes(',') ? input.slice(input.indexOf(',') + 1) : input;
  const base64 = raw.replace(/\s+/g, '');
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error('Upload failed — invalid PNG base64 payload.');
  }
  return base64;
}

export function base64ToBytes(base64) {
  const binary = atob(cleanBase64(base64));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (bytes.length < PNG_SIGNATURE.length || PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) {
    throw new Error('Upload failed — renderer did not produce a valid PNG.');
  }
  return bytes;
}

function describeError(error) {
  return error?.message || (typeof error === 'string' ? error : String(error || 'Unknown error'));
}

function reasonFromResponse(response, json, bodyText) {
  const candidates = [
    json?.error?.message,
    json?.error?.error,
    typeof json?.error === 'string' ? json.error : null,
    json?.message,
    json?.status,
    bodyText
  ];
  const reason = candidates.find((value) => typeof value === 'string' && value.trim());
  if (reason) return reason.trim().slice(0, 300);
  return response.statusText || `HTTP ${response.status}`;
}

/**
 * Upload a PNG to ImgBB and return a shareable direct image URL.
 *
 * The renderer produces raw base64 (no data-URL prefix). It is decoded and
 * sent as a real `image/png` Blob, which ImgBB accepts as a binary file. The
 * prefix is stripped defensively for callers that still pass a data URL.
 */
export async function uploadImage(base64, { name = 'nkfyshot.png' } = {}) {
  const bytes = base64ToBytes(base64);
  const form = new FormData();
  form.append('image', new Blob([bytes], { type: 'image/png' }), name);

  const endpoint = new URL(IMGBB.uploadUrl);
  endpoint.searchParams.set('key', IMGBB.apiKey);

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      body: form,
      headers: { Accept: 'application/json' }
    });
  } catch (error) {
    const detail = describeError(error);
    console.error('[NKfyShot] ImgBB request failed:', error);
    throw new Error(`Upload failed — ${detail}`);
  }

  const bodyText = await response.text().catch(() => '');
  let json = null;
  try {
    json = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    // Non-JSON responses are reported verbatim below.
  }

  const link = json?.data?.url || json?.data?.display_url;
  if (!response.ok || !link) {
    const reason = reasonFromResponse(response, json, bodyText);
    console.error('[NKfyShot] ImgBB rejected upload:', {
      status: response.status,
      statusText: response.statusText,
      body: bodyText.slice(0, 1000)
    });
    throw new Error(`Upload failed: ${reason}`);
  }

  if (!/^https?:\/\//i.test(link)) {
    console.error('[NKfyShot] ImgBB returned an invalid link:', link);
    throw new Error(`Upload failed: ImgBB returned an invalid URL (${link}).`);
  }

  return link;
}

/** nkfyshot-YYYY-MM-DD-HHmmss.png, using local time. */
export function timestampedFilename(prefix = 'nkfyshot') {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${prefix}-${date}-${time}.png`;
}
