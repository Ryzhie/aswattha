// ZettelFlow graph camera — ported from the plugin's `E2e` / `mV` / `T2e` /
// `C2e` / `M2e` / `RSt` / `gV` / `$h` / `A2e` / `Cee` / `P2e` / `Mee` / `yV`
// (main.js, ZettelFlow 3.8.5).
//
// One camera holds both the 3D orbit (yaw 0.6, pitch -0.32, dist 820) and the
// flat sheet (`flat: true`), exactly as ZF's Explore graph does. The projection
// matrix is built in one pass (look-at × perspective) and the same matrix drives
// the shaders, the Canvas2D fallback, picking and labels.

export const ZF_FOV = 2 * Math.atan(0.526);
export const ZF_NEAR = 4;
export const ZF_FAR = 40000;
export const ZF_DIST_BASE = 820 * 1.05;
export const PITCH_LIMIT = 1.45;
export const ZOOM_MIN = 60;

export interface Cam3 {
  yaw: number;
  pitch: number;
  dist: number;
  tx: number;
  ty: number;
  tz: number;
  flat: boolean;
}

export type CamGoal = Partial<Cam3>;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function defaultCamera(flat = false): Cam3 {
  return { yaw: 0.6, pitch: -0.32, dist: 820, tx: 0, ty: 0, tz: 0, flat };
}

export function cloneCam(c: Cam3): Cam3 {
  return { yaw: c.yaw, pitch: c.pitch, dist: c.dist, tx: c.tx, ty: c.ty, tz: c.tz, flat: c.flat };
}

/** World radius the layout is built around (`yV`). */
export function layoutRadius(n: number): number {
  return 140 + 22 * Math.sqrt(Math.max(1, n));
}

/** Flat-sheet pixels per world unit (`mV`). */
export function flatScale(cam: Cam3): number {
  return ZF_DIST_BASE / Math.max(1, cam.dist);
}

/** Adaptive vertical FOV (`T2e`): never narrower than 55.5°. */
export function fovFor(dist: number, pixel: number): number {
  return pixel <= dist ? ZF_FOV : 2 * Math.atan(Math.tan(ZF_FOV / 2) * (pixel / Math.max(1, dist)));
}

/** Focal length in pixels (`C2e`). */
export function focalFor(dist: number, pixel: number): number {
  return pixel / 2 / Math.tan(fovFor(dist, pixel) / 2);
}

/** Pixel focal of the projection as built by `buildMatrix` (W49): both axes
 *  scale by T·(h/2), where T = 1/tan(fovFor(w, h)/2). This is the number that
 *  converts a pixel offset at the target plane into world units. */
export function pixelFocal(w: number, h: number): number {
  return Math.max(1, h) / 2 / Math.tan(fovFor(Math.max(1, w), Math.max(1, h)) / 2);
}

/** `u_focal` for the sprite shaders (`M2e`). */
export function focalForView(cam: Cam3, w: number, h: number): number {
  if (cam.flat) return flatScale(cam);
  return focalFor(Math.max(1, w), Math.max(1, h));
}

/** Eye position (`RSt`). */
export function eyeOf(cam: Cam3, out = new Float32Array(3)): Float32Array {
  const cp = Math.cos(cam.pitch);
  out[0] = cam.tx + cam.dist * cp * Math.sin(cam.yaw);
  out[1] = cam.ty - cam.dist * Math.sin(cam.pitch);
  out[2] = cam.tz + cam.dist * cp * Math.cos(cam.yaw);
  return out;
}

/** View-projection matrix (`gV`), column-major, written into `out`. */
export function buildMatrix(cam: Cam3, w: number, h: number, out: Float32Array): Float32Array {
  const i = Math.max(1, w);
  const o = Math.max(1, h);
  if (cam.flat) {
    const N = flatScale(cam);
    const L = (2 * N) / i;
    const H = (2 * N) / o;
    out.fill(0);
    out[0] = L;
    out[9] = -H;
    out[12] = -cam.tx * L;
    out[13] = cam.tz * H;
    out[15] = 1;
    return out;
  }
  const eye = eyeOf(cam);
  const a = eye[0];
  const s = eye[1];
  const l = eye[2];
  let c = cam.tx - a;
  let u = cam.ty - s;
  let d = cam.tz - l;
  const hlen = Math.hypot(c, u, d) || 1;
  c /= hlen;
  u /= hlen;
  d /= hlen;
  let f = -d;
  let g = c;
  const vlen = Math.hypot(f, g) || 1;
  f /= vlen;
  g /= vlen;
  const _ = 0;
  const y = _ * d - g * u;
  const b = g * c - f * d;
  const wv = f * u - _ * c;
  const x = -(f * a + _ * s + g * l);
  const S = -(y * a + b * s + wv * l);
  const k = c * a + u * s + d * l;
  const T = 1 / Math.tan(fovFor(i, o) / 2);
  const C = i / o;
  const M = T / C;
  const A = (ZF_FAR + ZF_NEAR) / (ZF_NEAR - ZF_FAR);
  const P = (2 * ZF_FAR * ZF_NEAR) / (ZF_NEAR - ZF_FAR);
  out[0] = M * f;
  out[1] = T * y;
  out[2] = A * -c;
  out[3] = c;
  out[4] = M * _;
  out[5] = T * b;
  out[6] = A * -u;
  out[7] = u;
  out[8] = M * g;
  out[9] = T * wv;
  out[10] = A * -d;
  out[11] = d;
  out[12] = M * x;
  out[13] = T * S;
  out[14] = A * k + P;
  out[15] = -k;
  return out;
}

