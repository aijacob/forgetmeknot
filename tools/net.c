// The transformer core. Weights are 8-bit, one scale per row. Activations become 7-bit per row on the way in, which keeps
// relaxed_dot exact: every processor gives the same sums. Built by tools/build-models.mjs into models/net.wasm.
#include <wasm_simd128.h>
typedef unsigned char u8;
typedef signed char i8;
typedef v128_t V;
#define EACH4(n) for (int i = 0; i < (n); i += 4)
#define LD wasm_v128_load
#define ST wasm_v128_store
#define SET wasm_f32x4_splat
#define ADD wasm_f32x4_add
#define SUB wasm_f32x4_sub
#define MUL wasm_f32x4_mul

typedef struct { const i8 *w; const float *scale; const float *bias; int *sum; int m, d; } Dense;
typedef struct { Dense q, k, v, o, up, down; const float *n1w, *n1b, *n2w, *n2b; } Layer;
typedef struct { int dim, heads, ff, layers; const i8 *word; const float *wordScale, *pos, *type, *nw, *nb; Dense pool; const float *cw, *cb; Layer l[24]; } Net;

static inline float hsum(V a) { V b = ADD(a, wasm_i32x4_shuffle(a, a, 2, 3, 0, 1)); return wasm_f32x4_extract_lane(b, 0) + wasm_f32x4_extract_lane(b, 1); }
static inline V vexp(V x) {
  x = wasm_f32x4_max(wasm_f32x4_min(x, SET(88.f)), SET(-87.f));
  V k = wasm_f32x4_nearest(MUL(x, SET(1.44269504f)));
  V r = SUB(SUB(x, MUL(k, SET(0.693359375f))), MUL(k, SET(-2.12194440e-4f)));
  V p = ADD(MUL(SET(1.f / 720), r), SET(1.f / 120));
  p = ADD(MUL(p, r), SET(1.f / 24)); p = ADD(MUL(p, r), SET(1.f / 6)); p = ADD(MUL(p, r), SET(.5f));
  p = ADD(MUL(p, r), SET(1.f)); p = ADD(MUL(p, r), SET(1.f));
  return wasm_i32x4_add(p, wasm_i32x4_shl(wasm_i32x4_trunc_sat_f32x4(k), 23));
}
static inline V vgelu(V x) {
  V a = MUL(wasm_f32x4_abs(x), SET(.70710678f));
  V t = wasm_f32x4_div(SET(1.f), ADD(SET(1.f), MUL(a, SET(.3275911f))));
  V p = ADD(MUL(SET(1.061405429f), t), SET(-1.453152027f));
  p = ADD(MUL(p, t), SET(1.421413741f)); p = ADD(MUL(p, t), SET(-.284496736f)); p = ADD(MUL(p, t), SET(.254829592f));
  V tail = MUL(MUL(MUL(p, t), vexp(MUL(a, wasm_f32x4_neg(a)))), SET(.5f)); // 1 - Phi(|x|)
  V phi = wasm_v128_bitselect(tail, SUB(SET(1.f), tail), wasm_f32x4_lt(x, SET(0.f)));
  return MUL(x, phi);
}
__attribute__((export_name("sums"))) void sums(Dense *d) { for (int j = 0; j < d->m; j++) { int s = 0; for (int i = 0; i < d->d; i++) s += d->w[j * d->d + i]; d->sum[j] = s; } }

