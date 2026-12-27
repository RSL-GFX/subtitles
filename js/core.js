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
  const out = []; let sid = 0;
  const split = ph => {
    const len = L(ph), dur = ph[ph.length - 1].end - ph[0].start;
    if ((len <= maxChars && dur <= maxDur) || ph.length < 2) { ph.sid = sid; out.push(ph); return; }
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
  phrases.forEach((ph, k) => {
    split(ph);
    const nx = phrases[k + 1];
    if (/[.!?؟…]["')\]]*$/.test(ph[ph.length - 1].text) || !nx || nx[0].start - ph[ph.length - 1].end > 1.5) sid++;
  });
  // 3. merge tiny fragments ("you know,", "Yeah") into a touching neighbour when it fits
  const merged = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last && (L(c) < 14 || L(last) < 14) && c[0].start - last[last.length - 1].end < 0.35 &&
        L(last) + 1 + L(c) <= maxChars * 1.15 && c[c.length - 1].end - last[0].start <= maxDur + 1 &&
        !/[.!?؟]["')\]]*$/.test(last[last.length - 1].text)) last.push(...c);
    else { const m = [...c]; m.sid = c.sid; merged.push(m); }
  }
  return merged.map((c, i) => ({
    id: i,
    start: c[0].start,
    end: c[c.length - 1].end,
    src: c.map(x => x.text).join(' ').replace(/\s+([,.!?؟،])/g, '$1').trim(),
    sid: c.sid,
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
  // lines timed by hand (mStart/mEnd = on-screen times) keep exactly those times; automatic lines fit around them
  const man = x => x.mStart != null && x.mEnd != null;
  for (const x of c) {
    if (man(x)) { x.start = x.mStart; x.end = Math.max(x.mStart + 0.3, Math.min(x.mEnd, x.mEnd - Math.min(hold, (x.mEnd - x.mStart) / 3))); }
    else x.start = Math.max(0, x.start - lead);
  }
  for (let i = 0; i < c.length; i++) {
    const nx = c[i + 1], next = nx ? nx.start : Infinity;
    let end;
    if (man(c[i])) {
      end = c[i].mEnd;
      if (nx && man(nx) && end > next - 0.04) end = Math.max(c[i].start + 0.2, next - 0.04);
    } else {
      end = Math.max(c[i].end + hold, c[i].start + minDur);
      if (next - end < closeGap) end = next - 0.04;
      end = Math.min(end, next - 0.04, c[i].start + 8);
      if (end < c[i].start + 0.4) end = nx && man(nx) ? Math.max(c[i].start + 0.1, next - 0.04) : c[i].start + 0.4;
    }
    c[i].showEnd = end;
    if (nx && !man(nx) && nx.start < end + 0.04) nx.start = end + 0.04;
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
export const mostlyArabic = t => { t = String(t || '').replace(/\s/g, ''); return t.length > 0 && t.replace(/[^\u0600-\u06FF]/g, '').length / t.length > 0.5; };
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
    const src = lines.slice(k + 1).join(' ');
    const sid = out.length ? out[out.length - 1].sid + (/[.!?؟…]["')\]]*$/.test(out[out.length - 1].src) ? 1 : 0) : 0;
    out.push({ id: out.length, start: t(a), end: t(z), showEnd: t(z), src, sid, en: '', ar: '' });
  }
  return out;
}

// ---------- translation prompt + parsing ----------
export function glossaryLines(g) {
  return String(g || '').split(/\n/).map(l => l.trim()).filter(l => /=|→|:/.test(l));
}
// Sentence units: consecutive cues with the same sid form one sentence, translated as a whole.
export function units(cues, single = false) {
  const u = [];
  for (const c of cues) {
    const last = u[u.length - 1];
    if (!single && last && c.sid !== undefined && last.sid === c.sid && last.cues.length < 4) last.cues.push(c);
    else u.push({ sid: c.sid, cues: [c] });
  }
  u.forEach((x, i) => { x.i = i; x.s = x.cues.map(c => c.src).join(' '); x.n = x.cues.length; });
  return u;
}
// Only the caption language is generated (opt.target 'ar' or 'en'); the other side is the transcript itself.
// Writing one language instead of two halves the text the translator has to produce.
export function buildPrompt(batch, ctx, opt) {
  const max = opt.maxChars ?? 42;
  const T = opt.target === 'en' ? 'en' : 'ar';
  const gloss = glossaryLines(opt.glossary);
  const lang = T === 'en' ? 'natural English' : 'natural Modern Standard Arabic, الفصحى';
  const sys = [
    `You are an expert subtitle translator for the Saudi Pro League's content team (football interviews, behind-the-scenes, press conferences). Speech may be in any language.`,
    `Each input item is one spoken sentence "s" and a number of subtitle lines "n". Each item is one on-screen caption; lines around it are given for context. Translate the WHOLE item into ${lang} ("${T}"), then split it into exactly n lines that read naturally in order. Each line must be at most ${max} characters.`,
    `Quality rules:`,
    `- Translate the meaning like a professional, never word-for-word. Use the surrounding sentences to understand context and to fix speech-recognition mistakes (e.g. "Ahlifans" = Al-Ahli fans).`,
    `- Speech recognition often mishears Saudi names. Fix them from context: "Cedda", "Jedda", "Jeda" = Jeddah (جدة); "Ali Kihal", "Alithihad", "Itti had", "Al-Ittihad Ishi" = Al-Ittihad (الاتحاد); "Alley", "Ahly", "Ali fans" = Al-Ahli (الأهلي); "Hilary", "Hilal" = Al-Hilal (الهلال); "Naser", "Nasr" = Al-Nassr (النصر).`,
    T === 'ar' ? `- Many players speak broken English. Translate what they MEAN into correct, natural Arabic, never word-for-word: "I know him everything" = أعرف عنه كل شيء; "what he want to do, what he do" = ما يريد فعله وما يفعله; "until we can" = قدر ما نستطيع.` : '',
    T === 'ar' ? `- Fan chants and songs contain player names: write the names properly, e.g. "Ibanezo de Miral" / "Ibañez e Demiral" = «إيبانيز وديميرال».` : `- Fan chants and songs contain player and club names: write the names properly in English.`,
    `- Drop spoken fillers: "you know", "like", "I mean", "uh", "so" at the start.${T === 'ar' ? ' Never translate "you know" as تعرف.' : ''}`,
    T === 'ar' ? `- Football Arabic: retire = يعتزل/الاعتزال, loan = إعارة, fans = الجماهير, derby = الديربي (never الداربي), coach = المدرب, teammates = زملائي, shirt = قميص, signing = صفقة/التعاقد, pitch = أرضية الملعب, league = الدوري.` : '',
    `- Clubs and places: Al-Ahli=الأهلي, Ahlawi=أهلاوي, Al-Ittihad=الاتحاد, Al-Hilal=الهلال, Hilali=هلالي, Al-Nassr=النصر, derby=الديربي, Jeddah=جدة, Riyadh=الرياض, Dammam=الدمام.`,
    gloss.length ? `- Always spell these names exactly: ${gloss.join('; ')}.` : '',
    opt.arabicVideo ? `- This video is in Arabic (Saudi dialect possible). Speech recognition errors are common: understand what was meant, then write a natural English translation of the meaning.` : '',
    T === 'ar' ? `- If a sentence was spoken in Arabic, write exactly what was said, inside parentheses, e.g. ["(والله برد)"].` : '',
    `- Singing: ${T === 'ar' ? '["♪ (يغني) ♪"]' : '["♪ (singing) ♪"]'}. Only filler sounds or unintelligible: empty strings.`,
    T === 'ar'
      ? `Example input: [{"i":7,"n":2,"s":"Well, you said similar Ahlifans and Turkish fans, very similar."},{"i":8,"n":1,"s":"You want to retire early?"}]\nExample output: {"t":[{"i":7,"ar":["قلتَ إن جماهير الأهلي والجماهير التركية","متشابهة جدًا"]},{"i":8,"ar":["هل تريد أن تعتزل مبكرًا؟"]}]}`
      : `Example input: [{"i":7,"n":2,"s":"والله جماهير الاتحاد ما لها مثيل في الدوري"},{"i":8,"n":1,"s":"نبي نفوز بالديربي"}]\nExample output: {"t":[{"i":7,"en":["Honestly, Al-Ittihad fans","are unmatched in the league"]},{"i":8,"en":["We want to win the derby"]}]}`,
    `Reply with JSON only, one entry per input item, same i values, "${T}" arrays of exactly n lines.`
  ].filter(Boolean).join('\n');
  const prev = ctx.length ? 'Earlier in the conversation (already translated, for context only):\n' + ctx.map(u => `- ${u.s} => ${u.cues.map(c => c[T]).join(' ')}`).join('\n') + '\n\n' : '';
  const note = opt.note ? '\nEditor\'s correction to follow for these lines: ' + opt.note + '\n' : '';
  const next = opt.next && opt.next.length ? '\nWhat is said next (context only, do not translate): ' + opt.next.map(u => u.s).join(' ') + '\n' : '';
  const user = prev + 'Translate:\n' + JSON.stringify(batch.map(u => ({ i: u.i, n: u.n, s: u.s }))) + next + note;
  return { sys, user };
}
// Fit a translation into exactly n lines: use the model's lines when the count matches, else re-split by words.
export function fitLines(lines, n) {
  let arr = (Array.isArray(lines) ? lines : [lines]).map(oneLine).filter(x => x !== '');
  if (arr.length === n) return arr;
  const words = arr.join(' ').split(' ').filter(Boolean);
  if (!words.length) return Array(n).fill('');
  if (n === 1) return [words.join(' ')];
  const out = []; let k = 0;
  for (let j = 0; j < n; j++) {
    const take = Math.round((words.length - k) / (n - j));
    out.push(words.slice(k, k + take).join(' ')); k += take;
  }
  return out;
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
    for (const x of arr) if (x && x.i !== undefined) map.set(+x.i, { en: x.en ?? '', ar: x.ar ?? '' });
  } catch (e) {
    for (const m of s.matchAll(/\{[^{}]*?"i"\s*:\s*(\d+)[^{}]*\}/g)) {
      try { const x = JSON.parse(m[0]); map.set(+x.i, { en: x.en ?? '', ar: x.ar ?? '' }); } catch (_) {}
    }
  }
  return map;
}

// ---------- chat corrections ----------
// Simple patterns handled without the AI: "A = B", "A -> B", "بدل A ب B", "replace A with B".
export function quickOps(msg) {
  const m = String(msg).trim();
  let r = m.match(/^(?:replace|change)\s+["“]?(.+?)["”]?\s+(?:with|to)\s+["“]?(.+?)["”]?$/i)
    || m.match(/^(?:بدل|غير|استبدل)\s+["“]?(.+?)["”]?\s+(?:ب|بـ|إلى|الى|لـ)\s*["“]?(.+?)["”]?$/)
    || m.match(/^["“]?([^=→>]+?)["”]?\s*(?:=|→|->|=>)\s*["“]?(.+?)["”]?$/);
  if (!r) return null;
  return { ops: [{ type: 'replace', find: r[1].trim(), replace: r[2].trim(), lang: 'both' }] };
}
// Lines the message is probably about: mentioned line numbers, lines containing its words, and the focused line.
export function relevantLines(cues, msg, focus = -1) {
  const pick = new Set();
  for (const m of String(msg).matchAll(/(?:line|سطر|السطر|رقم|#)\s*(\d+)/gi)) pick.add(+m[1] - 1);
  const toks = String(msg).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length > 2);
  cues.forEach((c, i) => {
    const hay = (c.src + ' ' + c.en + ' ' + c.ar).toLowerCase();
    if (toks.some(t => hay.includes(t))) pick.add(i);
  });
  if (focus >= 0) for (let k = focus - 1; k <= focus + 1; k++) pick.add(k);
  return [...pick].filter(i => i >= 0 && i < cues.length).sort((a, b) => a - b).slice(0, 14);
}
export function buildEditPrompt(cues, msg, idx) {
  const sys = [
    `You turn a video editor's correction request about subtitles into JSON edit operations. The request may be in Arabic or English.`,
    `Operations:`,
    `- {"type":"replace","find":"...","replace":"...","lang":"ar"|"en"|"both"}: change a word or name everywhere (use for name spellings).`,
    `- {"type":"set","line":N,"ar":"...","en":"..."}: rewrite line N (1-based, as shown). Include only the fields to change.`,
    `- {"type":"retranslate","lines":[N,...],"note":"..."}: translate these lines again, following the note.`,
    `- {"type":"shift","seconds":0.3}: move all captions later (positive) or earlier (negative).`,
    `- {"type":"delete","lines":[N,...]}: remove lines.`,
    `Prefer "replace" for names and recurring words. Keep Arabic as Modern Standard Arabic.`,
    `Reply JSON only: {"ops":[...],"reply":"one short sentence confirming what you changed, in the user's language"}`
  ].join('\n');
  const lines = idx.map(i => `${i + 1}. [${cues[i].src}] EN: ${cues[i].en} | AR: ${cues[i].ar}`).join('\n');
  return { sys, user: `Relevant subtitle lines:\n${lines || '(none matched)'}\n\nRequest: ${msg}` };
}
export function parseOps(txt) {
  let s = String(txt).replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { const j = JSON.parse(s); return { ops: Array.isArray(j.ops) ? j.ops : [], reply: j.reply || '' }; } catch (e) { return { ops: [], reply: '' }; }
}
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Applies ops in place. Returns {changed, retranslate:[{lines, note}]} - retranslation is done by the caller.
export function applyOps(cues, ops) {
  let changed = 0; const retr = [];
  for (const op of ops || []) {
    if (op.type === 'replace' && op.find) {
      const re = new RegExp(escRe(String(op.find)), /[a-z]/i.test(op.find) ? 'gi' : 'g');
      for (const c of cues) for (const k of (op.lang === 'ar' ? ['ar'] : op.lang === 'en' ? ['en'] : ['ar', 'en'])) {
        const v = c[k].replace(re, op.replace ?? ''); if (v !== c[k]) { c[k] = v; changed++; }
      }
    } else if (op.type === 'set' && cues[op.line - 1]) {
      const c = cues[op.line - 1];
      if (typeof op.ar === 'string' && op.ar !== c.ar) { c.ar = oneLine(op.ar); changed++; }
      if (typeof op.en === 'string' && op.en !== c.en) { c.en = oneLine(op.en); changed++; }
    } else if (op.type === 'shift' && isFinite(op.seconds)) {
      for (const c of cues) { c.start = Math.max(0, c.start + +op.seconds); c.end = Math.max(c.start + 0.2, c.end + +op.seconds); if (c.mStart != null) { c.mStart = Math.max(0, c.mStart + +op.seconds); c.mEnd = Math.max(c.mStart + 0.2, c.mEnd + +op.seconds); } }
      changed += cues.length;
    } else if (op.type === 'delete' && Array.isArray(op.lines)) {
      const del = new Set(op.lines.map(n => n - 1));
      for (let i = cues.length - 1; i >= 0; i--) if (del.has(i)) { cues.splice(i, 1); changed++; }
    } else if (op.type === 'retranslate' && Array.isArray(op.lines)) {
      retr.push({ lines: op.lines.map(n => n - 1).filter(i => cues[i]), note: op.note || '' });
    }
  }
  return { changed, retranslate: retr };
}

// ---------- exact timing from a voice detector ----------
// probs: speech probability per frame (Silero VAD, 512 samples @16 kHz = 32 ms).
export function speechSegments(probs, frame = 0.032, o = {}) {
  const on = o.on ?? 0.5, off = o.off ?? 0.35, minSil = o.minSil ?? 0.25, minSp = o.minSp ?? 0.12;
  const segs = []; let cur = null, sil = 0;
  probs.forEach((p, k) => {
    const t = k * frame;
    if (!cur) { if (p >= on) { cur = [t, t + frame]; sil = 0; } }
    else if (p >= off) { cur[1] = t + frame; sil = 0; }
    else { sil += frame; if (sil >= minSil) { if (cur[1] - cur[0] >= minSp) segs.push(cur); cur = null; } }
  });
  if (cur) segs.push(cur);
  return segs.map(([s, e]) => ({ s: +s.toFixed(3), e: +e.toFixed(3) }));
}
// Move each line's start/end onto real speech boundaries. The speech model's word times can drift ~1 s;
// the voice detector knows exactly when someone starts and stops talking.
export function snapToSpeech(cues, segs) {
  if (!segs || !segs.length) return cues;
  const out = cues.map(c => ({ ...c }));
  for (let i = 0; i < out.length; i++) {
    const c = out[i], prevEnd = i ? out[i - 1].end : 0, next = out[i + 1];
    const continues = i && cues[i].start - cues[i - 1].end < 0.15; // same breath as the previous line
    // start: a speech onset shortly before/after the guessed start, not before the previous line ended
    const lo = Math.max(prevEnd - 0.05, c.start - 1.3), hi = c.start + 0.45;
    const onsets = segs.filter(g => g.s >= lo && g.s <= hi);
    if (continues) c.start = Math.max(c.start, prevEnd);
    else if (onsets.length) c.start = onsets.reduce((a, g) => Math.abs(g.s - c.start) < Math.abs(a.s - c.start) ? g : a).s;
    else { const g = segs.find(g => g.s <= c.start && g.e >= c.start); if (!g) { const n = segs.find(g => g.s > c.start && g.s - c.start < 0.3); if (n) c.start = n.s; } }
    // end: a speech offset near the guessed end, before the next line's (guessed) start
    const lim = next ? next.start + 0.25 : Infinity;
    const offs = segs.filter(g => g.e >= Math.max(c.start + 0.3, c.end - 1.0) && g.e <= Math.min(lim, c.end + 1.0));
    if (offs.length) c.end = offs.reduce((a, g) => Math.abs(g.e - c.end) < Math.abs(a.e - c.end) ? g : a).e;
    if (c.end < c.start + 0.3) c.end = c.start + 0.3;
  }
  return out;
}

// ---------- words on screen (1-5) for burned-in captions ----------
// Splits each caption into balanced chunks of at most n words, timed across the spoken part of the line.
export function chunkCues(cues, field, n) {
  if (!n || n >= 99) return cues;
  const out = [];
  for (const c of cues) {
    const words = oneLine(c[field]).split(' ').filter(Boolean);
    if (words.length <= n) { out.push(c); continue; }
    const k = Math.ceil(words.length / n), groups = [];
    let i = 0;
    for (let g = 0; g < k; g++) { const take = Math.round((words.length - i) / (k - g)); groups.push(words.slice(i, i + take).join(' ')); i += take; }
    const showEnd = c.showEnd ?? c.end, speechEnd = Math.max(c.start + 0.4 * k, Math.min(c.end, showEnd));
    const total = groups.reduce((a, g) => a + g.length + 2, 0);
    let t = c.start;
    groups.forEach((g, j) => {
      const s = t; t += (speechEnd - c.start) * (g.length + 2) / total;
      const last = j === groups.length - 1;
      out.push({ ...c, id: c.id + '_' + j, [field]: g, start: s, end: last ? c.end : t, showEnd: last ? showEnd : t - 0.02 });
    });
  }
  return out;
}
