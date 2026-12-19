// Speech-to-text in the browser: Whisper large-v3-turbo (word timestamps) on WebGPU via transformers.js.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/+esm';

env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL = 'onnx-community/whisper-large-v3-turbo_timestamped';
let asr = null;

async function load(fp16) {
  if (asr) return asr;
  try { return await loadWith(fp16 ? 'fp16' : 'q4'); }
  catch (e) { if (!fp16) throw e; asr = null; return await loadWith('q4'); } // weaker graphics: smaller speech model
}
async function loadWith(enc) {
  const files = new Map();
  asr = await pipeline('automatic-speech-recognition', MODEL, {
    device: 'webgpu',
    dtype: { encoder_model: enc, decoder_model_merged: 'q4' },
    progress_callback: p => {
      if (p.status === 'progress' && p.total) {
        files.set(p.file, [p.loaded, p.total]);
        let l = 0, t = 0; for (const [a, b] of files.values()) { l += a; t += b; }
        postMessage({ type: 'load', loaded: l, total: t });
      }
    }
  });
  return asr;
}

self.onmessage = async ({ data }) => {
  if (data.type !== 'run') return;
  try {
    const p = await load(data.fp16);
    postMessage({ type: 'ready' });
    const audio = data.audio; // Float32Array, 16 kHz mono
    const SR = 16000, WIN = 30 * SR;
    // Process in 30 s windows cut at quiet points, so progress is visible and timestamps stay exact.
    const cuts = quietCuts(audio, SR, WIN);
    const words = [];
    for (let k = 0; k < cuts.length - 1; k++) {
      const a = cuts[k], b = cuts[k + 1];
      const slice = audio.subarray(a, b);
      if (rms(slice) < 0.003) { postMessage({ type: 'progress', done: b / audio.length }); continue; }
      const opts = { return_timestamps: 'word', task: 'transcribe' };
      if (data.language && data.language !== 'auto') opts.language = data.language;
      const out = await p(slice, opts);
      const off = a / SR;
      for (const c of out.chunks || []) {
        const [s, e] = c.timestamp || [];
        if (s == null) continue;
        words.push({ text: c.text, start: off + s, end: off + (e ?? s + 0.3) });
      }
      postMessage({ type: 'progress', done: b / audio.length, words: words.length, text: out.text });
    }
    postMessage({ type: 'done', words });
  } catch (e) {
    postMessage({ type: 'error', message: String(e && e.message || e) });
  }
};

function rms(x) { let s = 0; for (let i = 0; i < x.length; i += 4) s += x[i] * x[i]; return Math.sqrt(s / (x.length / 4)); }

// Window boundaries near every 28 s, moved to the quietest 50 ms spot in the last 6 s of each window.
function quietCuts(a, SR, WIN) {
  const cuts = [0], hop = Math.floor(SR * 0.05);
  let pos = 0;
  while (pos + WIN < a.length) {
    const lo = pos + WIN - 6 * SR, hi = pos + WIN - hop;
    let best = hi, bestE = Infinity;
    for (let i = lo; i < hi; i += hop) {
      let e = 0; for (let j = i; j < i + hop; j += 2) e += a[j] * a[j];
      if (e < bestE) { bestE = e; best = i + (hop >> 1); }
    }
    cuts.push(best); pos = best;
  }
  cuts.push(a.length);
  return cuts;
}