static void dense(const Dense *D, const float *x, int n, float *out, u8 *q, float *rs, int *rz) {
  const int d = D->d, m = D->m;
  for (int r = 0; r < n; r++) {
    const float *a = x + r * d;
    V lo = SET(0.f), hi = SET(0.f);
    EACH4(d) { V v = LD(a + i); lo = wasm_f32x4_min(lo, v); hi = wasm_f32x4_max(hi, v); }
    float l = 0, h = 1e-9f, t[4];
    ST(t, lo); for (int i = 0; i < 4; i++) if (t[i] < l) l = t[i];
    ST(t, hi); for (int i = 0; i < 4; i++) if (t[i] > h) h = t[i];
    float s = (h - l) / 127.f; int z = (int)(-l / s + .5f);
    rs[r] = s; rz[r] = z;
    V inv = SET(1.f / s), zz = SET((float)z);
    u8 *o = q + r * d;
    for (int i = 0; i < d; i += 16) {
#define Q(k) wasm_i32x4_trunc_sat_f32x4(wasm_f32x4_nearest(ADD(MUL(LD(a + i + k), inv), zz)))
      V b = wasm_u8x16_narrow_i16x8(wasm_i16x8_narrow_i32x4(Q(0), Q(4)), wasm_i16x8_narrow_i32x4(Q(8), Q(12)));
      ST(o + i, wasm_u8x16_min(b, wasm_u8x16_splat(127)));
    }
  }
  for (int j = 0; j < m; j += 8) {
    const i8 *w = D->w + j * d;
    for (int r = 0; r < n; r++) {
      const u8 *a = q + r * d;
      V s0 = wasm_i32x4_splat(0), s1 = s0, s2 = s0, s3 = s0, s4 = s0, s5 = s0, s6 = s0, s7 = s0;
      const i8 *p = w, *p4 = w + 4 * d;
      for (int i = 0; i < d; i += 16, p += 16, p4 += 16) {
        V v = LD(a + i);
#define DOT(s, at) s = wasm_i32x4_relaxed_dot_i8x16_i7x16_add(LD(at), v, s)
        DOT(s0, p); DOT(s1, p + d); DOT(s2, p + 2 * d); DOT(s3, p + 3 * d); DOT(s4, p4); DOT(s5, p4 + d); DOT(s6, p4 + 2 * d); DOT(s7, p4 + 3 * d);
      }
#define T4(a, b, c, e) ({ V x0 = wasm_i32x4_add(wasm_i32x4_shuffle(a, b, 0, 4, 1, 5), wasm_i32x4_shuffle(a, b, 2, 6, 3, 7)), x1 = wasm_i32x4_add(wasm_i32x4_shuffle(c, e, 0, 4, 1, 5), wasm_i32x4_shuffle(c, e, 2, 6, 3, 7)); wasm_i32x4_add(wasm_i32x4_shuffle(x0, x1, 0, 1, 4, 5), wasm_i32x4_shuffle(x0, x1, 2, 3, 6, 7)); })
      V z = wasm_i32x4_splat(rz[r]), sc = SET(rs[r]);
      float *o = out + r * m + j;
#define PUT(acc, k) ST(o + k, ADD(MUL(wasm_f32x4_convert_i32x4(wasm_i32x4_sub(acc, wasm_i32x4_mul(z, LD(D->sum + j + k)))), MUL(sc, LD(D->scale + j + k))), LD(D->bias + j + k)))
      PUT(T4(s0, s1, s2, s3), 0); PUT(T4(s4, s5, s6, s7), 4);
    }
  }
}
static void norm(float *x, int n, int d, const float *w, const float *b) {
  for (int r = 0; r < n; r++, x += d) {
    V m = SET(0.f), s = m;
    EACH4(d) m = ADD(m, LD(x + i));
    V mean = SET(hsum(m) / d);
    EACH4(d) { V e = SUB(LD(x + i), mean); s = ADD(s, MUL(e, e)); }
    V k = wasm_f32x4_div(SET(1.f), wasm_f32x4_sqrt(SET(hsum(s) / d + 1e-12f)));
    EACH4(d) ST(x + i, ADD(MUL(MUL(SUB(LD(x + i), mean), k), LD(w + i)), LD(b + i)));
  }
}
static void attend(const float *Q, const float *K, const float *W, float *C, int n, int d, int heads, float *kh, float *row) {
  const int hd = d / heads, n4 = (n + 3) & ~3;
  const V root = SET(1.f / __builtin_sqrtf((float)hd));
  for (int h = 0; h < heads; h++) {
    // keys of this head laid out four tokens at a time
    for (int c = 0; c < n4; c++) for (int i = 0; i < hd; i++) kh[(c & ~3) * hd + i * 4 + (c & 3)] = c < n ? K[c * d + h * hd + i] : 0.f;
    for (int r = 0; r < n; r++) {
      const float *q = Q + r * d + h * hd;
      V top = SET(-1e30f);
      for (int c = 0; c < n4; c += 4) {
        V s = SET(0.f); const float *k = kh + c * hd;
        for (int i = 0; i < hd; i++) s = ADD(s, MUL(wasm_v128_load32_splat(q + i), LD(k + i * 4)));
        s = MUL(s, root);
        if (c + 4 > n) { V in = wasm_i32x4_lt(wasm_i32x4_make(0, 1, 2, 3), wasm_i32x4_splat(n - c)); s = wasm_v128_bitselect(s, SET(-1e30f), in); }
        ST(row + c, s); top = wasm_f32x4_max(top, s);
      }
      float t[4], hi = -1e30f; ST(t, top); for (int i = 0; i < 4; i++) if (t[i] > hi) hi = t[i];
      V sum = SET(0.f), H = SET(hi);
      EACH4(n4) { V x = LD(row + i), e = wasm_v128_and(vexp(SUB(x, H)), wasm_f32x4_gt(x, SET(-1e29f))); ST(row + i, e); sum = ADD(sum, e); }
      const float inv = 1.f / hsum(sum);
      float *o = C + r * d + h * hd;
      EACH4(hd) ST(o + i, SET(0.f));
      for (int c = 0; c < n; c++) { V p = SET(row[c] * inv); const float *v = W + c * d + h * hd; EACH4(hd) ST(o + i, ADD(LD(o + i), MUL(p, LD(v + i)))); }
    }
  }
}
static void plus(float *x, const float *y, int n) { EACH4(n) ST(x + i, ADD(LD(x + i), LD(y + i))); }

