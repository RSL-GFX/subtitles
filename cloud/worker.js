// SPL Studio Captions: cloud relay (Cloudflare Worker).
// Holds the Groq API key so it never appears in the public site, and only passes on the two calls the site needs.
// Setup: Cloudflare dashboard > Workers & Pages > Create > Worker > paste this file > Deploy,
// then Settings > Variables and Secrets > add a Secret named GROQ_API_KEY with the Groq key.
const ORIGINS = ['https://rsl-gfx.github.io'];
const TEAM_HASH = '5492dcdcf24546ce707e4c6e370ab4a0736d0defa0cbbf6f66798e57a309c6a1'; // same team password as the site
const STT_MODELS = ['whisper-large-v3', 'whisper-large-v3-turbo'];
const CHAT_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];

export default {
  async fetch(req, env) {
    const origin = req.headers.get('origin') || '';
    const okOrigin = ORIGINS.includes(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin);
    const cors = {
      'access-control-allow-origin': okOrigin ? origin : ORIGINS[0],
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-team',
      'access-control-expose-headers': 'retry-after',
      'access-control-max-age': '86400', vary: 'origin'
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const no = (s, m) => new Response(JSON.stringify({ error: { message: m } }), { status: s, headers: { ...cors, 'content-type': 'application/json' } });
    if (!okOrigin) return no(403, 'Not allowed');
    if (req.headers.get('x-team') !== TEAM_HASH) return no(401, 'Wrong team password');
    if (!env.GROQ_API_KEY) return no(500, 'The cloud key is not set up yet');
    const path = new URL(req.url).pathname;
    let url, body, type;
    if (path === '/stt' && req.method === 'POST') {
      const form = await req.formData();
      if (!STT_MODELS.includes(form.get('model'))) return no(400, 'Model not allowed');
      url = 'https://api.groq.com/openai/v1/audio/transcriptions'; body = form;
    } else if (path === '/chat' && req.method === 'POST') {
      const j = await req.json();
      if (!CHAT_MODELS.includes(j.model)) return no(400, 'Model not allowed');
      j.stream = false;
      url = 'https://api.groq.com/openai/v1/chat/completions'; body = JSON.stringify(j); type = 'application/json';
    } else return no(404, 'Not found');
    const r = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + env.GROQ_API_KEY, ...(type ? { 'content-type': type } : {}) }, body });
    const h = { ...cors, 'content-type': r.headers.get('content-type') || 'application/json' };
    const ra = r.headers.get('retry-after'); if (ra) h['retry-after'] = ra;
    return new Response(r.body, { status: r.status, headers: h });
  }
};
