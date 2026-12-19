// Pure logic shared by the page (and tested in Node): words -> cues -> timing -> SRT/TXT.

// ---------- cleaning Whisper output ----------
// words: [{text, start, end}] in seconds. Removes empty tokens, fixes broken times,
// and collapses Whisper's repetition loops ("Ahh Ahh Ahh ...", a phrase repeated 5x).
export function cleanWords(words) {
  let w = words
    .map(x => ({ text: String(x.text || '').trim(), start: +x.start, end: +x.end }))
    .filter(x => x.text && isFinite(x.start));
  for (let i = 0; i < w.length; i++) {
    if (!isFinite(w[i].end) || w[i].end < w[i].start) w[i].end = w[i].start + 0.3;
    if (w[i].end - w[i].start > 3) w[i].end = w[i].start + 1.0; // stretched word = silence glued to it
  }
  const norm = t => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  // collapse repeated n-grams (n = 1..6) that occur 3+ times in a row, keep 1 copy
  for (let n = 1; n <= 6; n++) {
    const out = [];
    let i = 0;
    while (i < w.length) {
      let reps = 1;
      const key = k => w.slice(k, k + n).map(x => norm(x.text)).join(' ');
      const k0 = key(i);
      if (k0 && i + n <= w.length) {
        while (i + (reps + 1) * n <= w.length && key(i + reps * n) === k0) reps++;
      }
      if (reps >= 3) { out.push(...w.slice(i, i + n)); i += reps * n; }
      else { out.push(w[i]); i++; }
    }
    w = out;
  }
  // ensure monotonic
  for (let i = 1; i < w.length; i++) {
    if (w[i].start < w[i - 1].start) w[i].start = w[i - 1].start;
    if (w[i].end < w[i].start) w[i].end = w[i].start + 0.2;
  }
  return w;
}

