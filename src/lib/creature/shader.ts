/**
 * The creature shader. Each body part is a rounded cone; parts melt together
 * where they touch. A ray per pixel finds the surface, and since all rays are
 * parallel, each only has to look at the few parts it can possibly meet.
 */
import { MAX_COATS, MAX_PARTS } from "./model"

export const VERT = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1), 0, 1); }`

export const FRAG = `#version 300 es
precision highp float;
precision highp int;
layout(std140) uniform Scene {
  vec4 P[${MAX_PARTS * 6}];
  vec4 C[${MAX_COATS * 6}];
  vec4 E[10];
  vec4 W[2];
};
uniform vec4 uView;   // view coordinates of the first pixel, size of a pixel, number of parts
uniform vec4 uTint;   // theme colour, and how much it glows
uniform vec2 uEyes;   // number of eyes, how much they shine
out vec4 outColor;

const vec3 L = vec3(-.3883, .7211, .5738);
uvec4 solid, painted;
const float NEAR = 3.4;

// Walks through the parts in a set. One flat loop: nested ones take the compiler ages.
#define EACH(set) { int word = 0; uint bits = set.x; for (int g = 0; g < 140; g++) { if (bits == 0u) { if (++word > 3) break; bits = set[word]; continue; } int i = word * 32 + lowest(bits); bits &= bits - 1u;
#define END } }

int lowest(uint m) { return int(floatBitsToUint(float(m & (~m + 1u))) >> 23) - 127; }

