// Finds dates in English text, both exact and relative ("last Friday", "3 weeks ago", "in June").
const DAY = 864e5;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2, few: 3 };
const M = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const mon = (s) => MONTHS.findIndex((m) => m.startsWith(s.toLowerCase().slice(0, 3)));
const day = (y, m, d) => { const s = Date.UTC(y, m, d); return [s, s + DAY - 1]; };
const month = (y, m) => [Date.UTC(y, m, 1), Date.UTC(y, m + 1, 1) - 1];
const year = (y) => [Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1) - 1];

/** Returns [{ text, start, end }] in epoch milliseconds, relative to `now`. */
export function findDates(text, now = Date.now()) {
  const out = [];
  const n = new Date(now);
  const [Y, Mo] = [n.getUTCFullYear(), n.getUTCMonth()];
  const [today] = day(Y, Mo, n.getUTCDate());
  let t = String(text).slice(0, 20000);
  const eat = (re, fn) => {
    t = t.replace(re, (...a) => {
      const r = fn(...a);
      if (!r || !Number.isFinite(r[0])) return a[0];
      out.push({ text: a[0].trim(), start: r[0], end: r[1] });
      return ' '.repeat(a[0].length);
    });
  };
  const yr = (y) => (y ? +y : null);
  const past = (y, m, d) => (y ?? (Date.UTC(Y, m, d ?? 1) > now + 31 * DAY ? Y - 1 : Y));
  eat(/\b((?:19|20)\d\d)-(\d\d)-(\d\d)(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:?\d\d)?)?/g, (_, y, m, d) => (+m < 13 && +d < 32 ? day(+y, m - 1, +d) : null));
  eat(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${M}\\b,?(?: ((?:19|20)\\d\\d))?`, 'gi'), (_, d, m, y) => (+d < 32 ? day(past(yr(y), mon(m), +d), mon(m), +d) : null));
  eat(new RegExp(`\\b${M}\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)(?:,? ((?:19|20)\\d\\d))?`, 'gi'), (_, m, d, y) => (+d < 32 ? day(past(yr(y), mon(m), +d), mon(m), +d) : null));
  eat(new RegExp(`\\b${M},? ((?:19|20)\\d\\d)\\b`, 'gi'), (_, m, y) => month(+y, mon(m)));
  eat(/\bday before yesterday\b/gi, () => [today - 2 * DAY, today - DAY - 1]);
  eat(/\b(?:yesterday|last night)\b/gi, () => [today - DAY, today - 1]);
  eat(/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/gi, () => [today, today + DAY - 1]);
  eat(/\btomorrow\b/gi, () => [today + DAY, today + 2 * DAY - 1]);
  eat(/\b(\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|(?:a )?couple(?: of)?|(?:a )?few) (day|week|month|year)s? ago\b/gi, (_, k, u) => {
    const c = +k || NUM[k.toLowerCase().replace(/^a (?=c|f)|(?: of)$/g, '')] || 1;
    if (u === 'day') return [today - c * DAY, today - (c - 1) * DAY - 1];
    if (u === 'week') return [today - (c * 7 + 3) * DAY, today - (c * 7 - 4) * DAY - 1];
    return u === 'month' ? month(Y, Mo - c) : year(Y - c);
  });
  const monday = today - ((n.getUTCDay() + 6) % 7) * DAY;
  eat(/\b(last|this|next|past) (week|weekend|month|year)\b/gi, (_, w, u) => {
    const k = /last|past/i.test(w) ? -1 : /next/i.test(w) ? 1 : 0;
    if (/weekend/i.test(u)) return [monday + (7 * k + 5) * DAY, monday + (7 * k + 7) * DAY - 1];
    if (/week/i.test(u)) return [monday + 7 * k * DAY, monday + 7 * (k + 1) * DAY - 1];
    return /month/i.test(u) ? month(Y, Mo + k) : year(Y + k);
  });
  eat(new RegExp(`\\b(last|next|this|on) (${DAYS.join('|')})\\b`, 'gi'), (_, w, d) => {
    const i = DAYS.indexOf(d.toLowerCase());
    let diff = (n.getUTCDay() - i + 7) % 7;
    if (/last/i.test(w) && diff === 0) diff = 7;
    if (/next/i.test(w)) diff = diff === 0 ? -7 : diff - 7;
    return [today - diff * DAY, today - (diff - 1) * DAY - 1];
  });
  eat(new RegExp(`\\b(?:in|during|since|last|this|early|late|mid) ${M}\\b`, 'gi'), (all, m) => (/^may$/i.test(m) && !/^M/.test(m) ? null : month(past(null, mon(m)), mon(m))));
  eat(/\b(?:in|during|since) ((?:19|20)\d\d)\b/gi, (_, y) => year(+y));
  return out.slice(0, 12);
}

export function parseTime(v) {
  if (v === undefined || v === null || v === '') return Date.now();
  const t = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(t) || Math.abs(t) > 8.64e15) throw new Error('timestamp must be an ISO date such as 2026-12-29T10:00:00Z');
  return t;
}
export const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
