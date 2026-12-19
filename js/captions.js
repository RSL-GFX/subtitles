// Burned-in captions: one renderer used for both the live preview and the exported MP4.
export const FONTS = {
  medium: { name: 'Lama Sans Medium Cap', file: 'assets/fonts/LamaSans-Medium.otf', label: 'Lama Sans Medium' },
};
let fontsReady = null;
export function loadFonts() {
  if (!fontsReady) fontsReady = Promise.all(Object.values(FONTS).map(async f => {
    const ff = new FontFace(f.name, `url(${f.file})`); await ff.load(); document.fonts.add(ff);
  }));
  return fontsReady;
}

export const DEFAULT_STYLE = { font: 'medium', look: 'box', color: '#ffffff', lang: 'ar', scale: 1, shift: 0 };
// House defaults per frame shape: size = % of frame width, pos = % from top (line centre).
export function formatDefaults(W, H) {
  const r = H / W;
  if (r >= 1.5) return { name: '9:16', size: 4.6, pos: 72 };   // vertical reels / stories
  if (r >= 1.05) return { name: '4:5', size: 4.4, pos: 79 };   // feed posts
  if (r >= 0.9) return { name: '1:1', size: 4.2, pos: 82 };
  return { name: '16:9', size: 1.75, pos: 88 };                  // landscape
}

const isAr = t => /[\u0600-\u06FF]/.test(t);

// size = % of the frame's short side; pos = % from top for the line's centre.
// Always ONE line: if the text is too wide, the font shrinks until it fits (down to 55%).
export function drawCaption(ctx, W, H, text, st) {
  text = String(text || '').replace(/\s+/g, ' ').trim().replace(/(?<![.…])[.۔]$/, ''); // no full stop at the end of a caption
  if (!text) return;
  const f = FONTS.medium; // house style: always Lama Sans Medium
  const d = formatDefaults(W, H);
  const base = W * d.size / 100 * (st.scale || 1);
  const maxW = W * 0.86;
  let px = base;
  ctx.font = `${px}px "${f.name}"`;
  let w = ctx.measureText(text).width;
  if (w > maxW) { px = Math.max(base * 0.55, px * maxW / w); ctx.font = `${px}px "${f.name}"`; w = ctx.measureText(text).width; }
  const x = W / 2, y = H * Math.min(95, Math.max(5, d.pos + (st.shift || 0))) / 100;
  ctx.direction = isAr(text) ? 'rtl' : 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  if (st.look === 'outline') {
    ctx.strokeStyle = '#000'; ctx.lineWidth = px * 0.16; ctx.strokeText(text, x, y);
  } else if (st.look !== 'plain') {
    // default house style: black box (70%) with rounded corners
    const padX = px * 0.6, h = px * 1.6;
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    roundRect(ctx, x - w / 2 - padX, y - h / 2, w + padX * 2, h, h * 0.32);
    ctx.fill();
  }
  ctx.fillStyle = st.color || '#fff';
  ctx.fillText(text, x, y);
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