float hash(vec2 p) { p = fract(p * vec2(127.13, 311.71)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

float sheet(vec3 p, vec3 a, vec3 b, vec3 c) {
  vec3 ba = b - a, pa = p - a, cb = c - b, pb = p - b, ac = a - c, pc = p - c, n = cross(ba, ac);
  bool inside = sign(dot(cross(ba, n), pa)) + sign(dot(cross(cb, n), pb)) + sign(dot(cross(ac, n), pc)) < 2.;
  vec3 e1 = ba * clamp(dot(ba, pa) / dot(ba, ba), 0., 1.) - pa;
  vec3 e2 = cb * clamp(dot(cb, pb) / dot(cb, cb), 0., 1.) - pb;
  vec3 e3 = ac * clamp(dot(ac, pc) / dot(ac, ac), 0., 1.) - pc;
  return sqrt(inside ? min(min(dot(e1, e1), dot(e2, e2)), dot(e3, e3)) : dot(n, pa) * dot(n, pa) / max(dot(n, n), 1e-6));
}

float part(int i, vec3 p, out float t) {
  int o = i * 6;
  vec4 a = P[o], b = P[o + 1], n = P[o + 2], q = P[o + 5];
  if (P[o + 3].z == 1.) { t = 0.; return sheet(p, a.xyz, b.xyz, q.xyz) - a.w; }
  vec3 pa = p - a.xyz;
  pa += n.xyz * (dot(pa, n.xyz) * n.w);
  t = clamp(dot(pa, q.xyz) * q.w, 0., 1.);
  vec3 d = pa - q.xyz * t;
  float l = max(length(d), 1e-4), s = dot(d, n.xyz) / l;
  return (l - mix(a.w, b.w, t)) / sqrt(1. + s * s * n.w * (n.w + 2.));
}

float body(vec3 p) {
  float d = 1e5, t;
  EACH(solid)
    float e = part(i, p, t), k = max(P[i * 6 + 3].x, 1e-3), h = max(k - abs(d - e), 0.) / k;
    d = min(d, e) - h * h * k * .25;
  END
  return d;
}
float eyes(vec3 p, out int which) {
  float d = 1e5;
  which = 0;
  for (int i = 0; i < int(uEyes.x); i++) {
    float e = length(p - E[i * 5].xyz) - E[i * 5].w;
    if (e < d) { d = e; which = i; }
  }
  return d;
}

vec3 corner(int i) { return .5773 * (2. * vec3(((i + 3) >> 1) & 1, (i >> 1) & 1, i & 1) - 1.); }

// Smooth noise from waves in odd directions. It has no grid that could show through.
const mat3 ODD = mat3(-.5715, .8149, .0966, -.2780, -.3030, .9115, .7721, .4940, .3998);
float grain(vec3 p) {
  float a = dot(cos(ODD * p), sin(1.618 * p * ODD));
  vec3 q = ODD * p * 2.3 + a * .35;
  return clamp(.5 + a * .15 + dot(cos(ODD * q), sin(1.618 * q * ODD)) * .09, 0., 1.);
}

// How far the surface stands out: hairs, overlapping feathers, scales or the fine
// creases of skin. p is the spot in the part's own space, q runs along it and around it.
float relief(int kind, vec3 p, vec2 q) {
  if (kind == 1) return grain(p * vec3(1.1, 5.2, 5.2));
  if (kind == 4) return grain(p * 3.6);
  q.y += .5 * mod(floor(q.x), 2.);
  vec2 f = fract(q) - .5;
  float own = hash(floor(q));
  if (kind == 3) return smoothstep(.62, .18, length(f * vec2(1., 1.1))) * (.8 + .2 * own);
  // Feathers: soft rounded tips, each row lying over the next.
  return .45 + .3 * own + .5 * (smoothstep(-.5, .35, f.x + f.y * f.y * 1.4) - smoothstep(.28, .5, f.x + f.y * f.y * 1.4)) - .25;
}

// Colour of one part's coat. s runs along the body, c goes from the back (1) to the belly (-1).
vec3 coat(int m, float s, float c, float around, out vec3 feel) {
  vec4 a = C[m * 6], b = C[m * 6 + 1], e = C[m * 6 + 2], g = C[m * 6 + 3], h = C[m * 6 + 4];
  float strand = noise(vec2(s * 1.2, around * 5.)) - .5, rough = min(h.w, 1.);
  vec3 col = a.rgb;
  col = mix(col, b.rgb, b.w * smoothstep(.05, .85, c + strand * .5 * rough));
  int kind = int(h.x);
  float v = 0.;
  if (kind == 1) {
    float x = s * h.y + (noise(vec2(s * .3, around * 1.3)) - .5) * .9 + around * .08;
    v = smoothstep(.15, .6, sin(x * 6.2832)) * smoothstep(-.55, .2, c);
  } else if (kind == 2 || kind == 7) {
    vec2 q = vec2(s * h.y, around * h.y * 3.4), id = floor(q);
    q = fract(q) - .5 + (vec2(hash(id), hash(id + 7.)) - .5) * .45;
    float r = length(q);
    v = kind == 2 ? smoothstep(.36, .24, r) : smoothstep(.42, .34, r) * smoothstep(.16, .26, r);
    v *= smoothstep(-.7, .0, c) * step(.25, hash(id + 3.));
  } else if (kind == 3) {
    vec2 q = vec2(s * h.y, around * h.y * 3.);
    q.x += .5 * mod(floor(q.y), 2.);
    q = fract(q) - .5;
    v = smoothstep(.2, .55, length(q));
  } else if (kind == 4) {
    float x = fract(s * h.y + (noise(vec2(s * .4, 3.)) - .5) * .3) - .5;
    v = smoothstep(.30, .22, abs(x) + max(0., -c) * .22 - max(0., c) * .06);
  } else if (kind == 5) {
    vec2 q = vec2(s * h.y, around * h.y * 2.6);
    q.y += .5 * mod(floor(q.x), 2.);
    q = fract(q);
    v = smoothstep(.25, .0, abs(length((q - vec2(0., .5)) * vec2(1., 1.1)) - .62)) ;
  } else if (kind == 6) {
    v = smoothstep(.42, .68, noise(vec2(s, around * 3.) * h.y) * .65 + noise(vec2(s, around * 3.) * h.y * 2.7) * .35);
  }
  col = mix(col, g.rgb, v * h.z);
  float crisp = C[m * 6 + 5].w;
  col = mix(col, e.rgb, e.w * smoothstep(mix(.12, -.10, crisp), mix(-.5, -.20, crisp), c + strand * .35 * rough));
  feel = vec3(h.w, a.w, g.w);
  return col;
}

vec3 skin(vec3 p, inout vec3 n, out vec3 feel, out float s) {
  // The two nearest parts share the skin between them; paint goes on top.
  float d1 = 1e5, d2 = 1e5, t1 = 0., t2 = 0., t, glow = 0.;
  int i1 = 0, i2 = 0;
  vec4 over = vec4(0);
  uvec4 both = solid | painted;
  EACH(both)
    vec4 q = P[i * 6 + 3];
    float e = part(i, p, t);
    if (q.z == 2.) {
      int c = int(q.y) * 6;
      float soft = max(q.x, .05), grain = noise(vec2(p.x + p.z, p.y) * 1.8 + float(i));
      float on = smoothstep(soft, -soft, e + (grain - .5) * min(C[c + 4].w, 1.) * .8);
      over = mix(over, vec4(C[c].rgb * (.86 + .28 * grain), 1.), on);
      glow = mix(glow, C[c + 3].w, on);
    } else if (e < d1) {
      d2 = d1; i2 = i1; t2 = t1;
      d1 = e; i1 = i; t1 = t;
    } else if (e < d2) {
      d2 = e; i2 = i; t2 = t;
    }
  END
  float k = max(P[max(i1, i2) * 6 + 3].x, 1e-3), h = max(k - (d2 - d1), 0.) / k, share = h * h * .5;
  vec3 col = vec3(0), bump = vec3(0);
  feel = vec3(0);
  s = 0.;
  int layers = share > .01 ? 2 : 1;
  for (int j = 0; j < layers; j++) {
    int o = (j == 0 ? i1 : i2) * 6;
    float w = j == 0 ? (layers == 2 ? 1. - share : 1.) : share;
    vec3 along = normalize(P[o + 1].xyz - P[o].xyz), up = P[o + 4].xyz, f;
    float tt = j == 0 ? t1 : t2, c = dot(n, up), x = mix(P[o + 3].w, P[o + 4].w, tt);
    // Parts that do not care about back and belly still need a way round.
    vec3 ref = dot(up, up) > .1 ? up : normalize(cross(along, vec3(.31, .2, .93)));
    vec3 side = cross(along, ref);
    float turn = atan(dot(n, side), dot(n, ref) + 1e-4);
    int m = int(P[o + 3].y);
    vec3 tone = coat(m, x, c, turn, f);
    // Relief on the nearest part: lit through the normal, darker in the gaps.
    // It fades out where it is finer than a pixel.
    vec4 g = C[m * 6 + 5];
    if (j == 0 && g.x > .5) {
      vec3 local = p - P[o].xyz, across = cross(along, ref);
      vec3 round_ = normalize(cross(n, along) + 1e-4);
      float wide = max(P[o].w, P[o + 1].w) > 1.7 ? 3. : 1.2, e = .16 / g.y, h0 = 0.;
      float seen = g.z * smoothstep(1.3, .3, uView.z * g.y) * smoothstep(.5, .3, share) * (1. - g.w * smoothstep(.1, -.15, c));
      vec2 slope = vec2(0);
      int taps = seen > .01 ? 3 : 0;
      for (int k = 0; k < taps; k++) {
        vec3 l = local + (k == 1 ? along : k == 2 ? round_ : vec3(0)) * (k > 0 ? e : 0.);
        vec2 q = vec2(dot(l, along) + P[o + 3].w, (turn + (k == 2 ? e / wide : 0.)) * wide) * g.y;
        float v = relief(int(g.x), vec3(dot(l, along), dot(l, ref), dot(l, across)) * g.y, q);
        if (k == 0) h0 = v; else if (k == 1) slope.x = v - h0; else slope.y = v - h0;
      }
      bump = -seen * (along * slope.x + round_ * slope.y) * 1.3;
      if (taps > 0) tone *= mix(1., .68 + .56 * h0, seen);
    }
    col += w * tone;
    feel += w * f;
    s += w * x;
  }
  n = normalize(n + bump);
  feel.z = mix(feel.z, glow, over.a);
  return col * (1. - over.a) + over.rgb;
}

vec3 eyeball(int i, vec3 p, inout float shine) {
  vec4 e = E[i * 5], g = E[i * 5 + 1], up = E[i * 5 + 2], iris = E[i * 5 + 3], lid = E[i * 5 + 4];
  vec3 n = normalize(p - e.xyz), side = normalize(cross(g.xyz, up.xyz)), top = cross(side, g.xyz);
  vec2 q = vec2(dot(n, side), dot(n, top));
  float front = dot(n, g.xyz), r = front > 0. ? length(q) : 2.;
  // Lids close over the ball from above, and a little from below.
  float over = dot(n, up.xyz);
  float upper = mix(-.45, 1.15, g.w), lower = mix(-.45, -1.1, smoothstep(0., .5, g.w));
  float shut = max(smoothstep(-.06, .06, over - upper), smoothstep(-.06, .06, lower - over));
  vec2 shape = up.w >= 0. ? vec2(1. / max(up.w, .1), 1.) : vec2(1., 1. / max(-up.w, .1));
  float hole = length(q * shape), pr = lid.w, ir = iris.w;
  vec3 col = W[i].rgb * mix(.55, 1., smoothstep(1., .5, r));
  float spokes = .82 + .36 * noise(vec2(atan(q.y, q.x) * 5., r * 3.));
  vec3 ring = iris.rgb * spokes * mix(1.5, .75, smoothstep(pr * .8, ir, r));
  col = mix(col, ring, smoothstep(ir + .06, ir - .04, r));
  col = mix(col, vec3(.004), smoothstep(.10, .0, abs(r - ir)) * .75);
  col = mix(col, vec3(.004), smoothstep(pr + .06, pr - .05, hole));
  col = mix(col, uTint.rgb * 1.6, uEyes.y * smoothstep(ir + .1, .0, r) * .85);
  shine = 1. - shut;
  return mix(col, lid.rgb * (.75 + .25 * n.y), shut);
}

void main() {
  vec2 q = uView.xy + gl_FragCoord.xy * uView.z;
  float px = uView.z, top = -1e5, bot = 1e5;
  solid = painted = uvec4(0u);
  for (int i = 0; i < int(uView.w); i++) {
    vec4 a = P[i * 6], b = P[i * 6 + 1], f = P[i * 6 + 3];
    float R = max(a.w, b.w), lo = min(a.z, b.z) - R, hi = max(a.z, b.z) + R, d;
    vec2 pa = q - a.xy, ba = b.xy - a.xy;
    d = length(pa - ba * clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0., 1.)) - R;
    if (f.z == 1.) {
      vec4 c = P[i * 6 + 5];
      vec2 l = min(min(a.xy, b.xy), c.xy) - R, h = max(max(a.xy, b.xy), c.xy) + R;
      d = max(max(l.x - q.x, q.x - h.x), max(l.y - q.y, q.y - h.y));
      lo = min(lo, c.z - R); hi = max(hi, c.z + R);
    }
    if (d > f.x + NEAR) continue;
    uint bit = 1u << uint(i & 31);
    if (f.z == 2.) { painted[i >> 5] |= bit; continue; }
    solid[i >> 5] |= bit;
    if (d < f.x + 1.5) { top = max(top, hi); bot = min(bot, lo); }
  }
  for (int i = 0; i < int(uEyes.x); i++) if (length(q - E[i * 5].xy) < E[i * 5].w + 1.) { top = max(top, E[i * 5].z + E[i * 5].w); bot = min(bot, E[i * 5].z - E[i * 5].w); }
  if (top < bot) { outColor = vec4(0); return; }

  // One loop does everything that needs the distance field: walk to the surface,
  // feel out its slope, then look how closed in it is.
  float best = 1e5, at = top, ao = 1.;
  int which = 0, stage = 0;
  bool isEye = false;
  vec3 x = vec3(q, top + .1), p = x, n = vec3(0);
  float shade = 1.;
  for (int i = 0; i < 62; i++) {
    float d = body(x);
    if (stage == 0) {
      int w;
      float e = eyes(x, w), m = min(d, e);
      if (m < best) { best = m; at = x.z; isEye = e < d; which = w; }
      if (m < .012 || x.z < bot - .2 || i > 50) {
        if (best > 1.6) break;
        p = vec3(q, at);
        stage = 1;
      } else x.z -= max(m * .96, .02);
    } else if (stage < 5) {
      n += corner(stage - 1) * d;
      if (++stage == 5) { n = normalize(n); x = p + n * 1.1; continue; }
    } else if (stage == 5) {
      ao = clamp(.55 + .45 * d / 1.1, 0., 1.);
      x = p + n * 3.;
      stage = 6;
      continue;
    } else if (stage == 6) {
      ao *= clamp(.45 + .55 * d / 3., 0., 1.);
      stage = 7;
      x = p + n * .5 + L * 2.2;
      continue;
    } else {
      shade *= clamp(.25 + d / (stage == 7 ? 1.5 : 3.2), 0., 1.);
      if (++stage == 9) break;
      x = p + n * .5 + L * 5.5;
      continue;
    }
    if (stage > 0) x = p + corner(stage - 1) * .16;
  }
  if (best > 1.6) { outColor = vec4(0); return; }

  vec3 feel = vec3(0, .1, 0);
  float s = 0., wet = 0.;
  vec3 col;
  if (isEye) {
    n = normalize(p - E[which * 5].xyz);
    col = eyeball(which, p, wet);
  } else col = skin(p, n, feel, s);

  // Fur sticks out past the skin in little tufts.
  float comb = s * .55 + noise(vec2(s * .35, 2.)) * 1.4 + p.z * .25;
  float tuft = feel.x * .85 * (1. - fract(comb)) * (.25 + .75 * noise(vec2(floor(comb) * 3.7, floor(p.z))));
  // Close enough counts as touching, or surfaces would come out slightly see-through.
  float cover = clamp(1. - (max(best - .02, 0.) - (isEye ? 0. : tuft)) / px, 0., 1.);
  if (cover <= 0.) { outColor = vec4(0); return; }

  float lit = dot(n, L), wrap = clamp((lit + .3) / 1.3, 0., 1.);
  float key = mix(wrap * wrap, smoothstep(.18, .62, wrap), .35);
  vec3 sky = mix(vec3(.17, .15, .16) + uTint.rgb * .10, vec3(.42, .48, .60), n.y * .5 + .5);
  vec3 light = vec3(2.2, 2.03, 1.82) * key * mix(.5, 1., ao) * mix(.38, 1., isEye ? 1. : shade) + sky * ao * .95;
  vec3 lum = col * light;
  // Light catching the edges keeps dark coats readable on a dark window.
  float edge = pow(1. - clamp(n.z, 0., 1.), 2.4);
  lum += mix(vec3(.75, .82, 1.), uTint.rgb * 1.7, .45) * edge * edge * (.05 + .30 * clamp(n.y * .8 + .35, 0., 1.)) * mix(.4, 1., ao) * (isEye ? .2 : 1.);
  float gloss = isEye ? wet : feel.y;
  vec3 H = normalize(L + vec3(0, 0, 1));
  lum += vec3(1., .97, .92) * pow(max(dot(n, H), 0.), mix(12., 90., gloss)) * gloss * (isEye ? 2.4 : .38 * shade) * ao;
  if (isEye) lum += vec3(.5, .6, .7) * wet * smoothstep(.75, .95, dot(n, normalize(vec3(.45, -.5, .75)))) * .03;
  lum += uTint.rgb * uTint.w * edge * .9 + col * feel.z * 2.2;
  // The far side falls back a little, which separates near legs from far ones.
  lum *= mix(.62, 1., smoothstep(-5.5, 2.5, at));

  lum = lum / (1. + lum * .22);
  outColor = vec4(pow(lum, vec3(1. / 2.2)), 1.) * cover;
}`