/** Bytes of work space one thread needs for n tokens. */
__attribute__((export_name("room"))) int room(const Net *N, int n) { return n * N->dim * 4 * 6 + n * N->ff * 4 + n * N->ff + (n + 4) * N->dim * 4 + n * 16 + 256; }

__attribute__((export_name("read"))) float read_(const Net *N, const int *ids, int n, int split, u8 *work) {
  const int d = N->dim, ff = N->ff;
  float *x = (float *)work, *q = x + n * d, *k = q + n * d, *v = k + n * d, *c = v + n * d, *h = c + n * d, *f = h + n * d, *kh = f + n * ff, *rs = kh + (n + 4) * d, *row = rs + n;
  int *rz = (int *)(row + n + 4); u8 *qb = (u8 *)(rz + n);
  for (int r = 0; r < n; r++) {
    const i8 *e = N->word + ids[r] * d; const float *p = N->pos + r * d, *t = N->type + (r >= split ? d : 0); V s = SET(N->wordScale[ids[r]]);
    EACH4(d) ST(x + r * d + i, ADD(ADD(MUL(wasm_f32x4_convert_i32x4(wasm_i32x4_extend_low_i16x8(wasm_i16x8_extend_low_i8x16(wasm_v128_load32_zero(e + i)))), s), LD(p + i)), LD(t + i)));
  }
  norm(x, n, d, N->nw, N->nb);
  for (int l = 0; l < N->layers; l++) {
    const Layer *L = N->l + l;
    dense(&L->q, x, n, q, qb, rs, rz); dense(&L->k, x, n, k, qb, rs, rz); dense(&L->v, x, n, v, qb, rs, rz);
    attend(q, k, v, c, n, d, N->heads, kh, row);
    dense(&L->o, c, n, h, qb, rs, rz); plus(x, h, n * d); norm(x, n, d, L->n1w, L->n1b);
    dense(&L->up, x, n, f, qb, rs, rz);
    EACH4(n * ff) ST(f + i, vgelu(LD(f + i)));
    dense(&L->down, f, n, h, qb, rs, rz); plus(x, h, n * d); norm(x, n, d, L->n2w, L->n2b);
  }
  dense(&N->pool, x, 1, h, qb, rs, rz);
  V y = SET(0.f);
  EACH4(d) { V e = vexp(MUL(LD(h + i), SET(-2.f))); y = ADD(y, MUL(wasm_f32x4_div(SUB(SET(1.f), e), ADD(SET(1.f), e)), LD(N->cw + i))); }
  return hsum(y) + N->cb[0];
}
