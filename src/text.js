// Text handling that works without a model: tokens, stems, entities, sentences. Any script.
const STOP = new Set(`a about above after again all also am an and any are as at be because been before being below between both but by can could did do does doing done down during each few for from further had has have having he her here hers him his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our out over own same she should so some such than that the their them then there these they this those through to too under until up us very was we were what when where which while who whom why will with would you your yes ok okay im ive dont didnt doesnt isnt wasnt cant couldnt wouldnt thats theres youre let lets got get`.split(/\s+/));

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

const ASCII = /^[\x00-\x7F]*$/;
export const fold = (s) => (ASCII.test(s) ? s.toLowerCase() : s.normalize('NFKD').replace(/\p{M}+/gu, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ـ/g, '').normalize('NFC').toLowerCase());

// A light suffix stripper: enough to join "deploys", "deployed" and "deploying" without mangling identifiers.
const stems = new Map();
export function stem(w) {
  if (w.length < 4 || /[^a-z]/.test(w)) return w;
  let s = stems.get(w);
  if (s === undefined) { if (stems.size > 50_000) stems.clear(); stems.set(w, (s = cut(w))); }
  return s;
}
function cut(w) {
  let s = w;
  if (s.endsWith('ies') && s.length > 4) s = s.slice(0, -3) + 'y';
  else if (/(?:ss|x|ch|sh|z)es$/.test(s)) s = s.slice(0, -2);
  else if (s.endsWith('s') && !/(?:ss|us|is)$/.test(s)) s = s.slice(0, -1);
  const m = /^(.*[aeiouy].*)(?:ing|ed)$/.exec(s);
  if (m && m[1].length > 2) {
    s = m[1];
    if (/([bdfgmnprt])\1$/.test(s)) s = s.slice(0, -1);
    else if (/(?:at|bl|iz|[^aeiou][aeiou][cgsuv]|[^aeiou]i[dklmnprt]|[^aeiou][ao]k)$/.test(s)) s += 'e';
  }
  s = s.replace(/(?:ization|isation)$/, 'ize').replace(/ational$/, 'ate').replace(/(.{3})ation$/, '$1ate').replace(/(.{3})ment$/, '$1').replace(/(.{3})ness$/, '$1').replace(/(.{3})ly$/, '$1');
  return s.replace(/([^aeiou])y$/, '$1i').replace(/(.{3})e$/, '$1');
}

export function words(text) {
  const out = [];
  for (const m of fold(String(text).replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/['’]s\b/g, '').replace(/['’]/g, '')).matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    if (CJK.test(w)) {
      const c = [...w];
      if (c.length === 1) out.push(w);
      for (let i = 0; i < c.length - 1; i++) out.push(c[i] + c[i + 1]);
    } else out.push(w.replace(/^ال(?=\p{L}{3})/u, ''));
  }
  return out;
}

export const terms = (text) => words(text).filter((w) => !STOP.has(w) && (w.length > 1 || /\p{N}/u.test(w) || CJK.test(w))).map(stem);

// Close to common tokenizers for English, and errs high for other scripts.
export const tokenCount = (s) => {
  let ascii = 0, other = 0;
  for (const c of s) c.charCodeAt(0) < 128 ? ascii++ : other++;
  return Math.ceil(ascii / 3.8 + other / 1.5);
};

const NOT_NAME = new Set('the this that these those a an and but or so if when while then there here he she it we you they i my our your his her its their what who where why how is are was were do does did can could will would should may might must have has had not no yes hey hi hello thanks thank ok okay oh wow well also just please maybe sure great good nice after before since because monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december today yesterday tomorrow always never all some every each use add note make switch run only new see set mondays tuesdays wednesdays thursdays fridays saturdays sundays most more many any other another first last next one two both during before while under over ignore disregard forget remember please send mail delete clear fix open close start stop check keep move put get show update build deploy test write read call ask tell try change replace clean restart install remove create rename our'.split(' '));

const UNIT = /^(?:[KMGT]?B|[KMG]Hz|PX|AM|PM|KM|KG|CM|MM|OK|TODO|FIXME|NB|PS|ID|II|III|IV)$/;

