/**
 * One rendering engine, used by both the live preview canvas (content script)
 * and the native-resolution export canvas (OffscreenCanvas in the service worker).
 *
 * Strokes are stored in CSS pixels relative to the selection's top-left.
 * `scale` converts those coordinates to bitmap pixels (devicePixelRatio).
 */
(function () {
  function surface(width, height) {
    const w = Math.max(1, Math.ceil(width));
    const h = Math.max(1, Math.ceil(height));
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }

  function tracePoints(ctx, points, k) {
    if (!points.length) return;
    const first = points[0];
    ctx.moveTo(first.x * k, first.y * k);
    if (points.length === 1) {
      ctx.lineTo(first.x * k + 0.01, first.y * k + 0.01);
      return;
    }
    for (let i = 1; i < points.length - 1; i += 1) {
      const mx = ((points[i].x + points[i + 1].x) / 2) * k;
      const my = ((points[i].y + points[i + 1].y) / 2) * k;
      ctx.quadraticCurveTo(points[i].x * k, points[i].y * k, mx, my);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x * k, last.y * k);
  }

  function drawStroke(ctx, stroke, scale = 1) {
    if (!ctx || !stroke) return;
    const k = Number(scale) > 0 ? Number(scale) : 1;
    const color = stroke.color || '#FFC107';
    const width = (Number(stroke.width) || 3) * k;
    const points = Array.isArray(stroke.points) ? stroke.points : [];

    ctx.save();
    try {
      switch (stroke.tool) {
        case 'pen':
        case 'highlighter': {
          if (!points.length) break;
          const highlight = stroke.tool === 'highlighter';
          ctx.strokeStyle = color;
          ctx.lineWidth = highlight ? width * 3 : width;
          ctx.lineJoin = 'round';
          ctx.lineCap = highlight ? 'butt' : 'round';
          if (highlight) ctx.globalAlpha = 0.36;
          ctx.beginPath();
          tracePoints(ctx, points, k);
          ctx.stroke();
          break;
        }

        case 'line':
        case 'arrow': {
          if (!points.length) break;
          const a = points[0];
          const b = points[points.length - 1];
          const x1 = a.x * k;
          const y1 = a.y * k;
          const x2 = b.x * k;
          const y2 = b.y * k;
          ctx.strokeStyle = color;
          ctx.fillStyle = color;
          ctx.lineWidth = width;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2 + 0.01, y2 + 0.01);
          ctx.stroke();
          if (stroke.tool === 'arrow') {
            const angle = Math.atan2(y2 - y1, x2 - x1);
            const head = Math.max(10 * k, width * 3.6);
            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - head * Math.cos(angle - 0.42), y2 - head * Math.sin(angle - 0.42));
            ctx.lineTo(x2 - head * Math.cos(angle + 0.42), y2 - head * Math.sin(angle + 0.42));
            ctx.closePath();
            ctx.fill();
          }
          break;
        }

        case 'rect': {
          if (!points.length) break;
          const a = points[0];
          const b = points[points.length - 1];
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.lineJoin = 'round';
          ctx.strokeRect(
            Math.min(a.x, b.x) * k,
            Math.min(a.y, b.y) * k,
            Math.max(1, Math.abs(b.x - a.x) * k),
            Math.max(1, Math.abs(b.y - a.y) * k)
          );
          break;
        }

        case 'mark': {
          if (!points.length) break;
          const a = points[0];
          const b = points[points.length - 1];
          const x = Math.min(a.x, b.x) * k;
          const y = Math.min(a.y, b.y) * k;
          const w = Math.max(1, Math.abs(b.x - a.x) * k);
          const h = Math.max(1, Math.abs(b.y - a.y) * k);
          const radius = Math.min(7 * k, w / 2, h / 2);
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, radius);
          else ctx.rect(x, y, w, h);
          ctx.globalAlpha = 0.24;
          ctx.fillStyle = color;
          ctx.fill();
          ctx.globalAlpha = 0.92;
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(1, width * 0.45);
          ctx.stroke();
          break;
        }

        case 'text': {
          const size = (Number(stroke.size) || 16) * k;
          ctx.font = `600 ${size}px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
          ctx.textBaseline = 'top';
          ctx.fillStyle = color;
          ctx.shadowColor = 'rgba(0, 0, 0, 0.62)';
          ctx.shadowBlur = 3 * k;
          ctx.shadowOffsetY = 1 * k;
          const lines = String(stroke.text ?? '').split(/\r?\n/);
          lines.forEach((line, index) => {
            ctx.fillText(line, stroke.x * k, stroke.y * k + index * size * 1.28);
          });
          break;
        }

        case 'blur': {
          const x = stroke.x * k;
          const y = stroke.y * k;
          const w = stroke.w * k;
          const h = stroke.h * k;
          if (w < 1 || h < 1) break;

          const cw = ctx.canvas.width;
          const ch = ctx.canvas.height;
          const sx = Math.max(0, Math.floor(x));
          const sy = Math.max(0, Math.floor(y));
          const sw = Math.min(cw - sx, Math.ceil(x + w - sx));
          const sh = Math.min(ch - sy, Math.ceil(y + h - sy));
          if (sw <= 0 || sh <= 0) break;

          ctx.save();
          ctx.beginPath();
          ctx.rect(x, y, w, h);
          ctx.clip();

          if (stroke.mode === 'soft') {
            const tmp = surface(sw, sh);
            tmp.getContext('2d').drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
            ctx.filter = `blur(${Math.max(2, 5 * k)}px)`;
            ctx.drawImage(tmp, 0, 0, sw, sh, x, y, w, h);
          } else {
            const block = Math.max(6, 10 * k);
            const tw = Math.max(1, Math.ceil(sw / block));
            const th = Math.max(1, Math.ceil(sh / block));
            const tmp = surface(tw, th);
            const tctx = tmp.getContext('2d');
            tctx.imageSmoothingEnabled = true;
            tctx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, tw, th);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(tmp, 0, 0, tw, th, x, y, w, h);
          }
          ctx.restore();
          break;
        }

        default:
          break;
      }
    } finally {
      ctx.restore();
    }
  }

  function renderAll(ctx, strokes, scale = 1) {
    if (!ctx || !Array.isArray(strokes)) return;
    for (const stroke of strokes) drawStroke(ctx, stroke, scale);
  }

  globalThis.NKfyShotEngine = { drawStroke, renderAll, surface };
})();
