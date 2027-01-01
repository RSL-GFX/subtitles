# SPL Studio: project notes (handoff)

Read this first in any new chat about SPL Studio, GFX or Captions.

## Sites (GitHub Pages, org `RSL-GFX`)
| Site | URL | Repo | Main file |
|---|---|---|---|
| **SPL Studio** home (two cards: GFX, Captions) | https://rsl-gfx.github.io | `RSL-GFX/rsl-gfx.github.io` | `index.html` |
| **GFX** (match graphics) | https://rsl-gfx.github.io/gfx.html | `RSL-GFX/rsl-gfx.github.io` | `gfx.html` (moved from index.html; data in `data/`, auto-updated by a GitHub Action every 10 min: rebase before pushing) |
| **Captions** | https://rsl-gfx.github.io/subtitles/ | `RSL-GFX/subtitles` | `index.html`, `js/` |

- All three share one team password gate (SHA-256 hash in `<meta name="rsl-pass">`, stored in localStorage `rsl-pass`).
- Naming: big brand **SPL Studio**; tools are **GFX** and **Captions** (each shows "← SPL Studio" link). No club names in generic UI copy.
- Fonts: Lama Sans only (Arabic too). Arabic-capable files: `LamaSans-Medium.otf`, `Light`, `MediumCondensed`, `BlackCondensed`, `ExtraBoldExpanded`, `BlackExpanded`.
- Captions page self-reloads when a newer build exists (`<meta name="spl-build">` + `?v=` on JS). Bump the build number on every push.

## Captions: CLOUD TRIAL (27 Dec 2026 to ~27 Jan 2027)
The owner chose to move all Captions AI to the cloud for one month. Speech-to-text and translation go to Groq through a Cloudflare Worker relay (`cloud/worker.js`, setup in `cloud/SETUP.md`); the relay address goes in `<meta name="spl-cloud">` (live: https://spl-captions.spl-studio.workers.dev, Cloudflare account of the owner, Groq ZDR on). While that meta is empty the site uses the on-laptop pipeline below. The last on-laptop version is the `on-device` branch. Cloud mode: no WebGPU needed, video never leaves the computer (only 16 kHz WAV sound, in pieces of up to 10 min), free-plan 429s are waited out automatically or reported, gpt-oss-120b falls back to gpt-oss-20b when its daily limit is used up.

## Captions: how it works (on-laptop mode) (all on the user's computer, nothing uploaded; user decided NO cloud)
Chrome/Edge with WebGPU required (Safari reloads the tab from memory pressure; phones not supported).
1. Decode audio 16 kHz mono.
2. **Voice detector** (`js/vad-worker.js`, Silero VAD + bundled onnxruntime-web in `js/vendor/ort/`, CPU) → exact speech segments.
3. **Speech-to-text** (`js/asr-worker.js`, Whisper large-v3-turbo timestamped via transformers.js 4.3.2, WebGPU). transformers.js silently defaults to English if no language is given, so we **detect language per 30 s window** ourselves (`detectLang`).
4. `core.js`: `cleanWords` → `groupWords` (short: ≤40 chars, ≤4 s, complete phrases) → `snapToSpeech` (moves line start/end onto VAD boundaries; Whisper word times drift up to ~1 s) → `retime` (hold 0.5 s after speech, close gaps < 0.8 s, no overlaps).
5. Translation with WebLLM (only the caption language is generated; the original-language side is the transcript itself, which halves the translator's output). Models load ONE AT A TIME (27 Dec: parallel loading + page-open warm-up were removed after teammate reports of failures; laptops with shared GPU memory can't hold both). The speech model is freed before the translator loads; the translator stays loaded between videos. The timeline wave reuses the run's decoded audio (no second decode). Each step shows how long it took.
   Translation with WebLLM (Qwen3.5 9B / 4B / 2B auto-picked by memory, steps down if loading fails). Prompt in `core.js` `buildPrompt`: football terms, Saudi name mishearings, broken-English-by-meaning, chant names. Short videos: one caption per item with context.
6. Caption language is automatic: Arabic speech → English captions; otherwise Arabic captions.
7. Burn-in export with mediabunny (`js/captions.js`, vendored): **house style = Lama Sans Medium, white, on a 70% black rounded box, always one line** (shrinks to fit). Per-format defaults: 9:16 size 4.6% of width at 72% height; 4:5 4.4% at 79%; 16:9 1.75% at 88%. Users can only change language, size and position (+ reset). No final full stop.
8. Chat ("Fix it in chat"): plain-language corrections → JSON ops (replace/set/retranslate/shift/delete), with Undo. Name fixes saved to a hidden glossary.
9d. Pinned player (27→1 Jan): `#player` (video + timeline + edit box) is moved by `placePlayer()` to the top of `<main>` on phones or the top of the right column on computers, so it stays pinned for the whole page; solid background + `#pin-cover` like GFX; ⤡ button makes the video smaller.
9c. Mini timeline under the video (`TL` in index.html): caption blocks over the sound wave (decoded from the file, peak per 10 ms), red playhead, drag block = move, drag edge = start/end (sets mStart/mEnd via `clampTiming`), click = jump, − / + zoom (whole video, 120/60/30/15/8 s; videos over 90 s open at 30 s and follow the playhead).
9b. Timing per line: clicking a line in the manual list jumps the preview there and shows Move (±0.1 s, Shift ±0.5 s), Start here / End here (playhead), Play line and Auto. Hand timing is stored as `mStart`/`mEnd` (on-screen seconds) on the cue; `retime` keeps those exactly and fits automatic lines around them.
9a. With a video/audio attached there is NO line list: the timeline is the list, and `#list` (moved inside the sticky `.player`, under the timeline) shows only the caption clicked on the timeline (text boxes, Play line, Auto (when hand-timed) and delete; timing is changed only on the timeline). Without media (SRT only) `#list` shows every line.
9. (older) Manual editing list is behind the "✎ Edit lines manually" toggle (closed by default).

Tabs: **Short video** (first, default: captions on video) and **Long video** (audio → AR/EN SRT + TXT).

## Test results (19 Dec 2026, on the owner's Mac in Chrome)
- `Reels05.mp4` (English, 9:16, Demiral): Arabic captions good; timing on speech onsets. Approved direction.
- `DNA_Ittihad.mp4` (Arabic, 4:5): now detected as Arabic → English captions; understandable but rough on chants/commentary. Owner said Arabic→English can be edited manually.
- Debug: raw words in localStorage `spl-debug-words`; project in `spl-project`.

## Open items / ideas
- Test on a real ThinkPad in Chrome (auto model choice is untested there).
- Arabic→English quality on noisy Saudi-dialect audio.
- Long-video tab: apply the same VAD snapping (already used) and re-check.