// ---------- grouping words into short source lines ----------
// 1) cut at sentence ends and pauses; 2) split long sentences at the most natural point
// (comma, conjunction, pause), keeping halves balanced; 3) merge tiny fragments.
const CONJ = new Set(['and','but','because','so','that','if','when','which','who','or','then','after','before','while','where','like','to','for','with','و','لكن','لأن','ثم','عندما','e','mas','porque','que','pero','ve','ama','çünkü','et','mais','parce','und','aber','weil']);
export function groupWords(words, opt = {}) {
  const maxChars = opt.maxSrcChars ?? 46;
  const maxDur = opt.maxDur ?? 5.5;
  const pause = opt.pause ?? 0.55;
  const L = arr => arr.reduce((n, w) => n + w.text.length + 1, -1);
  const lower = t => t.toLowerCase().replace(/[^\p{L}]/gu, '');
  // 1. phrases
  const phrases = []; let cur = [];
  for (const w of words) {
    if (cur.length) {
      const p = cur[cur.length - 1];
      if (w.start - p.end > pause || /[.!?؟…]["')\]]*$/.test(p.text)) { phrases.push(cur); cur = []; }
    }
    cur.push(w);
  }
  if (cur.length) phrases.push(cur);
  // 2. split long phrases
  const out = [];
  const split = ph => {
    const len = L(ph), dur = ph[ph.length - 1].end - ph[0].start;
    if ((len <= maxChars && dur <= maxDur) || ph.length < 2) { out.push(ph); return; }
    let best = 1, bestS = -Infinity;
    for (let k = 1; k < ph.length; k++) {
      const left = L(ph.slice(0, k)), right = len - left - 1;
      let sc = -Math.abs(left - right) / len * 6;                 // balance
      if (/[,،;:]["')\]]*$/.test(ph[k - 1].text)) sc += 4;       // after a comma
      if (CONJ.has(lower(ph[k].text))) sc += 2;                  // before a conjunction
      sc += Math.min(1, Math.max(0, ph[k].start - ph[k - 1].end)) * 5; // at a pause
      if (k === 1 || k === ph.length - 1) sc -= 3;               // no one-word halves
      if (CONJ.has(lower(ph[k - 1].text))) sc -= 2;              // don't end a line on "and"
      if (sc > bestS) { bestS = sc; best = k; }
    }
    split(ph.slice(0, best)); split(ph.slice(best));
  };
  phrases.forEach(split);
  // 3. merge tiny fragments ("you know,", "Yeah") into a touching neighbour when it fits
  const merged = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last && (L(c) < 14 || L(last) < 14) && c[0].start - last[last.length - 1].end < 0.35 &&
        L(last) + 1 + L(c) <= maxChars * 1.15 && c[c.length - 1].end - last[0].start <= maxDur + 1 &&
        !/[.!?؟]["')\]]*$/.test(last[last.length - 1].text)) last.push(...c);
    else merged.push([...c]);
  }
  return merged.map((c, i) => ({
    id: i,
    start: c[0].start,
    end: c[c.length - 1].end,
    src: c.map(x => x.text).join(' ').replace(/\s+([,.!?؟،])/g, '$1').trim(),
    en: '', ar: ''
  }));
}

// ---------- display timing ----------
// start = when speech starts; stays `hold` s after speech ends; small gaps get closed so
// lines don't blink; never overlaps; minimum on-screen time where room allows.
export function retime(cues, opt = {}) {
  const hold = opt.hold ?? 0.5, minDur = opt.minDur ?? 1.2, closeGap = opt.closeGap ?? 0.8, lead = opt.lead ?? 0.05;
  const has = x => ['ar', 'en', 'text'].some(k => String(x[k] ?? '').trim());
  const c = cues.filter(x => has(x) || opt.keepEmpty).map(x => ({ ...x }));
  for (const x of c) x.start = Math.max(0, x.start - lead);
  for (let i = 0; i < c.length; i++) {
    const next = i + 1 < c.length ? c[i + 1].start : Infinity;
    let end = Math.max(c[i].end + hold, c[i].start + minDur);
    if (next - end < closeGap) end = next - 0.04;
    end = Math.min(end, next - 0.04, c[i].start + 8);
    if (end < c[i].start + 0.4) end = c[i].start + 0.4;
    c[i].showEnd = end;
    if (i + 1 < c.length && c[i + 1].start < end + 0.04) c[i + 1].start = end + 0.04;
  }
  return c;
}

// ---------- formats ----------
export function tc(sec, sep = ',') {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, r = ms % 1000;
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(r, 3)}`;
}
export function toSRT(cues, field = 'ar') {
  cues = cues.filter(c => oneLine(c[field]));
  return '\uFEFF' + cues.map((c, i) =>
    `${i + 1}\r\n${tc(c.start)} --> ${tc(c.showEnd ?? c.end)}\r\n${oneLine(c[field])}\r\n`).join('\r\n');
}
export function toTXT(cues, field = 'ar', withTimes = false) {
  cues = cues.filter(c => oneLine(c[field]));
  return '\uFEFF' + cues.map(c => (withTimes ? `[${tc(c.start, '.').slice(0, 8)}] ` : '') + oneLine(c[field])).join('\r\n') + '\r\n';
}
export const oneLine = s => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

export function parseSRT(text) {
  const out = [];
  const blocks = text.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n{2,}/);
  const t = s => { const m = s.match(/(\d+):(\d+):(\d+)[,.](\d+)/); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000 : NaN; };
  for (const b of blocks) {
    const lines = b.split('\n').filter(Boolean);
    const k = lines.findIndex(l => l.includes('-->'));
    if (k < 0) continue;
    const [a, z] = lines[k].split('-->');
    out.push({ id: out.length, start: t(a), end: t(z), showEnd: t(z), src: lines.slice(k + 1).join(' '), en: '', ar: '' });
  }
  return out;
}

// ---------- translation prompt + parsing ----------
export function glossaryLines(g) {
  return String(g || '').split(/\n/).map(l => l.trim()).filter(l => /=|→|:/.test(l));
}
export function buildPrompt(batch, ctx, opt) {
  const max = opt.maxChars ?? 42;
  const gloss = glossaryLines(opt.glossary);
  const sys = [
    `You are a professional subtitle translator for the Saudi Pro League's content team. The speech can be in any language (English, Arabic, Turkish, Portuguese, Spanish, French, etc.).`,
    `For each line give two subtitles: "en" (natural English) and "ar" (Modern Standard Arabic, الفصحى, fluent and natural, not word-for-word).`,
    `Rules:`,
    `- Each subtitle is ONE short line: at most ${max} characters in each language. Shorten wording if needed but keep the full meaning.`,
    `- Lines are consecutive speech (often an interviewer and a player). Translate in context and fix obvious speech-recognition mistakes.`,
    `- If the speech is already English, "en" is the cleaned-up original. If the speech is Arabic, "ar" is exactly what was said inside parentheses, e.g. (والله برد), and "en" is its translation.`,
    `- Singing: en "♪ (singing) ♪", ar "♪ (يغني) ♪". Pure filler (uh, hmm, ahh) or unintelligible: both empty strings.`,
    `- Club and place names in standard spelling: Al-Ahli=الأهلي, Al-Ittihad=الاتحاد, Al-Hilal=الهلال, Al-Nassr=النصر, Jeddah=جدة, Riyadh=الرياض.`,
    gloss.length ? `- Always spell these names exactly as given: ${gloss.join('; ')}.` : '',
    `Reply with JSON only: {"t":[{"i":<number>,"en":"...","ar":"..."}, ...]} with one entry per input line, same i values.`
  ].filter(Boolean).join('\n');
  const prev = ctx.length ? 'Previous lines for context (already done, do not output them):\n' + ctx.map(c => `- ${c.src}  =>  ${c.en} | ${c.ar}`).join('\n') + '\n\n' : '';
  const user = prev + 'Lines:\n' + JSON.stringify(batch.map(c => ({ i: c.id, s: c.src })));
  return { sys, user };
}
export function parseReply(txt) {
  let s = String(txt).replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  const map = new Map();
  try {
    const j = JSON.parse(s);
    const arr = Array.isArray(j) ? j : (j.t || j.lines || j.translations || []);
    for (const x of arr) if (x && x.i !== undefined) map.set(+x.i, { en: oneLine(x.en ?? ''), ar: oneLine(x.ar ?? '') });
  } catch (e) {
    for (const m of s.matchAll(/\{[^{}]*?"i"\s*:\s*(\d+)[^{}]*\}/g)) {
      try { const x = JSON.parse(m[0]); map.set(+x.i, { en: oneLine(x.en ?? ''), ar: oneLine(x.ar ?? '') }); } catch (_) {}
    }
  }
  return map;
}
