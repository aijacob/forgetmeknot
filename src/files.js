// Turns files into text. Written from scratch with size limits everywhere, because a document is a classic way in.
// Images, audio and video need a model you set up; everything else is read right here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { randomId } from './crypto.js';

const MAX_FILE = 200 << 20, MAX_PART = 60 << 20, MAX_TOTAL = 120 << 20, MAX_TEXT = 10_000_000;
export const TEXT = ['.txt', '.md', '.markdown', '.mdx', '.rst', '.org', '.adoc', '.log', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.xml', '.csv', '.tsv', '.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.rb', '.java', '.kt', '.swift', '.c', '.h', '.cpp', '.cs', '.php', '.sql', '.sh', '.css', '.scss', '.vue', '.svelte', '.ini', '.conf', '.srt', '.vtt'];
export const IMAGE = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
export const AUDIO = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus'];
export const VIDEO = ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v'];
export const READABLE = [...TEXT, '.html', '.htm', '.pdf', '.docx', '.pptx', '.xlsx', '.epub', '.odt', ...IMAGE, ...AUDIO, ...VIDEO];

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', copy: '(c)', bull: '-' };
const chr = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
export const unescapeXml = (s) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (m, d, x, n) => (d ? chr(+d) : x ? chr(parseInt(x, 16)) : ENT[n.toLowerCase()] ?? m));

// ---- zip (docx, pptx, xlsx, epub, odt) ----
export function unzip(b) {
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (b.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('this file is damaged or not what its name says');
  const n = b.readUInt16LE(e + 10);
  let p = b.readUInt32LE(e + 16), total = 0;
  const files = new Map();
  if (n > 20_000) throw new Error('too many parts in this file');
  for (let i = 0; i < n && p + 46 <= b.length; i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) break;
    const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    files.set(name, () => {
      if (at + 30 > b.length) throw new Error('this file is damaged');
      const s = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
      const raw = b.subarray(s, s + size);
      let out;
      try { out = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: MAX_PART }) : null; } catch (x) { throw new Error(x.code === 'ERR_BUFFER_TOO_LARGE' ? 'a part of this file unpacks to far more than it should' : 'this file is damaged'); }
      if (!out) throw new Error('this file uses a kind of compression that is not supported');
      total += out.length;
      if (total > MAX_TOTAL) throw new Error('this file unpacks to far more than it should');
      return out.toString('utf8');
    });
  }
  return files;
}
const order = (a, b) => (+/(\d+)\.\w+$/.exec(a)?.[1] || 0) - (+/(\d+)\.\w+$/.exec(b)?.[1] || 0);

