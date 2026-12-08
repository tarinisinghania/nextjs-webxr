'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * Cutaway — the six seismic phases as a block you orbit from outside and then
 * walk around inside. P, S, PcP, SKS, PKP, PKIKP, stacked in the order the
 * waves reach them. Every stratum carries its own mountain range and a lit
 * door; step through and you drop to the next phase down.
 *
 *   E / Enter    step into the block, or back out
 *   WASD         walk (shift to run)
 *   drag         look around, or orbit when outside
 *   scroll       zoom, when outside
 *   Esc          back outside
 *
 * Terrain is built from `public/heightmap.png` — a real USGS elevation model —
 * and falls back to noise when that file isn't there. Each layer samples the
 * same data through a different rotation, offset and zoom, so no two layers
 * share a skyline.
 */

type Terr = {
  amp: number;    // peak height in world units
  rot: number;    // radians — turns the sampled patch
  ox: number;     // offset across the heightmap, 0..1
  oz: number;
  zoom: number;   // <1 samples a wider area (gentler), >1 a tighter one (sharper)
  pow: number;    // >1 sinks the valleys and sharpens the ridges
};

type LayerSpec = {
  phase: string;            // P, S, PcP, SKS, PKP, PKIKP
  route: string;            // what the wave does
  depth: string;            // how deep it reaches, for the reader
  note: string;             // what it is in the piece
  km: number;               // the same depth, for the arithmetic
  vp: number;               // PREM pressure-wave speed, km/s, path-averaged
  vs: number;               // shear-wave speed — exactly 0 in the liquid core
  q: number;                // PREM Qμ: how little the rock attenuates
  lead: 'p' | 's';          // which arrival dominates this phase's record
  thick: number; r: number;
  top: number; band: number; wall: number; floor: number;
  terr: Terr;
  bands?: boolean; minerals?: boolean; liquid?: boolean;
  door?: [number, number];
};

/**
 * What the HUD shows, and what the audio is built from. Null means outside.
 * Velocities and Q are PREM values — the standard reference Earth model — so
 * the sound of a layer and the numbers printed beside it are the same data.
 */
export type LayerInfo =
  | {
      phase: string; route: string; depth: string; note: string;
      km: number; vp: number; vs: number; q: number; lead: 'p' | 's';
      index: number; count: number;
    }
  | null;

// GAP is also the headroom above each layer, so no range may exceed it.
const GAP = 24, DOOR_R = 4.2, EYE = 1.75;

/**
 * Six phases, six depths. The stack descends in the order the waves do, so
 * walking down it is the same journey the seismogram records.
 *
 * Colour follows depth rather than decoration: the two mantle phases are the
 * deck's pinks, PcP is its near-black with the red contact band that is the
 * reflection itself, SKS is the cold teal where shear gives out, PKP is the
 * melt, and PKIKP comes back to the deck's cream — the centre, bookending the
 * surface. Radius shrinks the whole way down, because you are heading inward.
 */
const LAYERS: LayerSpec[] = [
  { phase: 'P', route: 'Mantle, down and up', depth: '~1,500 km', note: 'The short trip',
    km: 1500, vp: 11.0, vs: 6.2, q: 312, lead: 'p',
    thick: 7, r: 46, top: 0xf07ea8, band: 0xe8622a, wall: 0xd9638c, floor: 0x8e3f60,
    terr: { amp: 28, rot: 0.00, ox: 0.00, oz: 0.00, zoom: 0.18, pow: 1.8 }, door: [18, 6] },

  { phase: 'S', route: 'The same, shearing sideways', depth: '~1,500 km', note: 'Heavier, later',
    // same rock, same speeds as P — the shear arrival is what dominates here
    km: 1500, vp: 11.0, vs: 6.2, q: 312, lead: 's',
    thick: 7, r: 44, top: 0xb04a7a, band: 0xe0699a, wall: 0x8c3a60, floor: 0x5e2742,
    terr: { amp: 20, rot: 1.90, ox: 0.31, oz: 0.12, zoom: 0.22, pow: 2.0 }, door: [16, -13] },

  { phase: 'PcP', route: 'Down to the core, reflect', depth: '2,891 km', note: 'A hard floor',
    km: 2891, vp: 13.7, vs: 7.3, q: 312, lead: 'p',
    thick: 6, r: 43, top: 0x1c1614, band: 0xe03c31, wall: 0x16100e, floor: 0x0a0807,
    terr: { amp: 18, rot: 3.40, ox: 0.62, oz: 0.44, zoom: 0.15, pow: 2.2 }, door: [21, 11] },

  // path-averaged on purpose: SKS is shear in the mantle and pressure in the
  // core, so half its journey carries no shear at all
  { phase: 'SKS', route: 'Shear in, pressure across, shear out', depth: '2,891 km', note: 'Where shear dies',
    km: 2891, vp: 10.9, vs: 3.6, q: 312, lead: 's',
    thick: 6, r: 41, top: 0x14706a, band: 0x3fa648, wall: 0x0f534f, floor: 0x0a3a37,
    terr: { amp: 20, rot: 5.05, ox: 0.18, oz: 0.73, zoom: 0.20, pow: 1.7 }, bands: true, door: [14, -17] },

  // the liquid one: no heightmap could describe it, so it's a shader
  // vs is 0 because it is 0: a liquid has no shear strength. The shear voice
  // in the audio goes silent here for that reason and no other.
  { phase: 'PKP', route: 'Across the liquid core', depth: '~5,000 km', note: 'Nothing holds shape',
    km: 5000, vp: 10.0, vs: 0, q: 2000, lead: 'p',
    thick: 14, r: 38, top: 0x1a0a0c, band: 0xe8622a, wall: 0x241013, floor: 0x12070a,
    terr: { amp: 0, rot: 0, ox: 0, oz: 0, zoom: 1, pow: 1 }, liquid: true, door: [17, 5] },

  // Qμ ≈ 85: the inner core is the most attenuating region in the Earth, so
  // the deepest layer is also the deadest-sounding. That is not a mistake.
  { phase: 'PKIKP', route: 'All the way through', depth: '6,371 km', note: 'The centre',
    km: 6371, vp: 11.26, vs: 3.67, q: 85, lead: 'p',
    // mid-tone, not the cream itself: lit by a 1.15 key the cream clips to flat
    // white and the relief disappears. The peak tint carries it back up.
    thick: 16, r: 34, top: 0x9c8a66, band: 0xf2c040, wall: 0x7a6c50, floor: 0x5a4f3a,
    // a tighter sample: this disc is the smallest, so a wide patch would give
    // it one broad swell instead of a range
    terr: { amp: 22, rot: 4.10, ox: 0.45, oz: 0.58, zoom: 0.32, pow: 1.7 }, minerals: true },
];

