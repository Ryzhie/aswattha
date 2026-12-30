// Perspective camera (3D) and orthographic map camera (2D) for the Explore graph.
// One exponential settle drives every camera parameter; no springs or tweens.

export const FOV = (42 * Math.PI) / 180;
export const NEAR = 8;
export const FAR = 8000;
export const DIST_MIN = 140;
export const DIST_MAX = 2600;
export const PITCH_LIMIT = 1.45;
export const CAM2_MIN = 0.45;
export const CAM2_MAX = 6.5;
export const ANCHOR_X = 0.545;
export const ANCHOR_Y = 0.535;
export const ZOOM_BASE = 1.16;
export const REF_W = 1208;
export const REF_H = 834;

export interface Cam3 {
  yaw: number;
  pitch: number;
  dist: number;
  tx: number;
  ty: number;
  tz: number;
}

export interface Cam2 {
  x: number;
  y: number;
  zoom: number;
}

export const CAM3_DEFAULT: Cam3 = { yaw: 0.6, pitch: -0.32, dist: 820, tx: 0, ty: 0, tz: 0 };
export const CAM2_DEFAULT: Cam2 = { x: 0, y: 0, zoom: 1 };

export interface CamMatrices {
  eye: Float32Array;
  fwd: Float32Array;
  right: Float32Array;
  up: Float32Array;
  view: Float32Array;
  proj: Float32Array;
  vp: Float32Array;
  f: number;
}

export function makeMatrices(): CamMatrices {
  return {
    eye: new Float32Array(3),
    fwd: new Float32Array(3),
    right: new Float32Array(3),
    up: new Float32Array(3),
    view: new Float32Array(16),
    proj: new Float32Array(16),
    vp: new Float32Array(16),
    f: 1,
  };
}

export function cloneCam3(c: Cam3): Cam3 {
  return { yaw: c.yaw, pitch: c.pitch, dist: c.dist, tx: c.tx, ty: c.ty, tz: c.tz };
}

export function cloneCam2(c: Cam2): Cam2 {
  return { x: c.x, y: c.y, zoom: c.zoom };
}

export function camBasis(c: Cam3, out: { eye: Float32Array; fwd: Float32Array; right: Float32Array; up: Float32Array }): void {
  const cy = Math.cos(c.yaw);
  const sy = Math.sin(c.yaw);
  const cp = Math.cos(c.pitch);
  const sp = Math.sin(c.pitch);
  const dx = sy * cp;
  const dy = sp;
  const dz = cy * cp;
  out.eye[0] = c.tx + dx * c.dist;
  out.eye[1] = c.ty + dy * c.dist;
  out.eye[2] = c.tz + dz * c.dist;
  const fx = -dx;
  const fy = -dy;
  const fz = -dz;
  out.fwd[0] = fx;
  out.fwd[1] = fy;
  out.fwd[2] = fz;
  // Screen-right = normalize(fwd × worldUp), worldUp = (0,1,0).
  let rx = -fz;
  let rz = fx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  out.right[0] = rx;
  out.right[1] = 0;
  out.right[2] = rz;
  // Camera-plane up = right × fwd.
  out.up[0] = -rz * fy;
  out.up[1] = rz * fx - rx * fz;
  out.up[2] = rx * fy;
}

export function mat4Perspective(fovy: number, aspect: number, near: number, far: number, out: Float32Array): void {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  out[0] = f / aspect;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  out[4] = 0;
  out[5] = f;
  out[6] = 0;
  out[7] = 0;
  out[8] = 0;
  out[9] = 0;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[12] = 0;
  out[13] = 0;
  out[14] = 2 * far * near * nf;
  out[15] = 0;
}

export function mat4LookAt(eye: Float32Array, tx: number, ty: number, tz: number, up: Float32Array, out: Float32Array): void {
  let zx = eye[0] - tx;
  let zy = eye[1] - ty;
  let zz = eye[2] - tz;
  let l = Math.hypot(zx, zy, zz) || 1;
  zx /= l;
  zy /= l;
  zz /= l;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  l = Math.hypot(xx, xy, xz) || 1;
  xx /= l;
  xy /= l;
  xz /= l;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
}

export function mat4Mul(a: Float32Array, b: Float32Array, out: Float32Array): void {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
}

export function computeCam3(c: Cam3, W: number, H: number, out: CamMatrices): void {
  camBasis(c, out);
  mat4LookAt(out.eye, c.tx, c.ty, c.tz, out.up, out.view);
  mat4Perspective(FOV, W / H, NEAR, FAR, out.proj);
  mat4Mul(out.proj, out.view, out.vp);
  out.f = out.proj[5] * (H / 2);
}

/** Project a world point through the view-projection matrix into stage pixels.
 *  Writes [x, y, clipW] into `out` and returns false when behind the camera. */
export function projectVPTo(
  vp: Float32Array,
  x: number,
  y: number,
  z: number,
  W: number,
  H: number,
  out: Float32Array,
): boolean {
  const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
  const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (cw <= 0.001) return false;
  out[0] = ((cx / cw) * 0.5 + 0.5) * W;
  out[1] = (1 - ((cy / cw) * 0.5 + 0.5)) * H;
  out[2] = cw;
  return true;
}

export function z2v(zoom: number, W: number, H: number): number {
  return Math.min(W / REF_W, H / REF_H) * ZOOM_BASE * zoom;
}

export function project2DTo(
  n: { x: number; y: number },
  cam: Cam2,
  W: number,
  H: number,
  out: Float32Array,
): void {
  const z = z2v(cam.zoom, W, H);
  out[0] = W * ANCHOR_X + (n.x - cam.x) * z;
  out[1] = H * ANCHOR_Y + (n.y - cam.y) * z;
  out[2] = 0;
}