function docx(b) {
  const z = unzip(b), x = z.get('word/document.xml')?.();
  if (!x) throw new Error('this is not a Word document');
  const out = [];
  for (const p of x.split(/<\/w:p>/)) {
    const h = /<w:pStyle w:val="(?:Heading|Title)(\d?)"/i.exec(p);
    const t = unescapeXml(p.replace(/<w:del [\s\S]*?<\/w:del>/g, '').replace(/<w:(?:tab|br)\b[^>]*>/g, ' ').replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '').replace(/<[^>]+>/g, '')).trim();
    if (t) out.push(h ? `\n${'#'.repeat(Math.min(+h[1] || 1, 6))} ${t}` : t);
  }
  return out.join('\n');
}
function pptx(b) {
  const z = unzip(b);
  const slides = [...z.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort(order);
  if (!slides.length) throw new Error('this is not a PowerPoint file');
  const text = (x) => x.split(/<\/a:p>/).map((p) => unescapeXml([...p.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('')).trim()).filter(Boolean);
  return slides.map((s, i) => { const n = z.get(s.replace('slides/slide', 'notesSlides/notesSlide'))?.(); const notes = n ? text(n).filter((t) => !/^\d+$/.test(t)) : []; return `\n# Slide ${i + 1}\n${text(z.get(s)()).join('\n')}${notes.length ? `\nNotes: ${notes.join(' ')}` : ''}`; }).join('\n');
}
function xlsx(b) {
  const z = unzip(b);
  const shared = [...(z.get('xl/sharedStrings.xml')?.() ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unescapeXml([...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((t) => t[1]).join('')));
  const names = [...(z.get('xl/workbook.xml')?.() ?? '').matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => unescapeXml(m[1]));
  const sheets = [...z.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort(order);
  if (!sheets.length) throw new Error('this is not an Excel file');
  const out = [];
  sheets.forEach((s, i) => {
    out.push(`\n# ${names[i] ?? `Sheet ${i + 1}`}`);
    let head = null, n = 0;
    for (const r of z.get(s)().matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (++n > 20_000) { out.push('[more rows left out]'); break; }
      const cells = [...r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => { const v = /<v>([^<]*)<\/v>/.exec(c[2] ?? '')?.[1]; return /t="s"/.test(c[1]) ? shared[+v] ?? '' : /t="inlineStr"/.test(c[1]) ? unescapeXml((c[2] ?? '').replace(/<[^>]+>/g, '')) : unescapeXml(v ?? ''); });
      if (!cells.some(Boolean)) continue;
      // Each row carries its column names, so a single row still makes sense when it is found on its own.
      if (!head && cells.filter(Boolean).length > 1 && cells.every((c) => !c || Number.isNaN(+c))) { head = cells; out.push(cells.join(', ')); continue; }
      out.push(head ? `${cells.map((c, k) => (c ? `${head[k] || `column ${k + 1}`}: ${c}` : '')).filter(Boolean).join(', ')}.` : cells.join(', '));
    }
  });
  return out.join('\n');
}
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
const DROP = new Set('script style noscript svg template iframe head title object select textarea button canvas'.split(' '));
const BREAK = new Set('p div section article table ul ol dl dt dd blockquote pre figure header footer main aside nav form tr'.split(' '));
// Text hidden from people is the usual place to hide orders for an agent.
const HIDDEN = /\shidden(?=[\s=>]|$)|\saria-hidden\s*=\s*["']?true|\sstyle\s*=\s*(?:"[^"]*|'[^']*)(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d]*[1-9])|opacity\s*:\s*0(?![.\d]*[1-9]))/i;
/** The text a person would see. Reads the page once from start to end, so its size is the only thing that costs time. */
export function html(x) {
  const out = [];
  let i = 0, skip = null, depth = 0;
  while (i < x.length) {
    const lt = x.indexOf('<', i);
    if (!skip) out.push(x.slice(i, lt < 0 ? undefined : lt));
    if (lt < 0) break;
    if (x.startsWith('<!--', lt)) { const e = x.indexOf('-->', lt + 4); if (e < 0) break; i = e + 3; continue; }
    const m = /^<(\/?)([a-z][a-z0-9-]{0,30})(?=[\s/>])/i.exec(x.slice(lt, lt + 40));
    if (!m) { if (x[lt + 1] === '!' || x[lt + 1] === '?') { const e = x.indexOf('>', lt); if (e < 0) break; i = e + 1; continue; } if (!skip) out.push('<'); i = lt + 1; continue; }
    // the end of the tag, minding quotes
    let e = lt + m[0].length, q = '';
    for (; e < x.length; e++) { const c = x[e]; if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; }
    const name = m[2].toLowerCase(), close = m[1] === '/', attrs = close ? '' : x.slice(lt + m[0].length, Math.min(e, lt + 4000));
    i = e + 1;
    if (skip) { if (name === skip && !VOID.has(name)) { depth += close ? -1 : x[e - 1] === '/' ? 0 : 1; if (depth <= 0) skip = null; } continue; }
    if (!close && !VOID.has(name) && x[e - 1] !== '/' && (DROP.has(name) || HIDDEN.test(attrs))) { skip = name; depth = 1; if (name === 'script' || name === 'style') { const end = x.slice(i).search(name === 'script' ? /<\/script/i : /<\/style/i); if (end < 0) break; i += end; } continue; }
    if (/^h[1-6]$/.test(name)) out.push(close ? '\n' : `\n\n${'#'.repeat(+name[1])} `);
    else if (name === 'li') out.push(close ? '' : '\n- ');
    else if (name === 'br') out.push('\n');
    else if (name === 'td' || name === 'th') out.push(close ? ' | ' : '');
    else if (BREAK.has(name)) out.push('\n');
  }
  return unescapeXml(out.join('')).replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function epub(b) {
  const z = unzip(b);
  const opf = [...z.keys()].find((k) => k.endsWith('.opf'));
  if (!opf) throw new Error('this is not an EPUB book');
  const x = z.get(opf)(), dir = path.posix.dirname(opf);
  const items = new Map([...x.matchAll(/<item\b[^>]*>/g)].map((m) => [/\bid="([^"]*)"/.exec(m[0])?.[1], /\bhref="([^"]*)"/.exec(m[0])?.[1]]));
  return [...x.matchAll(/<itemref\b[^>]*idref="([^"]*)"/g)].map((m) => items.get(m[1])).filter(Boolean).map((h) => { const f = z.get(path.posix.join(dir, decodeURIComponent(h))); return f ? html(f()) : ''; }).filter(Boolean).join('\n\n');
}
const odt = (b) => { const x = unzip(b).get('content.xml')?.(); if (!x) throw new Error('this is not an OpenDocument file'); return unescapeXml(x.replace(/<text:h\b[^>]*>/g, '\n\n# ').replace(/<\/text:(?:p|h)>/g, '\n').replace(/<[^>]+>/g, '')).trim(); };

function a85(s) {
  const out = [];
  let g = [];
  for (const c of s.replace(/^\s*<~|~>[\s\S]*$|\s/g, '')) {
    if (c === 'z' && !g.length) { out.push(0, 0, 0, 0); continue; }
    g.push(c.charCodeAt(0) - 33);
    if (g.length === 5) { const n = g.reduce((a, x) => a * 85 + x, 0); out.push((n / 16777216) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255); g = []; }
  }
  if (g.length > 1) { const k = g.length; while (g.length < 5) g.push(84); const n = g.reduce((a, x) => a * 85 + x, 0); out.push(...[(n / 16777216) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].slice(0, k - 1)); }
  return Buffer.from(out);
}
// PDFs store Arabic and Hebrew as shapes in the order they are drawn. Turn each such line back into reading order.
function readingOrder(line) {
  const shapes = (line.match(/[\uFB1D-\uFDFF\uFE70-\uFEFC]/g) || []).length;
  if (!shapes || shapes < (line.match(/[A-Za-z]/g) || []).length) return line.normalize('NFC');
  return [...line].reverse().join('').replace(/[A-Za-z0-9][A-Za-z0-9.,:/@_-]*/g, (m) => [...m].reverse().join('')).replace(/[()<>[\]]/g, (c) => ({ '(': ')', ')': '(', '<': '>', '>': '<', '[': ']', ']': '[' })[c]).normalize('NFKC');
}

// ---- PDF ----
// Reads text from normal PDFs: compressed streams, object streams, and the font maps that turn glyph codes into letters.
export function pdf(b) {
  const raw = b.toString('latin1');
  if (!raw.slice(0, 1024).includes('%PDF-')) throw new Error('this is not a PDF');
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(raw)) throw new Error('this PDF is locked with a password');
  const objs = new Map();
  let budget = MAX_TOTAL;
  const inflate = (dict, data) => {
    if (/\/ASCIIHexDecode|\/AHx\b/.test(dict)) data = Buffer.from(data.toString('latin1').replace(/>[\s\S]*$|\s/g, ''), 'hex');
    if (/\/ASCII85Decode|\/A85\b/.test(dict)) data = a85(data.toString('latin1'));
    if (/\/Filter/.test(dict) && !/\/(?:FlateDecode|Fl\b)/.test(dict)) return /\/(?:ASCII85Decode|A85|ASCIIHexDecode|AHx)/.test(dict) && !/\/(?:LZW|DCT|CCITT|JBIG2|JPX|RunLength)/.test(dict) ? data : null;
    if (!/\/FlateDecode|\/Fl\b/.test(dict)) return /\/Filter/.test(dict) ? null : data;
    try {
      let out = zlib.inflateSync(data, { maxOutputLength: Math.min(MAX_PART, budget), finishFlush: zlib.constants.Z_SYNC_FLUSH });
      budget -= out.length;
      if (budget <= 0) throw new Error('big');
      const pred = +(/\/Predictor\s+(\d+)/.exec(dict)?.[1] ?? 1);
      if (pred >= 10) { const cols = +(/\/Columns\s+(\d+)/.exec(dict)?.[1] ?? 1), rows = Math.floor(out.length / (cols + 1)), r = Buffer.alloc(rows * cols); for (let y = 0; y < rows; y++) { const f = out[y * (cols + 1)]; for (let c = 0; c < cols; c++) { const v = out[y * (cols + 1) + 1 + c], up = y ? r[(y - 1) * cols + c] : 0, left = c ? r[y * cols + c - 1] : 0; r[y * cols + c] = f === 2 ? v + up : f === 1 ? v + left : f === 3 ? v + ((up + left) >> 1) : v; } } out = r; }
      return out;
    } catch (e) { if (e.message === 'big' || e.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('this PDF unpacks to far more than it should'); return null; }
  };
  const re = /(?:^|[\r\n\s])(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
  for (let m; (m = re.exec(raw));) {
    const s = re.lastIndex, st = raw.indexOf('stream', s), en = raw.indexOf('endobj', s);
    if (st > 0 && (en < 0 || st < en) && /^[\s\S]{0,20000}$/.test(raw.slice(s, st)) && raw.slice(s, st).includes('<<')) {
      const dict = raw.slice(s, st);
      let from = st + 6; if (raw[from] === '\r') from++; if (raw[from] === '\n') from++;
      const L = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      let to = L ? from + +L[1] : -1;
      if (to < 0 || !/^\s*endstream/.test(raw.slice(to, to + 20))) to = raw.indexOf('endstream', from);
      if (to < 0) break;
      objs.set(+m[1], { dict, at: [from, to] });
      re.lastIndex = to;
    } else { objs.set(+m[1], { dict: raw.slice(s, en < 0 ? s + 5000 : en) }); if (en > 0) re.lastIndex = en; }
    if (objs.size > 300_000) throw new Error('this PDF has too many parts');
  }
  const stream = (o) => (o?.at ? inflate(o.dict, b.subarray(...o.at)) : null);
  for (const o of [...objs.values()]) if (o.at && /\/Type\s*\/ObjStm/.test(o.dict)) {
    const d = stream(o)?.toString('latin1'); if (!d) continue;
    const first = +/\/First\s+(\d+)/.exec(o.dict)?.[1]; const nums = d.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < nums.length; i += 2) if (!objs.has(nums[i])) objs.set(nums[i], { dict: d.slice(first + nums[i + 1], i + 3 < nums.length ? first + nums[i + 3] : undefined) });
  }
  const ref = (d, k) => { const m = new RegExp(`/${k}\\s+(\\d+)\\s+\\d+\\s+R`).exec(d ?? ''); return m ? objs.get(+m[1]) : null; };
  const inner = (d, k) => { const i = d?.search(new RegExp(`/${k}\\s*<<`)) ?? -1; if (i < 0) return ref(d, k)?.dict ?? ''; let depth = 0, j = d.indexOf('<<', i); const s = j; for (; j < d.length - 1; j++) { if (d[j] === '<' && d[j + 1] === '<') { depth++; j++; } else if (d[j] === '>' && d[j + 1] === '>') { depth--; j++; if (!depth) return d.slice(s, j + 1); } } return d.slice(s); };
  const u16 = (h) => { let s = ''; for (let i = 0; i + 3 < h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); return s; };
  const maps = new Map();
  const cmap = (font) => {
    if (maps.has(font)) return maps.get(font);
    const x = stream(ref(font.dict, 'ToUnicode'))?.toString('latin1');
    let r = null;
    if (x) {
      r = { m: new Map(), w: /begincodespacerange\s*<([0-9a-f]+)>/i.exec(x)?.[1].length / 2 || 1 };
      for (const s of x.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const p of s[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]*)>/gi)) r.m.set(parseInt(p[1], 16), u16(p[2]));
      for (const s of x.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) for (const p of s[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(?:<([0-9a-f]+)>|\[([^\]]*)\])/gi)) {
        const a = parseInt(p[1], 16), z = Math.min(parseInt(p[2], 16), a + 65_535);
        if (p[4] !== undefined) [...p[4].matchAll(/<([0-9a-f]+)>/gi)].forEach((q, i) => r.m.set(a + i, u16(q[1])));
        else { const pre = p[3].slice(0, -4), last = parseInt(p[3].slice(-4), 16); for (let c = a; c <= z; c++) r.m.set(c, u16(pre) + String.fromCharCode(last + c - a)); }
      }
    } else if (/\/Type0/.test(font.dict)) r = { m: new Map(), w: 2, blind: true };
    maps.set(font, r);
    return r;
  };
  const WIN = { 0x91: "'", 0x92: "'", 0x93: '"', 0x94: '"', 0x95: '-', 0x96: '-', 0x97: '-', 0x85: '...', 0x80: 'EUR' };
  const decode = (bytes, f) => { if (!f) return [...bytes].map((c) => WIN[c.charCodeAt(0)] ?? c).join(''); let s = ''; for (let i = 0; i + f.w <= bytes.length; i += f.w) { let c = 0; for (let k = 0; k < f.w; k++) c = c * 256 + bytes.charCodeAt(i + k); s += f.m.get(c) ?? (f.blind || f.w > 1 ? '' : String.fromCharCode(c)); } return s; };
  const lit = (s) => s.replace(/\\(?:([0-7]{1,3})|(\r\n|[\s\S]))/g, (_, o, c) => (o ? String.fromCharCode(parseInt(o, 8) & 255) : { n: '\n', r: '\r', t: '\t', b: '', f: '' }[c] ?? (/[\r\n]/.test(c) ? '' : c)));
  const read = (code, res, depth = 0) => {
    const fonts = inner(res, 'Font');
    let out = '', f = null, y = null, size = 1, scale = 1, since = 0;
    const tok = /\/([^\s/<>[\]()]+)\s+(-?[\d.]+)\s+Tf|((?:-?[\d.]+\s+){6})Tm|(-?[\d.]+)\s+(-?[\d.]+)\s+T[dD]\b|(T\*)|\(((?:[^\\()]|\\[\s\S]|\((?:[^\\()]|\\[\s\S])*\))*)\)\s*(?:Tj|'|")|<([0-9a-fA-F\s]*)>\s*Tj|\[((?:[^\][()\\]|\\[\s\S]|\((?:[^\\()]|\\[\s\S]|\((?:[^\\()]|\\[\s\S])*\))*\))*)\]\s*TJ|\/([^\s/<>[\]()]+)\s+Do\b|\b(ET)\b/g;
    for (let m, n = 0; (m = tok.exec(code)) && n < 2_000_000; n++) {
      if (m[1]) { const o = ref(fonts, m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); f = o ? cmap(o) : null; size = Math.abs(+m[2]) || 1; }
      else if (m[3]) { const v = m[3].trim().split(/\s+/).map(Number); scale = Math.abs(v[3]) || 1; if (y !== null && Math.abs(v[5] - y) > 0.55 * size * scale) out += '\n'; else if (out && !/\s$/.test(out)) out += ' '; y = v[5]; since = out.length; }
      else if (m[5] !== undefined) { if (Math.abs(+m[5]) > 0.55 * size) out += '\n'; else if (+m[4] - (out.length - since) * size * 0.5 > size * 0.25 && !/\s$/.test(out)) out += ' '; if (y !== null) y += +m[5] * scale; since = out.length; }
      else if (m[6]) out += '\n';
      else if (m[7] !== undefined) out += decode(lit(m[7]), f);
      else if (m[8] !== undefined) out += decode(Buffer.from(m[8].replace(/\s/g, ''), 'hex').toString('latin1'), f);
      else if (m[9] !== undefined) for (const p of m[9].matchAll(/\(((?:[^\\()]|\\[\s\S]|\((?:[^\\()]|\\[\s\S])*\))*)\)|<([0-9a-fA-F\s]*)>|(-?[\d.]+)/g)) { if (p[1] !== undefined) out += decode(lit(p[1]), f); else if (p[2] !== undefined) out += decode(Buffer.from(p[2].replace(/\s/g, ''), 'hex').toString('latin1'), f); else if (+p[3] < -180 && !/\s$/.test(out)) out += ' '; }
      else if (m[10] && depth < 4) { const o = ref(inner(res, 'XObject'), m[10].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); if (o && /\/Subtype\s*\/Form/.test(o.dict)) { const c = stream(o); if (c) out += `\n${read(c.toString('latin1'), inner(o.dict, 'Resources') || res, depth + 1)}`; } }
      else if (m[11] && out && !/\s$/.test(out)) out += ' ';
      if (out.length > MAX_TEXT) break;
    }
    return out;
  };
  // Pages in reading order, through the page tree
  const pages = [], seen = new Set();
  const walk = (o, res) => {
    if (!o || seen.has(o) || pages.length > 5000) return;
    seen.add(o);
    const r = inner(o.dict, 'Resources') || res;
    if (/\/Type\s*\/Pages/.test(o.dict)) { for (const k of (/\/Kids\s*\[([^\]]*)\]/.exec(o.dict)?.[1] ?? '').matchAll(/(\d+)\s+\d+\s+R/g)) walk(objs.get(+k[1]), r); return; }
    const c = /\/Contents\s*(?:(\d+)\s+\d+\s+R|\[([^\]]*)\])/.exec(o.dict);
    const ids = c ? (c[1] ? [+c[1]] : [...c[2].matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => +x[1])) : [];
    const flat = ids.flatMap((i) => { const x = objs.get(i); return x && !x.at ? [...x.dict.matchAll(/(\d+)\s+\d+\s+R/g)].map((q) => +q[1]) : [i]; });
    pages.push(read(flat.map((i) => stream(objs.get(i))?.toString('latin1') ?? '').join('\n'), r));
  };
  const cat = [...objs.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
  walk(ref(cat?.dict, 'Pages'), '');
  if (!pages.length) for (const o of objs.values()) if (/\/Type\s*\/Page\b(?!s)/.test(o.dict)) walk(o, '');
  return pages.map((t) => t.split('\n').map(readingOrder).join('\n').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/([a-z,])\n(?=[a-z(])/g, '$1 ').replace(/\n{3,}/g, '\n\n').trim());
}

// ---- images, sound and video, through a model you chose ----
function soundOf(file) {
  const out = path.join(os.tmpdir(), `knot-${randomId(8)}.mp3`);
  try {
    // -protocol_whitelist keeps a crafted playlist from reading other files or the network
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', `file:${path.resolve(file)}`, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', '-t', '7200', '-y', out], { stdio: 'ignore', timeout: 600_000 });
    return fs.readFileSync(out);
  } catch (e) { throw new Error(e.code === 'ENOENT' ? 'reading video needs ffmpeg on this machine' : 'the sound in this file could not be read'); } finally { fs.rmSync(out, { force: true }); }
}

/** Reads a file into [{ title, text }] parts. `see` describes an image and `hear` writes down speech; both are optional functions. */
export async function readFileText(file, { see, hear, data } = {}) {
  let b = data;
  if (!b) { const st = fs.statSync(file); if (!st.isFile()) throw new Error(`${file} is not a file`); if (st.size > MAX_FILE) throw new Error('this file is over 200 MB'); b = fs.readFileSync(file); }
  if (b.length > MAX_FILE) throw new Error('this file is over 200 MB');
  const ext = path.extname(file).toLowerCase(), title = path.basename(file);
  const one = (text) => { if (!text?.trim()) throw new Error('no text was found in this file'); return [{ title, text: text.slice(0, MAX_TEXT) }]; };
  if (ext === '.pdf') { const p = pdf(b); if (!p.some((x) => x.length > 2)) throw new Error('this PDF holds pictures of text, not text. Turn its pages into images and add those with a model that can see.'); return one(p.map((t, i) => (t ? `# Page ${i + 1}\n${t}` : '')).filter(Boolean).join('\n\n')); }
  if (ext === '.docx') return one(docx(b));
  if (ext === '.pptx') return one(pptx(b));
  if (ext === '.xlsx') return one(xlsx(b));
  if (ext === '.epub') return one(epub(b));
  if (ext === '.odt') return one(odt(b));
  if (ext === '.html' || ext === '.htm') return one(html(b.toString()));
  if (IMAGE.includes(ext)) { if (!see) throw new Error('reading images needs a model that can see. Run: knot model <provider> <name> --sees'); if (b.length > 20 << 20) throw new Error('this image is over 20 MB'); return one(await see(b, `image/${ext === '.jpg' ? 'jpeg' : ext.slice(1)}`)); }
  if (AUDIO.includes(ext) || VIDEO.includes(ext)) { if (!hear) throw new Error('reading sound needs a speech model. Run: knot hears <provider> <model>'); return one(await hear(VIDEO.includes(ext) ? soundOf(file) : b, VIDEO.includes(ext) ? 'sound.mp3' : title)); }
  if (b.subarray(0, 8000).includes(0)) throw new Error(`${title} is not a kind of file this can read`);
  return one(b.toString('utf8'));
}

/** The same, in a separate thread that is stopped when a file takes too long or too much memory. */
export function readApart(file, { see, hear, data } = {}) {
  const ext = path.extname(file).toLowerCase();
  if (IMAGE.includes(ext) || AUDIO.includes(ext) || VIDEO.includes(ext)) return readFileText(file, { see, hear, data });
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { knot: true, file, data }, resourceLimits: { maxOldGenerationSizeMb: 1024 }, env: {}, stdout: true, stderr: true });
    const stop = setTimeout(() => { w.terminate(); reject(new Error('this file took too long to read')); }, 45_000);
    const end = (f) => (x) => { clearTimeout(stop); f(x); };
    w.once('message', end((m) => (m.error ? reject(Object.assign(new Error(m.error), m.code ? { code: m.code } : {})) : resolve(m.parts))));
    w.once('error', end((e) => reject(new Error(e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'this file needs too much memory to read' : 'this file could not be read'))));
    w.once('exit', end(() => reject(new Error('this file could not be read'))));
  });
}
if (!isMainThread && workerData?.knot) readFileText(workerData.file, { data: workerData.data && Buffer.from(workerData.data) }).then((parts) => parentPort.postMessage({ parts }), (e) => parentPort.postMessage({ error: e.message, code: e.code }));