const infoFor = (spec: LayerSpec, i: number): LayerInfo => ({
  phase: spec.phase, route: spec.route, depth: spec.depth, note: spec.note,
  km: spec.km, vp: spec.vp, vs: spec.vs, q: spec.q, lead: spec.lead,
  index: i + 1, count: LAYERS.length,
});

const LAMINAE = [0xe03c31, 0xf0a028, 0x3fa648, 0x14706a, 0x2b6fb0, 0x5a54b8, 0xd94f7f];

// --- terrain source: swapped in once the heightmap image decodes -----------
const HM: { data: Uint8ClampedArray | null; w: number; h: number } = { data: null, w: 0, h: 0 };

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);
const smooth = (t: number) => t * t * (3 - 2 * t);
/** Mirror-folds a coordinate into 0..1, so offsets can roam without a seam. */
const fold = (t: number) => { const m = Math.abs(t) % 2; return m > 1 ? 2 - m : m; };

function hAt(u: number, v: number) {
  if (HM.data) {
    // bilinear: a layer may sample only a 60-pixel window of the map, and
    // nearest-neighbour there would terrace the slopes into staircases
    const fx = fold(u) * (HM.w - 1), fy = fold(v) * (HM.h - 1);
    const x0 = Math.min(HM.w - 2, fx | 0), y0 = Math.min(HM.h - 2, fy | 0);
    const tx = fx - x0, ty = fy - y0;
    const px = (x: number, y: number) => HM.data![(y * HM.w + x) * 4] / 255;
    const a = px(x0, y0) + (px(x0 + 1, y0) - px(x0, y0)) * tx;
    const b = px(x0, y0 + 1) + (px(x0 + 1, y0 + 1) - px(x0, y0 + 1)) * tx;
    return a + (b - a) * ty;
  }
  const px = (fold(u) - 0.5) * 90, pz = (fold(v) - 0.5) * 90;
  return 0.5 + (0.5 * (Math.sin(px * 0.07) * Math.cos(pz * 0.085)
    + Math.sin(px * 0.15 + 1.2) * Math.cos(pz * 0.13) * 0.45
    + Math.sin(px * 0.31) * Math.cos(pz * 0.27 + 2) * 0.2)) / 1.65;
}

/** A layer's terrain in world space: what to sample, and where to stay flat. */
type Ground = { t: Terr; R: number; flats: [number, number][]; lo: number; hi: number };

/** The raw 0..1 heightmap reading under a point, before any shaping. */
function sample(x: number, z: number, g: Ground) {
  const { t, R } = g;
  const c = Math.cos(t.rot), s = Math.sin(t.rot);
  const u = ((x * c - z * s) / R) * t.zoom, v = ((x * s + z * c) / R) * t.zoom;
  return hAt((u + 1) / 2 + t.ox, (v + 1) / 2 + t.oz);
}

/**
 * Each layer samples a different patch of the map, and patches differ wildly in
 * how much relief they hold — one lands on a ridge, the next in a floodplain.
 * Stretching every layer's own range back to 0..1 means each one gets its full
 * height whichever patch it drew.
 */
