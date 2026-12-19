// Voice detector (Silero VAD) on the CPU: finds exactly when people start and stop talking.
import * as ort from './vendor/ort/ort.wasm.bundle.min.mjs';
ort.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;

self.onmessage = async ({ data }) => {
  try {
    const s = await ort.InferenceSession.create(new URL('../assets/models/silero_vad.onnx', import.meta.url).href, { executionProviders: ['wasm'] });
    const a = data.audio, N = 512, probs = new Float32Array(Math.floor(a.length / N));
    let h = new ort.Tensor('float32', new Float32Array(128), [2, 1, 64]), c = new ort.Tensor('float32', new Float32Array(128), [2, 1, 64]);
    for (let k = 0; k < probs.length; k++) {
      const r = await s.run({ x: new ort.Tensor('float32', a.slice(k * N, k * N + N), [1, N]), h, c });
      probs[k] = r.prob.data[0]; h = r.new_h; c = r.new_c;
      if (k % 500 === 0) postMessage({ type: 'progress', done: k / probs.length });
    }
    postMessage({ type: 'done', probs }, [probs.buffer]);
  } catch (e) { postMessage({ type: 'error', message: String(e && e.message || e) }); }
};