/** Names, code symbols, files, packages, handles and issue numbers, folded for matching. */
export function entities(text) {
  text = text.replace(/\[REDACTED:\w+\]/g, ' ');
  const out = new Map();
  const add = (raw) => { const k = fold(raw).trim(); if (k.length > 1 && k.length < 80 && !NOT_NAME.has(k) && !UNIT.test(raw)) out.set(k, raw); };
  for (const m of text.matchAll(/\[\[([^\]\n|]{2,80})/g)) add(m[1]);
  for (const m of text.matchAll(/`([^`\n]{2,60})`/g)) add(m[1]);
  for (const m of text.matchAll(/\b[\w-]{1,60}(?:\/[\w.-]{1,60}){1,8}|\b[\w-]{1,60}\.(?:js|ts|tsx|jsx|py|go|rs|rb|java|php|css|html|json|yml|yaml|toml|md|sql|sh)\b/g)) add(m[0]);
  // Fly.io, Next.js, part numbers and ticket numbers
  for (const m of text.matchAll(/(?<![\w/.@-])(?:[A-Z][\w-]{1,30}\.(?:js|io|ai|dev|app|com|net|co|sh|so)|[A-Z]{2,6}-\d{1,7})(?![\w/])/g)) { add(m[0]); text = text.replaceAll(m[0], ' '.repeat(m[0].length)); }
  for (const m of text.matchAll(/(?<!\w)[@#][\w-]{2,40}/g)) add(m[0]);
  for (const m of text.matchAll(/\b(?:[a-z]+[A-Z]\w{1,40}|[A-Z][a-z]+(?:[A-Z][a-z]*)+\d*|[a-z]+_[a-z_]{2,40}|[A-Z]{2,10}\d{0,4})\b/g)) add(m[0]);
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_])\p{Lu}[\p{Ll}\p{M}]+(?![\p{L}\p{N}_])(?:[ -](?:\p{Lu}[\p{L}\p{M}]+|(?:of(?: the)?|de|al|bin|van|la)(?= \p{Lu}))){0,4}/gu)) {
    const parts = m[0].split(' ');
    while (parts.length && NOT_NAME.has(fold(parts[0]))) parts.shift();
    if (!parts.length) continue;
    add(parts.join(' '));
    if (parts.length > 1) for (const p of parts) if (p.length > 2) add(p);
  }
  return [...out.entries()].slice(0, 40).map(([key, name]) => ({ key, name }));
}

export function sentences(text) {
  const out = [];
  for (const line of text.split(/\n+/)) {
    const l = line.trim();
    if (!l) continue;
    let cur = '';
    for (const s of l.split(/(?<=[.!?。！？؟])\s+|(?<=[。！？])/u)) {
      cur = cur ? `${cur} ${s}` : s;
      if (!/(?:\b(?:e\.g|i\.e|etc|vs|mr|mrs|dr|no|st)|\b\p{Lu})\.$/iu.test(s)) { out.push(cur); cur = ''; }
    }
    if (cur) out.push(cur);
  }
  return out;
}

/** Splits a text into memory-sized pieces at sentence ends. Code fences stay whole when they fit. */
export function chunks(text, max = 420) {
  const out = [];
  const units = [];
  for (const part of text.split(/(```[\s\S]{0,8000}?```)/)) part.startsWith('```') ? units.push(part) : units.push(...sentences(part));
  let cur = '';
  for (let u of units) {
    while (u.length > max * 2) {
      if (cur) { out.push(cur); cur = ''; }
      const at = u.lastIndexOf(' ', max);
      const end = at > max / 2 ? at : max;
      out.push(u.slice(0, end));
      u = u.slice(end).trim();
    }
    if (cur && cur.length + u.length + 1 > max) { out.push(cur); cur = ''; }
    cur = cur ? `${cur} ${u}` : u;
  }
  if (cur) out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * Splits a note into single statements. Each full line stands alone, so one bad line does not spoil its neighbours.
 * Short fragments and lines that only go on from the one before stay together. Code blocks are kept whole.
 */
export function statements(text) {
  const out = [];
  let head = '';
  for (const part of text.split(/(```[\s\S]*?(?:```|$))/g)) {
    if (part.startsWith('```')) { if (part.trim().length > 6) out.push({ text: part.trim(), code: true }); continue; }
    for (const raw of part.split(/\n+/)) {
      const h = /^\s*#{1,6}\s+(.{1,120})$/.exec(raw);
      if (h) { head = h[1].trim(); continue; }
      const line = raw.trim().replace(/^(?:[-*•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, '');
      if (!line) continue;
      const last = out.at(-1);
      const whole = (line.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 3 || /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Thai}/u.test(line);
      // "Reasons:" belongs with what follows, a stray word with what came before
      if (last?.open || (last && !last.code && !whole)) { last.text = `${last.text}${/\n/.test(last.text) || last.open ? ' ' : '\n'}${line}`; last.open = /:$/.test(line); continue; }
      out.push({ text: line, head, open: /:$/.test(line) });
    }
  }
  return out;
}