function calibrate(g: Ground) {
  let lo = 1, hi = 0;
  for (let i = 0; i < 48; i++)
    for (let j = 0; j < 48; j++) {
      const x = ((i / 47) * 2 - 1) * g.R, z = ((j / 47) * 2 - 1) * g.R;
      if (x * x + z * z > g.R * g.R) continue;
      const v = sample(x, z, g);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  g.lo = lo; g.hi = Math.max(hi, lo + 1e-3);
}

/**
 * Height of the terrain at (x, z) on one layer.
 *
 *   sample  — the heightmap, rotated and offset so this layer gets its own patch
 *   pow     — pushes the valleys down and leaves the ridges, which is what makes
 *             it read as mountains rather than as a crumpled sheet
 *   edge    — eases back to zero at the rim, so the range sits on the slab
 *   gate    — flattens a clearing around this layer's door and around the spot
 *             you land on when you fall in from above
 */
function relief(x: number, z: number, g: Ground) {
  const { t, R } = g;
  const d = Math.sqrt(x * x + z * z) / R;
  const edge = smooth(clamp01((0.95 - d) / 0.28));

  let gate = 1;
  for (let i = 0; i < g.flats.length; i++) {
    const fx = x - g.flats[i][0], fz = z - g.flats[i][1];
    const q = Math.sqrt(fx * fx + fz * fz) / (DOOR_R * 2.6);
    gate = Math.min(gate, smooth(clamp01((q - 0.4) / 0.6)));
  }

  const h = Math.pow(clamp01((sample(x, z, g) - g.lo) / (g.hi - g.lo)), t.pow);

  return h * t.amp * edge * gate;
}

const wob = (a: number, seed: number, base: number, amt: number) =>
  base * (1 + amt * (Math.sin(a * 3 + seed) * 0.45 + Math.sin(a * 5 + seed * 2.1) * 0.3 + Math.sin(a * 2 + seed * 3.7) * 0.25));

// ---------------------------------------------------------------------------
// The liquid layer.
//
// Rock can be baked once into vertices, because rock doesn't go anywhere. The
// outer core does, so its surface is computed every frame on the GPU instead:
// four crossing sine waves in the vertex shader, and a drifting noise field in
// the fragment shader for the crust that forms and tears open over the top.
//
// waveAt() exists twice, once here in GLSL and once below in JS, because the
// camera has to float on the same surface the eye is looking at and the CPU
// can't read back what the GPU did. Change one, change the other.
// ---------------------------------------------------------------------------

const CORE_AMP = 2.3, CORE_LIFT = 0.35, WAVE_NORM = 2.9;
const CLOCK = { t: 0 };

const WAVE_GLSL = `
float waveAt(vec2 p, float t) {
  return sin(p.x * 0.085 + t * 0.90)
       + sin(p.y * 0.062 - t * 0.70) * 0.85
       + sin((p.x + p.y) * 0.045 + t * 1.30) * 0.70
       + sin((p.x - p.y) * 0.110 - t * 1.60) * 0.35;
}`;

const waveAt = (x: number, z: number, t: number) =>
  (Math.sin(x * 0.085 + t * 0.90)
    + Math.sin(z * 0.062 - t * 0.70) * 0.85
    + Math.sin((x + z) * 0.045 + t * 1.30) * 0.70
    + Math.sin((x - z) * 0.110 - t * 1.60) * 0.35) / WAVE_NORM;

/** Height of the molten surface at (x, z), matching the vertex shader. */
function liquidY(x: number, z: number, R: number) {
  const taper = smooth(clamp01((1 - Math.sqrt(x * x + z * z) / R) / 0.2));
  return CORE_LIFT + waveAt(x, z, CLOCK.t) * CORE_AMP * taper;
}

const VERT = `
uniform float uTime, uAmp, uR;
varying float vE;
varying vec2 vP;
${WAVE_GLSL}
void main() {
  vec3 p = position;
  // flatten the swell into the basin wall, so the melt never climbs out
  float taper = smoothstep(1.0, 0.80, length(p.xz) / uR);
  float w = waveAt(p.xz, uTime) / ${WAVE_NORM.toFixed(1)};
  p.y += w * uAmp * taper;
  vE = w * 0.5 + 0.5;
  vP = p.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const FRAG = `
precision highp float;
uniform float uTime;
uniform vec3 uDeep, uMid, uHot;
varying float vE;
varying vec2 vP;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return s;
}

