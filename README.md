# NKfyShot â€” Area & Full-Page Screen Capture for Chrome

A dependency-free Manifest V3 screenshot tool built around a dedicated editor
tab, the same architecture used by Lightshot: capture first, then edit in
`chrome://extension-id/screenshot.html?id=...`.

Uploads work out of the box through ImgBB with a built-in API key. There is no
setup screen and no key to enter.

## Download

This repository ships only the packaged extension:

- **`NKfyShot.zip`** â€” the complete, installable extension package.

## Install in Chrome

1. Download `NKfyShot.zip` from this repository.
2. Extract the zip to a folder you can keep (for example `NKfyShot`).
3. Open `chrome://extensions`.
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the extracted folder that contains
   `manifest.json`.
6. If you are updating an existing install, click **Reload** on the extension
   card instead.
7. Click the NKfyShot icon to choose a mode, or use a keyboard shortcut.
## How it works

1. Choose **Select Area** or **Capture Full Page** in the popup (or use the
   shortcuts). Area mode calls `chrome.tabs.captureVisibleTab` immediately.
2. Full-page mode first asks Chrome's debugger for a native
   `Page.captureScreenshot` with `captureBeyondViewport: true`. That single-pass
   screenshot is pixel-perfect from header to footer and avoids scroll seams
   entirely. Before capturing it scrolls through the page once so lazy images
   load, then returns to the exact top. Chrome silently repeats the top of the
   document past roughly 16,384 device pixels, so the native path is used only
   below a safe DPR-scaled height and its result is checked for repeated rows.
   If the debugger is busy (for example, DevTools is attached), the browser
   ignores that flag, the page is too tall, or repeated content is detected, it
   falls back to a tiny measurement/scroll helper in the active tab. PDFs, local
   files without file access, and viewer documents that cannot be scripted use
   the same helper through Chrome's debugger API instead, including shadow-root
   scroll containers.
3. For scrolling captures, the helper forces `scroll-behavior: auto !important`,
   records the original scroll position, jumps to the top (header), hides
   fixed/sticky elements after the first frame, and captures through to the
   bottom (footer). Frames use the actual `scrollY`/`scrollTop` reached after
   each step, converted with the measured bitmap/CSS ratio (devicePixelRatio).
   Overlapping rows are matched at bitmap resolution, only new rows are copied,
   and the final slice is cropped to the exact remaining bottom rows. The page
   and all temporary styles are restored afterwards.
4. The full-resolution PNG (or the stitched full-page PNG) is stored temporarily
   in `chrome.storage.local` under `nkfyshot.capture.<unique-id>`.
5. A new tab opens at `screenshot.html?id=<unique-id>`.
6. The editor displays the captured bitmap at its natural aspect ratio. Area
   captures wait for a Lightshot-style region selection. Full-page captures skip
   that step entirely: the whole stitched bitmap is already selected and ready
   to annotate, save, copy or upload, with zoom and pan controls for long pages.
   The capture is removed when the tab closes and stale entries are cleaned up
   automatically.

No screenshot/annotation overlay is injected into the captured page, so the
editor stays independent of page content scripts. Only the minimal full-page
scroll helper is injected for scrolling captures.

## Editor workflow

- **Select area** â€” drag anywhere. The captured screen is dimmed with
  `rgba(0, 0, 0, 0.55)`, the crosshair tracks the pointer, and the chosen area
  is fully bright. A live `W Ã— H` badge follows the selection.
- **Adjust** â€” drag the eight edge/corner handles to resize, use the dotted top
  grip (or `Alt`+drag inside) to move, and press `Esc` to close.
- **Annotate** â€” the vertical toolbar is placed collision-free outside the
  crop (preferably right), flipping/shifting inward near viewport edges while
  keeping a 12 px gap from the selection and clear of all resize handles. On
  short crops it is capped above the action bar and scrolls with a slim custom
  scrollbar, so every tool stays reachable. Tools: pen, line, arrow, rectangle, highlighter, translucent mark area, text,
  pixelate/soft blur (`Alt`+drag), color presets + custom color, stroke size
  (2/4/8 px), undo and clear.
- **Act** â€” the bottom toolbar offers **Upload**, **Copy**, **Save** and
  **Close** (X). It is placed below the crop (or above near the bottom edge)
  and is guaranteed never to overlap the annotation toolbar. Both toolbars
  use a crisp dark glass style with a `#FFC107` accent on **Upload**.

| Shortcut | Action |
| --- | --- |
| `Alt+S` | Select Area â†’ capture + open editor |
| `Alt+Shift+S` | Capture Full Page â†’ scroll, stitch + open editor |
| `Esc` | Close the editor tab |
| `Ctrl+Z` | Undo last annotation |
| `P` `L` `A` `R` `H` `M` `T` `B` | Pen, Line, Arrow, Rect, Highlighter, Mark, Text, Blur |
| `Space`+drag / middle-drag | Pan a full-page capture |
| Wheel / trackpad | Scroll a full-page capture |
| `Ctrl`+wheel, `+` / `-` | Zoom a full-page capture |

Full-page captures also expose an **Full page** button in the editor action bar,
which re-captures the original source tab and opens the result in a new editor
tab. Progress is shown in the popup, a Chrome notification, and the editor toast.

## Upload & share

Clicking **Upload** immediately:

1. Renders the cropped, annotated PNG at native resolution.
2. Strips any `data:image/png;base64,` prefix, validates the PNG signature, and
   POSTs it as a clean `image/png` Blob to <https://api.imgbb.com/1/upload>
   with the built-in key. The `https://api.imgbb.com/*` host permission allows
   this request from the MV3 service worker without a CORS preflight.
