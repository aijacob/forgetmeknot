// BERT-style tokenizer: lowercase, strip accents, split on punctuation, longest match first.
const PUNCT = /[\p{P}$+<=>^`|~]/u;
const CJK = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]/;
export class WordPiece {
  constructor(vocab) { this.ids = new Map(vocab.map((t, i) => [t, i])); this.memo = new Map(); this.unk = this.ids.get('[UNK]'); this.cls = this.ids.get('[CLS]'); this.sep = this.ids.get('[SEP]'); }
  words(text) {
    const out = [];
    let cur = '';
    const flush = () => { if (cur) { out.push(cur); cur = ''; } };
    for (const c of text.normalize('NFD').toLowerCase()) {
      const code = c.codePointAt(0);
      if (code >= 0x300 && code <= 0x36f) continue;
      if (c === ' ' || c === '\n' || c === '\t' || /\s/.test(c)) flush();
      else if ((code >= 33 && code <= 47) || (code >= 58 && code <= 64) || (code >= 91 && code <= 96) || (code >= 123 && code <= 126) || (code > 127 && (PUNCT.test(c) || CJK.test(c)))) { flush(); out.push(c); } else cur += c;
    }
    flush();
    return out;
  }
  word(w) {
    let r = this.memo.get(w);
    if (r) return r;
    r = [];
    if (w.length > 100) r = [this.unk];
    else for (let i = 0; i < w.length;) {
      let j = w.length, id;
      for (; j > i; j--) { id = this.ids.get((i ? '##' : '') + w.slice(i, j)); if (id !== undefined) break; }
      if (id === undefined) { r = [this.unk]; break; }
      r.push(id); i = j;
    }
    if (this.memo.size > 100_000) this.memo.clear();
    this.memo.set(w, r);
    return r;
  }
  encode(text, max = 512) {
    const out = [];
    for (const w of this.words(text.slice(0, max * 12))) { for (const id of this.word(w)) out.push(id); if (out.length >= max) break; }
    return out.slice(0, max);
  }
}
