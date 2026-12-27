# Captions cloud AI: setup (trial from 27 Dec 2026)

The site sends only the sound of a video to Groq (speech-to-text: whisper-large-v3; translation: openai/gpt-oss-120b,
falling back to gpt-oss-20b when the big one's daily allowance is used). The Groq key lives in a small Cloudflare
Worker (`worker.js`), never in this public repository or the page.

1. Groq: sign up at console.groq.com (free plan, no card) > API Keys > Create API Key. Optional but recommended:
   Settings > Data Controls > turn on Zero Data Retention.
2. Cloudflare: sign up (free) > Workers & Pages > Create > Create Worker > name it `spl-captions` > Deploy >
   Edit code > replace everything with `worker.js` > Deploy.
3. In the Worker: Settings > Variables and Secrets > Add > type Secret, name `GROQ_API_KEY`, value = the Groq key > Deploy.
4. Copy the Worker address (https://spl-captions.<name>.workers.dev) and put it in index.html:
   `<meta name="spl-cloud" content="https://spl-captions.<name>.workers.dev">` (and bump spl-build).

If the team password changes, update TEAM_HASH in the Worker to the new `rsl-pass` hash.

## Going back to the on-laptop workflow
- Everyone: empty the `spl-cloud` meta (the site falls back to the graphics card automatically), or restore the
  `on-device` branch (the last on-laptop version, 27 Dec 2026).
- One browser only: run `localStorage.setItem('spl-engine','local')` in the console.