export interface Projected {
  x: number;
  y: number;
  depth: number;
  scale: number;
}

/** Project a world point through the matrix into stage pixels (`$h`). */
export function projectPoint(
  m: Float32Array,
  cam: Cam3,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
): Projected | null {
  const s = m[0] * x + m[4] * y + m[8] * z + m[12];
  const l = m[1] * x + m[5] * y + m[9] * z + m[13];
  const c = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (cam.flat) {
    return { x: (s * 0.5 + 0.5) * w, y: (0.5 - l * 0.5) * h, depth: 0, scale: flatScale(cam) };
  }
  if (c < ZF_NEAR) return null;
  return {
    x: (s / c * 0.5 + 0.5) * w,
    y: (0.5 - (l / c) * 0.5) * h,
    depth: c,
    scale: focalFor(w, h) / c,
  };
}

export interface FrameOptions {
  shift?: number;
  min?: number;
}

/** Frame a set of positions (`A2e`). `positions` holds xyz triples for `count` points. */
export function frameCamera(
  cam: Cam3,
  positions: Float32Array,
  count: number,
  opts: FrameOptions = {},
): CamGoal | null {
  if (count === 0) return null;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < count; i++) {
    sx += positions[i * 3];
    sy += positions[i * 3 + 1];
    sz += positions[i * 3 + 2];
  }
  const cx = sx / count;
  const cy = sy / count;
  const cz = sz / count;
  const shift = opts.shift ?? 1;
  if (cam.flat) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      const x = positions[i * 3];
      const z = positions[i * 3 + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const span = Math.max(maxX - minX, maxZ - minZ, 80);
    return { tx: (minX + maxX) / 2, tz: (minZ + maxZ) / 2, dist: Math.max(opts.min ?? 260, span * 1.9 * shift) };
  }
  let radius = 0;
  for (let i = 0; i < count; i++) {
    const d = Math.hypot(positions[i * 3] - cx, positions[i * 3 + 1] - cy, positions[i * 3 + 2] - cz);
    if (d > radius) radius = d;
  }
  return { tx: cx, ty: cy, tz: cz, dist: Math.max(opts.min ?? 260, Math.max(40, radius) * 2.25 * shift) };
}

/** Fit the vertical ashvattha tree into the stage (roots at top, tips at bottom). */
export function frameTree(
  cam: Cam3,
  positions: Float32Array,
  count: number,
  w: number,
  h: number,
  opts: FrameOptions = {},
): CamGoal | null {
  if (count === 0) return null;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < count; i++) {
    sx += positions[i * 3];
    sy += positions[i * 3 + 1];
    sz += positions[i * 3 + 2];
  }
  const cx = sx / count;
  const cy = sy / count;
  const cz = sz / count;
  const min = opts.min ?? 300;
  const margin = 0.78;
  const W = Math.max(1, w);
  const H = Math.max(1, h);
  if (cam.flat) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      const x = positions[i * 3];
      const z = positions[i * 3 + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const spanX = Math.max(40, maxX - minX);
    const spanZ = Math.max(40, maxZ - minZ);
    const need = Math.max((spanX * ZF_DIST_BASE) / (W * margin), (spanZ * ZF_DIST_BASE) / (H * margin));
    return { tx: (minX + maxX) / 2, tz: (minZ + maxZ) / 2, dist: Math.max(min, need) };
  }
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const cyw = Math.cos(cam.yaw);
  const syw = Math.sin(cam.yaw);
  const fx = -cp * syw;
  const fy = sp;
  const fz = -cp * cyw;
  const rx = cyw;
  const rz = -syw;
  const ux = syw * sp;
  const uy = cp;
  const uz = cyw * sp;
  const focal = focalFor(W, H);
  let need = 0;
  for (let i = 0; i < count; i++) {
    const dx = positions[i * 3] - cx;
    const dy = positions[i * 3 + 1] - cy;
    const dz = positions[i * 3 + 2] - cz;
    const px = dx * rx + dz * rz;
    const py = dx * ux + dy * uy + dz * uz;
    const pz = dx * fx + dy * fy + dz * fz;
    const dW = (Math.abs(px) * focal) / (W * 0.5 * margin);
    const dH = (Math.abs(py) * focal) / (H * 0.5 * margin);
    need = Math.max(need, dW - pz, dH - pz);
  }
  return { tx: cx, ty: cy, tz: cz, dist: Math.max(min, need) };
}

