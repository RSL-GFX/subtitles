# SPL Captions

Drop audio or video → English + Arabic (MSA) subtitles as SRT/TXT, ready for Premiere.

Everything runs in the browser (Chrome/Edge with WebGPU): nothing is uploaded.
- Speech: Whisper large-v3-turbo with word timestamps (transformers.js, WebGPU)
- Translation: Qwen3.5 (9B or 4B) via WebLLM, with a names glossary
- Timing: each line starts on its first word and holds ~0.5 s after speech ends

Next: burn captions into short videos.