3. Prefers `data.data.url`, falling back to `data.data.display_url`.
4. Copies the returned link to the clipboard.
5. Opens that link in a new tab using `chrome.tabs.create` (with a guarded
   `window.open` fallback).
6. Shows a clean toast with the clickable link and copy confirmation.

Loading and failure states are handled in the toast. Network issues, API
errors, invalid payloads, and clipboard blocks include the actual error text in
the toast and browser console; clipboard failures still leave the link
clickable so it can be copied manually.

The built-in key lives in [`config.js`](config.js) as `IMGBB.apiKey`. There is
no options page and no API key input UI. Advanced users who want a different
key can edit that one constant before loading the extension.

## Capture and rendering details

- Capture happens before the editor opens, so the screenshot never contains
  dimming, handles or toolbars.
- `fromSurface:false` is tried first, which reads the tab from the renderer and
  works reliably with DevTools docked. The service worker then retries with the
  default surface mode and with the current window as the target, so docked
  DevTools and most `chrome://` pages do not fail the capture.
- Selection coordinates are mapped through the exact on-screen rectangle of
  the captured bitmap. The editor computes `bitmapPixelsPerCssPixel` from that
  rectangle's natural size, so devicePixelRatio, DevTools viewport changes and
  editor window aspect differences cannot introduce an offset or blur.
- The editor passes an exact bitmap-pixel crop plus one stroke scale to the
  service worker. Cropping and annotation are rendered in the service worker
  with `OffscreenCanvas` as a 1:1 pixel copy, then strokes are replayed at
  native device pixels. Copy, Save and Upload all use this same payload.
- Clipboard writes start inside the click handler using a deferred
  `ClipboardItem`, preserving Chrome's transient user activation even while
  rendering or uploading. If image clipboard access is blocked, the PNG is
  saved to Downloads instead. Share-link writes retry with `writeText()` and,
  if still blocked, leave the URL clickable in the toast with the actual
  permission error.

### Full-page scrolling capture

- Chrome's debugger is tried first with native
  `Page.captureScreenshot({ captureBeyondViewport: true })`. When Chrome renders
  the full document in one pass, the PNG is returned directly with no scrolling
  and no stitching at all. The page is scrolled through once first to load lazy
  images, then returned to the top.
- Chrome repeats the top of the page after roughly 16,384 device pixels even
  though the PNG keeps its full height. The native path is limited to a safe
  DPR-scaled height and its output is scanned for a copy of the top rows. Tall
  or repeated pages always use the scrolling stitcher instead, so no section is
  ever duplicated.
- If the debugger is unavailable or ignores that flag, scriptable websites and
  local files use an injected isolated-world helper. Chrome's PDF viewer,
  `file://` tabs without file access, and other document viewers use the same
  helper through CDP, including shadow-root scroll containers. If every
  `captureVisibleTab` variant is blocked on a scriptable page, the capture
  restarts through the debugger, so the old `Chrome could not capture this tab`
  failure no longer stops full-page mode.
- The helper measures `scrollHeight`, forces `scroll-behavior: auto !important`
  on the root and scroller, records the starting scroll position, and returns to
  the top instantly. Sticky and fixed elements stay visible in the first frame,
  then are hidden for the remaining frames so they do not repeat.
- Frames are captured at native device resolution. The actual `scrollY` or
  `scrollTop` reached after each step is multiplied by the measured bitmap/CSS
  ratio (devicePixelRatio), and overlapping rows are matched at bitmap
  resolution to absorb sub-pixel scroll rounding. Only rows not already covered
  are copied into an `OffscreenCanvas`: 1:1 pixels, no scaling, no resampling,
  no gaps, no shifted sections, and no quality loss. The final frame draws only
  the remaining bottom slice; a sub-row measurement remainder is trimmed rather
  than shifting the whole bottom section. Very large pages fail with a clear
  message instead of a silently truncated image.
- Scroll position, `scroll-behavior`, hidden element styles, and debugger
  attachment are restored or released in a `finally` block, including when
  capture fails.
- Browser-internal pages such as `chrome://` still cannot be captured; full-page
  mode reports that clearly. `https://api.imgbb.com/*` remains an explicit host
  permission, and `<all_urls>` is used only so the editor's re-capture button
  can script the original tab.

Chrome itself still decides which surfaces `captureVisibleTab` may capture. If
a tab is blocked, NKfyShot shows a notification rather than throwing a console
error.

## Layout

```text
manifest.json
config.js                       built-in ImgBB key, capture/storage constants
screenshot.html                 dedicated Lightshot-style editor page
editor/
  editor.css                    editor layout, glass toolbars, handles
  editor.js                     selection, annotations, actions, clipboard
shared/
  icons.js                      inline SVG icons
  annotation-engine.js          shared stroke renderer (preview + export)
background/
  service-worker.js             capture, temporary storage, messaging, downloads
  capture.js                    DevTools-safe captureVisibleTab fallback
  fullpage.js                   injected/CDP scroll engine + 1:1 stitching
  cdp-helper.js                 debugger fallback for PDFs/viewer documents
  renderer.js                   native-resolution OffscreenCanvas renderer
  upload.js                     built-in ImgBB uploader, timestamped filenames
icons/
  icon16.png / icon48.png / icon128.png
```

No npm install, no build step, no external libraries, no API setup, and no
screenshot/annotation overlay injection. Full-page mode uses only a temporary
measurement/scroll helper, injected or installed via CDP where needed.
