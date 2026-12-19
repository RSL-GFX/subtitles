// Burned-in captions: one renderer used for both the live preview and the exported MP4.
export const FONTS = {
  black: { name: 'Lama Black Condensed', file: 'assets/fonts/LamaSans-BlackCondensed.otf', label: 'Black Condensed' },
  xbold: { name: 'Lama ExtraBold Expanded', file: 'assets/fonts/LamaSans-ExtraBoldExpanded.otf', label: 'ExtraBold Expanded' },
  medium: { name: 'Lama Medium Condensed', file: 'assets/fonts/LamaSans-MediumCondensed.otf', label: 'Medium Condensed' },
};
let fontsReady = null;
export function loadFonts() {
  if (!fontsReady) fontsReady = Promise.all(Object.values(FONTS).map(async f => {
    const ff = new FontFace(f.name, `url(${f.file})`); await ff.load(); document.fonts.add(ff);
  }));
  return fontsReady;
}

export const DEFAULT_STYLE = { font: 'black', size: 6.2, pos: 78, look: 'shadow', color: '#ffffff', lang: 'ar' };

const isAr = t => /[\u0600-\u06FF]/.test(t);

// size = % of the frame's short side; pos = % from top for the line's centre.
// Always ONE line: if the text is too wide, the font shrinks until it fits (down to 55%).
export function drawCaption(ctx, W, H, text, st) {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  if (!text) return;
  const f = FONTS[st.font] || FONTS.black;
  const base = Math.min(W, H) * st.size / 100;
  const maxW = W * 0.9;
  let px = base;
  ctx.font = `${px}px "${f.name}"`;
  let w = ctx.measureText(text).width;
  if (w > maxW) { px = Math.max(base * 0.55, px * maxW / w); ctx.font = `${px}px "${f.name}"`; w = ctx.measureText(text).width; }
  const x = W / 2, y = H * st.pos / 100;
  ctx.direction = isAr(text) ? 'rtl' : 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  if (st.look === 'box') {
    const padX = px * 0.45, padY = px * 0.28, h = px * 1.35;
    ctx.fillStyle = 'rgba(0,0,0,0.78)';
    roundRect(ctx, x - w / 2 - padX, y - h / 2 - padY / 2, w + padX * 2, h + padY, px * 0.22);
    ctx.fill();
  } else if (st.look === 'outline') {
    ctx.strokeStyle = 'rgba(0,0,0,0.95)'; ctx.lineWidth = px * 0.16;
    ctx.strokeText(text, x, y);
  } else {
    ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = px * 0.35; ctx.shadowOffsetY = px * 0.06;
  }
  ctx.fillStyle = st.color || '#fff';
  ctx.fillText(text, x, y);
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

export function cueAt(cues, t) {
  // cues are retimed: start/showEnd
  let lo = 0, hi = cues.length - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (cues[m].start > t) hi = m - 1; else lo = m + 1; }
  const c = cues[hi];
  return c && t <= c.showEnd ? c : null;
}

// Re-encode the video with captions drawn on every frame. Audio is copied as-is.
export async function exportVideo(file, cues, st, onProgress) {
  await loadFonts();
  const MB = await import('./vendor/mediabunny.min.mjs');
  const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
  const target = new MB.BufferTarget();
  const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  let canvas = null, ctx = null;
  const conv = await MB.Conversion.init({
    input, output,
    video: {
      forceTranscode: true, codec: 'avc', bitrate: MB.QUALITY_HIGH,
      process: sample => {
        const W = sample.displayWidth, H = sample.displayHeight;
        if (!canvas || canvas.width !== W || canvas.height !== H) { canvas = new OffscreenCanvas(W, H); ctx = canvas.getContext('2d'); }
        ctx.clearRect(0, 0, W, H);
        sample.draw(ctx, 0, 0, W, H);
        const c = cueAt(cues, sample.timestamp);
        if (c) drawCaption(ctx, W, H, c[st.lang], st);
        return canvas;
      }
    }
  });
  if (!conv.isValid) throw new Error('This video format cannot be converted in the browser: ' + conv.discardedTracks.map(d => d.reason).join(', '));
  conv.onProgress = p => onProgress && onProgress(p);
  await conv.execute();
  return new Blob([target.buffer], { type: 'video/mp4' });
}