void main() {
  // a skin of cooled crust drifts across the melt; the seams between the plates
  // are where the heat shows through, and the swell cracks them wider
  vec2 q = vP * 0.055 + vec2(uTime * 0.013, -uTime * 0.009);
  float n = fbm(q + fbm(q * 1.7) * 0.6);                 // domain warp: lobes, not blobs
  float seam = 1.0 - smoothstep(0.0, 0.15, abs(n - 0.5));

  // a second, finer set of cracks drifting the other way, so the melt still has
  // detail right under your feet and not only out at the horizon
  vec2 q2 = vP * 0.23 + vec2(-uTime * 0.021, uTime * 0.017);
  float fine = 1.0 - smoothstep(0.0, 0.27, abs(fbm(q2) - 0.5));

  float heat = clamp(seam * 0.95 + fine * 0.22 + vE * 0.35 - 0.26, 0.0, 1.0);

  vec3 c = mix(uDeep, uMid, smoothstep(0.08, 0.60, heat));
  c = mix(c, uHot, smoothstep(0.55, 1.0, heat));
  gl_FragColor = vec4(c + uMid * 0.03, 1.0);             // nothing down here is truly cold
}`;

/** The molten surface: a polar disc that the shader moves, with a drain in it. */
function makeLiquid(rim: number[], R: number, door?: [number, number]) {
  const N = rim.length, RINGS = 48;
  const pos: number[] = [], idx: number[] = [];
  for (let j = 0; j <= RINGS; j++)
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2, rr = rim[i] * (j / RINGS);
      pos.push(Math.cos(a) * rr, 0, Math.sin(a) * rr);
    }
  // the door is a hole in the melt too, or you'd walk on lava over open air
  const dx = door ? door[0] : 1e9, dz = door ? door[1] : 1e9;
  const open = (a: number, b: number, c: number) => {
    const x = (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3;
    const z = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3;
    return (x - dx) ** 2 + (z - dz) ** 2 >= DOOR_R ** 2;
  };
  for (let j = 0; j < RINGS; j++)
    for (let i = 0; i < N; i++) {
      const a0 = j * N + i, a1 = j * N + ((i + 1) % N);
      const b0 = (j + 1) * N + i, b1 = (j + 1) * N + ((i + 1) % N);
      if (open(a0, a1, b1)) idx.push(a0, a1, b1);
      if (open(a0, b1, b0)) idx.push(a0, b1, b0);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAmp: { value: CORE_AMP },
      uR: { value: R },
      uDeep: { value: new THREE.Color(0x200a10) },
      uMid: { value: new THREE.Color(0xc93a1a) },
      uHot: { value: new THREE.Color(0xffd166) },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = CORE_LIFT;
  return { mesh, mat };
}

type Built = {
  grp: THREE.Group; mesh: THREE.Mesh; spec: LayerSpec;
  topY: number; rim: number[]; g: Ground; caps: number; ring?: THREE.Mesh;
};

/** One stratum: relief top, contact band, cut face, floor — with a door hole. */
function makeSlab(spec: LayerSpec, seed: number, topY: number, flats: [number, number][]): Built {
  // every layer is terrain now, so every layer needs the mesh for it: 16 rings
  // across a 512-sample heightmap throws away almost all of it and reads flat
  const N = 200, RINGS = 64;
  const R = spec.r, th = spec.thick;
  const g: Ground = { t: spec.terr, R, flats, lo: 0, hi: 1 };
  calibrate(g);
  const rim: number[] = [];
  for (let i = 0; i < N; i++) rim.push(wob((i / N) * Math.PI * 2, seed, R, 0.16));
  const dx = spec.door ? spec.door[0] : 1e9, dz = spec.door ? spec.door[1] : 1e9;
  const bandY = -th * 0.22, botY = -th;

  const pos: number[] = [], idx: number[] = [], col: number[] = [], groups: number[][] = [];
  const push = (x: number, y: number, z: number, c: THREE.Color) => { pos.push(x, y, z); col.push(c.r, c.g, c.b); };
  const cTop = new THREE.Color(spec.top), cBand = new THREE.Color(spec.band),
        cWall = new THREE.Color(spec.wall), cFloor = new THREE.Color(spec.floor);
  // Peaks run paler than the valleys, which is most of what sells the relief.
  // Ranging from a darkened valley rather than from the base colour keeps the
  // contrast on a pale layer like PKIKP, where base-to-white is barely a step.
  const cLow = new THREE.Color(spec.top).multiplyScalar(0.55);
  const cPeak = new THREE.Color(spec.top).lerp(new THREE.Color(0xFFF7EC), 0.45);
  const overDoor = (x: number, z: number) => (x - dx) ** 2 + (z - dz) ** 2 < DOOR_R ** 2;
  const cen = (a: number, b: number, c: number): [number, number] =>
    [(pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3, (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3];

  // amp is 0 on the liquid layer, so guard the divide before it poisons a colour
  const span = Math.max(1e-3, spec.terr.amp * 0.8);
  const tint = (y: number) => cLow.clone().lerp(cPeak, Math.pow(clamp01(y / span), 1.25));

  const ringStart: number[] = [];
  for (let j = 0; j <= RINGS; j++) {
    ringStart.push(pos.length / 3);
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2, t = j / RINGS, rr = rim[i] * t;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      const y = relief(x, z, g);
      push(x, y, z, tint(y));
    }
  }
  const caps = pos.length / 3;        // where the top cap ends, for re-displacement

  let tc = 0;
  for (let j = 0; j < RINGS; j++)
    for (let i = 0; i < N; i++) {
      const a0 = ringStart[j] + i, a1 = ringStart[j] + ((i + 1) % N);
      const b0 = ringStart[j + 1] + i, b1 = ringStart[j + 1] + ((i + 1) % N);
      const c1 = cen(a0, a1, b1); if (!overDoor(c1[0], c1[1])) { idx.push(a0, a1, b1); tc += 3; }
      const c2 = cen(a0, b1, b0); if (!overDoor(c2[0], c2[1])) { idx.push(a0, b1, b0); tc += 3; }
    }
  groups.push([0, tc, 0]);

  const edge = ringStart[RINGS], bandRing = pos.length / 3;
  for (let i = 0; i < N; i++) { const a = (i / N) * Math.PI * 2; push(Math.cos(a) * rim[i], bandY, Math.sin(a) * rim[i], cBand); }
  const bs = idx.length; let bc = 0;
  for (let i = 0; i < N; i++) {
    const p0 = edge + i, p1 = edge + ((i + 1) % N), q0 = bandRing + i, q1 = bandRing + ((i + 1) % N);
    idx.push(p0, q1, p1, p0, q0, q1); bc += 6;
  }
  groups.push([bs, bc, 1]);

  const ROWS = spec.bands ? LAMINAE.length : 2;
  const rowStart = [bandRing];
  for (let k = 1; k <= ROWS; k++) {
    rowStart.push(pos.length / 3);
    const yy = bandY + (botY - bandY) * (k / ROWS);
    const cc = spec.bands ? new THREE.Color(LAMINAE[(k - 1) % LAMINAE.length]) : cWall;
    for (let i = 0; i < N; i++) { const a = (i / N) * Math.PI * 2; push(Math.cos(a) * rim[i], yy, Math.sin(a) * rim[i], cc); }
  }
  const ws = idx.length; let wc = 0;
  for (let k = 0; k < ROWS; k++)
    for (let i = 0; i < N; i++) {
      const u0 = rowStart[k] + i, u1 = rowStart[k] + ((i + 1) % N);
      const v0 = rowStart[k + 1] + i, v1 = rowStart[k + 1] + ((i + 1) % N);
      idx.push(u0, v1, u1, u0, v0, v1); wc += 6;
    }
  groups.push([ws, wc, 2]);

  const fRing: number[] = [];
  for (let j = 0; j <= 6; j++) {
    fRing.push(pos.length / 3);
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2, rr = rim[i] * (j / 6);
      push(Math.cos(a) * rr, botY, Math.sin(a) * rr, cFloor);
    }
  }
  const fs = idx.length; let fc = 0;
  for (let j = 0; j < 6; j++)
    for (let i = 0; i < N; i++) {
      const g0 = fRing[j] + i, g1 = fRing[j] + ((i + 1) % N);
      const h0 = fRing[j + 1] + i, h1 = fRing[j + 1] + ((i + 1) % N);
      const d1 = cen(g0, h1, g1); if (!overDoor(d1[0], d1[1])) { idx.push(g0, h1, g1); fc += 3; }
      const d2 = cen(g0, h0, h1); if (!overDoor(d2[0], d2[1])) { idx.push(g0, h0, h1); fc += 3; }
    }
  groups.push([fs, fc, 3]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  groups.forEach(([s, c, m]) => geo.addGroup(s, c, m));
  geo.computeVertexNormals();
  const mats = [0, 1, 2, 3].map(() => new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  const mesh = new THREE.Mesh(geo, mats);
  mesh.position.y = topY;

  const grp = new THREE.Group();
  grp.add(mesh);
  let ring: THREE.Mesh | undefined;      // kept so standing on it can light it

  if (spec.door) {
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(DOOR_R, DOOR_R, th + 0.1, 40, 1, true),
      new THREE.MeshLambertMaterial({ color: spec.floor, side: THREE.DoubleSide }));
    shaft.position.set(dx, topY - th / 2, dz); grp.add(shaft);
    ring = new THREE.Mesh(
      new THREE.TorusGeometry(DOOR_R, 0.34, 10, 48),
      new THREE.MeshLambertMaterial({ color: spec.band, emissive: new THREE.Color(spec.band).multiplyScalar(0.45) }));
    ring.rotation.x = Math.PI / 2; ring.position.set(dx, topY + 0.12, dz); grp.add(ring);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(DOOR_R * 0.82, DOOR_R * 0.82, GAP * 0.9, 28, 1, true),
      new THREE.MeshBasicMaterial({ color: spec.band, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false }));
    beam.position.set(dx, topY + GAP * 0.45, dz); grp.add(beam);
  }

  if (spec.minerals) {
    for (let p = 0; p < 16; p++) {
      const pa = Math.random() * Math.PI * 2, pr = 6 + Math.random() * 28;
      const mx = Math.cos(pa) * pr, mz = Math.sin(pa) * pr;
      if ((mx - dx) ** 2 + (mz - dz) ** 2 < 64) continue;
      const my = topY + relief(mx, mz, g);           // sit on the ground, not through it
      if (p % 2) {
        const pool = new THREE.Mesh(new THREE.CircleGeometry(1.4 + Math.random() * 2.6, 22),
          new THREE.MeshLambertMaterial({ color: 0x3fc7d4, emissive: 0x0e6b78 }));
        pool.rotation.x = -Math.PI / 2; pool.position.set(mx, my + 0.08, mz); grp.add(pool);
      } else {
        const hgt = 2 + Math.random() * 5;
        const sp = new THREE.Mesh(new THREE.ConeGeometry(0.7 + Math.random(), hgt, 7),
          new THREE.MeshLambertMaterial({ color: 0xe8622a }));
        sp.position.set(mx, my + hgt / 2, mz); grp.add(sp);
      }
    }
  }
  return { grp, mesh, spec, topY, rim, g, caps, ring };
}

function buildBlock() {
  const group = new THREE.Group();
  const built: Built[] = [];
  const mats: THREE.ShaderMaterial[] = [];
  let yy = 0;
  LAYERS.forEach((spec, i) => {
    // keep a clearing around this layer's own door, around where you land when
    // you fall in from above, and around where you first stand
    const flats: [number, number][] = [];
    const a = Math.atan2(spec.door?.[1] ?? 0, spec.door?.[0] ?? 0);   // the spawn, at the rim
    const spawn: [number, number] = [Math.cos(a) * spec.r * 0.9, Math.sin(a) * spec.r * 0.9];
    flats.push(spawn);
    if (spec.door) {
      flats.push(spec.door);
      // and two more between them, so there's a walkable corridor from where
      // you land to the door instead of a ridge in the way
      for (const k of [0.34, 0.67])
        flats.push([spawn[0] + (spec.door[0] - spawn[0]) * k,
                    spawn[1] + (spec.door[1] - spawn[1]) * k]);
    }
    const above = LAYERS[i - 1];
    if (above?.door) flats.push(above.door);

    const s = makeSlab(spec, i * 2.7 + 1.1, yy, flats);

    if (spec.liquid) {
      // the slab supplies the basin — wobbled rim, cut face, floor — and the
      // shader disc is the melt sitting in it
      const { mesh, mat } = makeLiquid(s.rim, spec.r, spec.door);
      mesh.position.y += s.topY;
      s.grp.add(mesh);
      mats.push(mat);
      // Light from the melt, confined to the melt's own basin. Nothing casts
      // shadows here, so an unrestricted point light shines straight up through
      // the rock above and flattens it — layer 2 keeps it where it belongs.
      s.mesh.layers.enable(2);
      for (const [c, i, x, z] of [[0xff7a2f, 1400, 0, 0], [0xff4d1a, 700, spec.r * 0.5, -spec.r * 0.4]] as const) {
        const lamp = new THREE.PointLight(c, i, GAP * 4, 2);   // r155+ lights are physical: 1/d²
        lamp.position.set(x, s.topY + 5, z);
        lamp.layers.set(2);
        s.grp.add(lamp);
      }

      // and the floor of the layer above catches it, so you see the glow from
      // up there without the light itself reaching that far
      const above = built[built.length - 1];
      if (above) {
        const slabMats = above.mesh.material as THREE.MeshLambertMaterial[];
        slabMats[3].emissive = new THREE.Color(0x5e2008);
      }
    }

    built.push(s); group.add(s.grp);
    yy -= spec.thick + GAP;
  });
  // frame the real extent: the summit's peaks down to the core's floor
  const top = LAYERS[0].terr.amp * 0.9;
  const bottom = yy + GAP;
  return { group, built, mats, mid: (top + bottom) / 2, span: top - bottom };
}

const rimAt = (L: Built, ang: number) => {
  const n = L.rim.length;
  return L.rim[Math.floor((((ang / (Math.PI * 2)) * n) % n + n) % n)];
};
const groundY = (L: Built, x: number, z: number) =>
  L.topY + (L.spec.liquid ? liquidY(x, z, L.spec.r) : relief(x, z, L.g));

/**
 * You don't stand on the melt, you drift above it. At eye height the surface
 * is all grazing angle and the plates collapse into a line at the horizon;
 * from a few metres up you can actually see them move.
 */
const eyeOn = (L: Built) => (L.spec.liquid ? 6 : EYE);

// --- the drop ---------------------------------------------------------------
// Standing on a ring arms it; a key takes you down. Set AUTO_DROP true if you'd
// rather fall the moment you touch one, with no key at all.
const DROP_KEYS = ['f', ' ', 'enter'];
const AUTO_DROP = false;
const DROP_PUSH = 3;            // initial downward shove, so it doesn't drift
const PAD = DOOR_R * 3;         // "near the ring" — generous on purpose

/** Are you near enough to this layer's ring for it to light up? */
function onPad(L: Built, x: number, z: number) {
  if (!L.spec.door) return false;
  const dx = x - L.spec.door[0], dz = z - L.spec.door[1];
  return dx * dx + dz * dz < PAD * PAD;
}

/** Light the ring up while you're on it, so the key prompt has something to point at. */
function armRing(L: Built, hot: boolean) {
  if (!L.ring) return;
  const m = L.ring.material as THREE.MeshLambertMaterial;
  m.emissive.set(L.spec.band).multiplyScalar(hot ? 1 : 0.45);
  L.ring.scale.setScalar(hot ? 1.14 : 1);
}

/** Drives the camera: orbiting outside, walking and falling inside. */
function Navigator({ built, mid, span, block, onLayer, onReady }: {
  built: Built[]; mid: number; span: number; block: THREE.Group;
  onLayer?: (info: LayerInfo) => void;
  onReady?: (ready: boolean) => void;
}) {
  const { camera, gl } = useThree();
  const report = useRef(onLayer);
  report.current = onLayer;
  const prompt = useRef(onReady);
  prompt.current = onReady;
  const far = span * 1.25;
  const s = useRef({
    mode: 'out' as 'out' | 'in', layer: 0, falling: false, vy: 0, armed: false,
    px: 0, pz: -26, py: 0,
    dist: far, want: far, theta: 0.7, phi: 1.16, wantT: 0.7, wantP: 1.16,
    yaw: 0, pitch: 0, dragging: false, lx: 0, ly: 0,
    keys: {} as Record<string, boolean>,
  });

  useEffect(() => {
    const st = s.current;
    const el = gl.domElement;

    const enter = (n: number) => {
      const L = built[n], d = L.spec.door ?? [0, 0];
      const a = Math.atan2(d[1], d[0]);          // stand at the rim on the door's side
      const r = rimAt(L, a) * 0.93;
      arm(false);                                // cool the ring you were on
      st.mode = 'in'; st.layer = n; st.falling = false; st.vy = 0;
      st.px = Math.cos(a) * r; st.pz = Math.sin(a) * r;
      st.py = groundY(L, st.px, st.pz) + eyeOn(L);
      st.yaw = Math.atan2(-(d[0] - st.px), -(d[1] - st.pz));
      st.pitch = -0.1;
      report.current?.(infoFor(L.spec, n));
    };
    /** Single place that owns the armed state, so the ring and the HUD agree. */
    const arm = (on: boolean) => {
      if (st.armed === on) return;
      st.armed = on;
      armRing(built[st.layer], on);
      prompt.current?.(on);
    };

    /**
     * Step off the edge. Works anywhere on a layer that has a door: near the
     * ring you drop where you stand, further off you're pulled onto it first.
     * A press that does nothing is worse than a press that moves you.
     */
    const drop = () => {
      if (st.mode !== 'in' || st.falling) return;
      const L = built[st.layer];
      if (!L.spec.door || !built[st.layer + 1]) return;   // nothing below the centre
      st.px = L.spec.door[0];
      st.pz = L.spec.door[1];
      arm(false);
      st.falling = true;
      st.vy = -DROP_PUSH;
    };

    const leave = () => { st.mode = 'out'; arm(false); report.current?.(null); };

    const onDown = (e: PointerEvent) => { st.dragging = true; st.lx = e.clientX; st.ly = e.clientY; };
    const onUp = () => { st.dragging = false; };
    const onMove = (e: PointerEvent) => {
      if (!st.dragging || gl.xr.isPresenting) return;
      const dx = e.clientX - st.lx, dy = e.clientY - st.ly;
      st.lx = e.clientX; st.ly = e.clientY;
      if (st.mode === 'out') {
        st.wantT -= dx * 0.006;
        st.wantP = Math.max(0.2, Math.min(2.6, st.wantP - dy * 0.006));
      } else {
        st.yaw -= dx * 0.005;
        st.pitch = Math.max(-1.3, Math.min(1.3, st.pitch - dy * 0.005));
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (st.mode !== 'out') return;
      const k = Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 120);
      st.want = Math.max(34, Math.min(span * 4, st.want + k * 0.22));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      st.keys[k] = true;
      if (k === 'e') st.mode === 'out' ? enter(0) : leave();
      if (k === 'escape' && st.mode === 'in') leave();
      if (DROP_KEYS.includes(k)) {
        if (st.mode === 'out') { enter(0); return; }
        e.preventDefault();       // space would otherwise scroll the page
        drop();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => { st.keys[e.key.toLowerCase()] = false; };

    el.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('wheel', onWheel);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [built, gl, span]);

  useFrame((_, raw) => {
    const st = s.current;
    const dt = Math.min(raw, 0.05);
    if (gl.xr.isPresenting) return;      // let the headset drive the camera

    if (st.mode === 'out') {
      st.dist += (st.want - st.dist) * (1 - Math.pow(0.004, dt));
      st.theta += (st.wantT - st.theta) * (1 - Math.pow(0.01, dt));
      st.phi += (st.wantP - st.phi) * (1 - Math.pow(0.01, dt));
      block.rotation.y += dt * 0.035;
      camera.position.set(
        st.dist * Math.sin(st.phi) * Math.cos(st.theta),
        mid + st.dist * Math.cos(st.phi) * 0.75,
        st.dist * Math.sin(st.phi) * Math.sin(st.theta));
      camera.lookAt(0, mid, 0);
      return;
    }

    const L = built[st.layer];
    if (st.falling) {
      st.vy -= 58 * dt; st.py += st.vy * dt;
      const nxt = built[st.layer + 1];
      if (nxt && st.py <= groundY(nxt, st.px, st.pz) + eyeOn(nxt)) {
        st.layer++;
        st.py = groundY(built[st.layer], st.px, st.pz) + eyeOn(built[st.layer]);
        st.falling = false; st.vy = 0;
        report.current?.(infoFor(built[st.layer].spec, st.layer));
      }
    } else {
      const wade = L.spec.liquid ? 0.45 : 1;          // the melt drags
      const sp = (st.keys['shift'] ? 20 : 11) * wade * dt;
      const fx = -Math.sin(st.yaw), fz = -Math.cos(st.yaw);
      let mx = 0, mz = 0;
      if (st.keys['w'] || st.keys['arrowup']) { mx += fx; mz += fz; }
      if (st.keys['s'] || st.keys['arrowdown']) { mx -= fx; mz -= fz; }
      if (st.keys['a'] || st.keys['arrowleft']) { mx += fz; mz -= fx; }
      if (st.keys['d'] || st.keys['arrowright']) { mx -= fz; mz += fx; }
      const ml = Math.hypot(mx, mz);
      if (ml > 0) { st.px += (mx / ml) * sp; st.pz += (mz / ml) * sp; }
      const ang = Math.atan2(st.pz, st.px), lim = rimAt(L, ang) * 0.93, dd = Math.hypot(st.px, st.pz);
      if (dd > lim) { st.px *= lim / dd; st.pz *= lim / dd; }
      st.py = groundY(L, st.px, st.pz) + eyeOn(L);

      // standing on the ring arms it; the key in onKeyDown is what drops you
      const over = onPad(L, st.px, st.pz) && !!built[st.layer + 1];
      if (over !== st.armed) {
        st.armed = over;
        armRing(L, over);
        prompt.current?.(over);
      }
      if (over && AUTO_DROP) { st.falling = true; st.vy = -DROP_PUSH; }
    }
    camera.position.set(st.px, st.py, st.pz);
    camera.rotation.set(st.pitch, st.yaw, 0, 'YXZ');
  });

  return null;
}

/**
 * One clock for the melt. Separate from Navigator because Navigator hands the
 * camera to the headset in XR and stops early — the core has to keep moving.
 */
function Tick({ mats }: { mats: THREE.ShaderMaterial[] }) {
  useFrame((_, dt) => {
    CLOCK.t += Math.min(dt, 0.05);
    for (const m of mats) m.uniforms.uTime.value = CLOCK.t;
  });
  return null;
}

type SceneProps = {
  onLayer?: (info: LayerInfo) => void;
  onReady?: (ready: boolean) => void;      // true while you're standing on a ring
  [key: string]: unknown;
};

export function Scene({ onLayer, onReady }: SceneProps = {}) {
  const { group, built, mats, mid, span } = useMemo(() => buildBlock(), []);

  // real terrain, if public/heightmap.png is there — redisplace every layer
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      HM.data = ctx.getImageData(0, 0, img.width, img.height).data;
      HM.w = img.width; HM.h = img.height;

      for (const L of built) {
        if (L.spec.liquid) continue;     // the melt is the shader's, not the map's
        calibrate(L.g);                  // the real data has its own range
        const geo = L.mesh.geometry;
        const ps = geo.attributes.position as THREE.BufferAttribute;
        const cs = geo.attributes.color as THREE.BufferAttribute;
        const cLow = new THREE.Color(L.spec.top).multiplyScalar(0.55);
        const cPeak = new THREE.Color(L.spec.top).lerp(new THREE.Color(0xFFF7EC), 0.45);
        for (let i = 0; i < L.caps; i++) {
          const y = relief(ps.getX(i), ps.getZ(i), L.g);
          ps.setY(i, y);
          const k = Math.pow(clamp01(y / Math.max(1e-3, L.g.t.amp * 0.8)), 1.25);
          const col = cLow.clone().lerp(cPeak, k);
          cs.setXYZ(i, col.r, col.g, col.b);
        }
        ps.needsUpdate = true; cs.needsUpdate = true;
        geo.computeVertexNormals();
      }
    };
    img.src = '/heightmap.png';
  }, [built]);

  return (
    <>
      <color attach="background" args={['#000000']} />
      <fog attach="fog" args={['#000000', span * 0.9, span * 3.4]} />
      <ambientLight intensity={0.5} color="#F6F0E4" />
      <directionalLight position={[60, 120, 40]} intensity={1.15} color="#FFF6E8" />
      <directionalLight position={[-50, -20, -40]} intensity={0.3} color="#A89BD8" />
      <primitive object={group} />
      <Tick mats={mats} />
      <Navigator built={built} mid={mid} span={span} block={group} onLayer={onLayer} onReady={onReady} />
    </>
  );
}

export default Scene;