const CAM_KEYS = ["yaw", "pitch", "dist", "tx", "ty", "tz"] as const;

/** Exponential ease (`Cee`): 1 - 0.0022^(dt/1000) per frame, snaps under 0.5. */
export function easeCamera(cam: Cam3, goal: CamGoal, dtMs: number, instant: boolean): CamGoal | null {
  const k = instant ? 1 : 1 - Math.pow(0.0022, Math.max(0, dtMs) / 1000);
  for (const key of CAM_KEYS) {
    const target = goal[key];
    if (target !== undefined) cam[key] += (target - cam[key]) * k;
  }
  let done = true;
  for (const key of CAM_KEYS) {
    const target = goal[key];
    if (target !== undefined && Math.abs(target - cam[key]) >= 0.5) {
      done = false;
      break;
    }
  }
  if (done) {
    for (const key of CAM_KEYS) {
      const target = goal[key];
      if (target !== undefined) cam[key] = target;
    }
    return null;
  }
  return goal;
}

/** Pointer drag (`P2e`): orbit, pan (shift/middle/right) or flat pan.
 *  W49 conventions: the camera GRABS the content — orbit drags move the
 *  scene with the hand (drag right → the tree spins right), pan moves it
 *  1:1 under the pointer. `panScale` is world-units per pixel for pan
 *  (pass `dist/focalFor(w,h)` for an exact 1:1 feel; the ZF default is
 *  dist/900). */
export function dragCamera(cam: Cam3, from: Cam3, dx: number, dy: number, pan: boolean, panScale?: number): void {
  if (cam.flat) {
    const o = panScale ?? flatScale(cam);
    cam.tx = from.tx - dx / o;
    cam.tz = from.tz - dy / o;
    return;
  }
  if (pan) {
    const o = panScale ?? from.dist / 900;
    const a = Math.cos(from.yaw);
    const s = Math.sin(from.yaw);
    cam.tx = from.tx - dx * a * o;
    cam.tz = from.tz + dx * s * o;
    cam.ty = from.ty + dy * o;
    return;
  }
  // Orbit: content follows the hand. yaw+ moves the eye around the target so
  // the scene slides left, so a right-drag decreases yaw (and a down-drag
  // increases the screen-space-down spin by decreasing pitch).
  cam.yaw = from.yaw - dx * 0.005;
  cam.pitch = clamp(from.pitch - dy * 0.004, -PITCH_LIMIT, PITCH_LIMIT);
}

/** Wheel / pinch zoom (`Mee`). */
export function zoomCamera(cam: Cam3, factor: number, maxDist: number): void {
  cam.dist = clamp(cam.dist * factor, ZOOM_MIN, Math.max(120, maxDist));
}

/** Wheel / pinch zoom anchored at the pointer (W49): the world point under
 *  `px, py` stays under it while `factor` scales the distance. `factor` is
 *  the new-dist / old-dist multiplier. */
export function zoomAtPointer(cam: Cam3, px: number, py: number, w: number, h: number, factor: number, maxDist: number): void {
  const next = clamp(cam.dist * factor, ZOOM_MIN, Math.max(120, maxDist));
  const k = next / Math.max(1, cam.dist);
  if (cam.flat) {
    const N = flatScale(cam);
    cam.tx += ((px - w / 2) * (1 - k)) / N;
    cam.tz += ((h / 2 - py) * (k - 1)) / N;
  } else {
    // Keep the plane through the target pinned: shift the target along the
    // screen right/up world axes by the pointer's offset, scaled by (1 − k).
    const dist = Math.max(1, cam.dist);
    const focal = pixelFocal(w, h);
    const cp = Math.cos(cam.pitch);
    // forward = target − eye, unit
    const fx = -cp * Math.sin(cam.yaw);
    const fy = Math.sin(cam.pitch);
    const fz = -cp * Math.cos(cam.yaw);
    // screen right (unit): (-fz, 0, fx)
    let rx = -fz;
    let rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl;
    rz /= rl;
    // screen up (unit): (-rz·fy, rz·fx − rx·fz, rx·fy)
    let ux = -rz * fy;
    let uy = rz * fx - rx * fz;
    let uz = rx * fy;
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const ax = (px - w / 2) * dist / focal;
    const ay = (h / 2 - py) * dist / focal;
    const g = 1 - k;
    cam.tx += (rx * ax + ux * ay) * g;
    cam.ty += uy * ay * g;
    cam.tz += (rz * ax + uz * ay) * g;
  }
  cam.dist = next;
}

/** Idle spin: ZF adds dt_ms * 5e-5 to yaw while the 20 s spin window is open. */
export function spinCamera(cam: Cam3, dtMs: number): void {
  cam.yaw += dtMs * 5e-5;
}

/** Max zoom-out distance (`yV(n) * 9`). */
export function maxDistFor(n: number): number {
  return layoutRadius(n) * 9;
}
