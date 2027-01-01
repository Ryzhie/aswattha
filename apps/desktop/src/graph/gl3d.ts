// ZettelFlow WebGL2 graph renderer — ported from the plugin's `Dee` class and
// its four shader pairs `NSt`/`FSt` (nodes), `zSt`/`BSt` (edges), `HSt`/`$St`
// (nebulae), `qSt`/`VSt` (stars) (main.js, ZettelFlow 3.8.5).
//
// The shaders and attribute layouts are verbatim. Instanced quads for nodes,
// edges and nebulae; 260 point stars; painter order: nebula → stars → edges →
// node glow (additive, no depth) → node cores (depth-tested LEQUAL). The
// camera matrix is ZF's own view-projection; positions are world-space.

import type { Cam3 } from "./camera";
import { focalForView } from "./camera";
import type { ZfTheme } from "./color";
import type { Nebulae, PaintBuffers } from "./paint";

export const VS_NODE = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_corner;
layout(location=1) in vec3 a_pos;
layout(location=2) in vec4 a_color;
layout(location=3) in float a_size;
layout(location=4) in float a_glow;
uniform mat4 u_m;
uniform vec2 u_view;
uniform float u_focal;
uniform float u_flat;
uniform float u_glowPass;
out vec2 v_uv;
out vec4 v_color;
out float v_glow;
void main() {
    vec4 clip = u_m * vec4(a_pos, 1.0);
    float scale = u_flat > 0.5 ? u_focal : u_focal / max(clip.w, 1.0);
    float r = a_size * (u_flat > 0.5 ? clamp(scale * 1.05, 0.55, 1.5) : clamp(scale * 1.15, 0.45, 1.7));
    if (u_glowPass > 0.5) r *= 1.0 + 3.6 * a_glow;
    if (a_color.a < 0.004 || r < 0.05 || (u_glowPass > 0.5 && a_glow <= 0.0) || (u_flat < 0.5 && clip.w < 4.0)) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    vec2 offset = a_corner * r * 2.0 / u_view;
    gl_Position = vec4(clip.xy + offset * clip.w, clip.z, clip.w);
    v_uv = a_corner;
    v_color = a_color;
    v_glow = a_glow;
}`;

export const FS_NODE = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_color;
in float v_glow;
uniform float u_glowPass;
uniform float u_dark;
out vec4 o;
void main() {
    float d = length(v_uv);
    if (d > 1.0) discard;
    if (u_glowPass > 0.5) {
        float g = exp(-d * d * 4.5) * (1.0 - smoothstep(0.7, 1.0, d));
        float a = g * v_color.a * (u_dark > 0.5 ? 0.62 : 0.3) * min(1.0, v_glow);
        o = u_dark > 0.5 ? vec4(v_color.rgb * a, 0.0) : vec4(v_color.rgb * a, a);
        return;
    }
    float a = (1.0 - smoothstep(0.76, 1.0, d)) * v_color.a;
    if (a < 0.01) discard;
    o = vec4(v_color.rgb * a, a);
}`;

export const VS_EDGE = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_corner;
layout(location=1) in vec3 a_a;
layout(location=2) in vec3 a_b;
layout(location=3) in vec4 a_color;
layout(location=4) in float a_width;
layout(location=5) in float a_flags;
uniform mat4 u_m;
uniform vec2 u_view;
uniform float u_flat;
out vec4 v_color;
out float v_t;
out float v_len;
out float v_side;
out float v_half;
out float v_flags;
out float v_seed;
void main() {
    vec4 ca = u_m * vec4(a_a, 1.0);
    vec4 cb = u_m * vec4(a_b, 1.0);
    // Behind the camera is a 3D notion: the flat sheet's w is always 1.
    if (a_color.a < 0.004 || a_width <= 0.0 || (u_flat < 0.5 && (ca.w < 4.0 || cb.w < 4.0))) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    vec2 half_view = u_view * 0.5;
    vec2 sa = ca.xy / ca.w * half_view;
    vec2 sb = cb.xy / cb.w * half_view;
    vec2 dir = sb - sa;
    float len = max(length(dir), 0.0001);
    dir /= len;
    vec2 nrm = vec2(-dir.y, dir.x);
    float w = a_width * 0.5 + 1.0;
    // W67 — directed edges end in a slanted point at the target (v_t = 1).
    float arrow = mod(floor(a_flags / 8.0), 2.0);
    if (arrow > 0.5) w *= 1.0 - smoothstep(0.86, 1.0, a_corner.x) * 0.92;
    vec2 s = mix(sa, sb, a_corner.x) + nrm * a_corner.y * w;
    float z = mix(ca.z / ca.w, cb.z / cb.w, a_corner.x);
    gl_Position = vec4(s / half_view, z, 1.0);
    v_color = a_color;
    v_t = a_corner.x;
    v_len = len;
    v_side = a_corner.y * w;
    v_half = a_width * 0.5;
    v_flags = a_flags;
    v_seed = float(gl_InstanceID);
}`;

export const FS_EDGE = `#version 300 es
precision highp float;
in vec4 v_color;
in float v_t;
in float v_len;
in float v_side;
in float v_half;
in float v_flags;
in float v_seed;
uniform float u_time;
uniform vec3 u_light;
out vec4 o;
void main() {
    float dashed = mod(v_flags, 2.0);
    float travel = mod(floor(v_flags / 2.0), 2.0);
    float alpha = v_color.a * (1.0 - smoothstep(v_half, v_half + 0.9, abs(v_side)));
    if (dashed > 0.5 && mod(v_t * v_len, 9.0) > 4.5) discard;
    vec3 rgb = v_color.rgb;
    if (travel > 0.5) {
        float u1 = fract(u_time / 2600.0 + v_seed * 0.137);
        float u2 = fract(u1 + 0.5);
        float k = v_len / 10.0;
        float glow = exp(-pow((v_t - u1) * k, 2.0)) + exp(-pow((v_t - u2) * k, 2.0));
        rgb = mix(rgb, u_light, clamp(glow, 0.0, 1.0) * 0.65);
        alpha = min(1.0, alpha + glow * 0.55);
    }
    if (alpha < 0.004) discard;
    o = vec4(rgb * alpha, alpha);
}`;

export const VS_NEBULA = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_corner;
layout(location=1) in vec3 a_centre;
layout(location=2) in float a_radius;
layout(location=3) in vec4 a_color;
uniform mat4 u_m;
uniform vec2 u_view;
uniform float u_focal;
uniform float u_flat;
out vec2 v_uv;
out vec4 v_color;
void main() {
    vec4 clip = u_m * vec4(a_centre, 1.0);
    if ((u_flat < 0.5 && clip.w < 4.0) || a_color.a < 0.002 || a_radius <= 0.0) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    float scale = u_flat > 0.5 ? u_focal : u_focal / clip.w;
    vec2 offset = a_corner * a_radius * scale * 2.0 / u_view;
    gl_Position = vec4(clip.xy + offset * clip.w, clip.z, clip.w);
    v_uv = a_corner;
    v_color = a_color;
}`;

export const FS_NEBULA = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_color;
uniform float u_dark;
out vec4 o;
void main() {
    float d = length(v_uv);
    if (d > 1.0) discard;
    float a = v_color.a * exp(-d * d * 2.4) * (1.0 - smoothstep(0.72, 1.0, d));
    o = u_dark > 0.5 ? vec4(v_color.rgb * a, 0.0) : vec4(v_color.rgb * a, a);
}`;

export const VS_STAR = `#version 300 es
precision highp float;
layout(location=0) in vec4 a_star;
uniform mat4 u_m;
uniform vec3 u_target;
uniform float u_dpr;
out float v_b;
void main() {
    gl_Position = u_m * vec4(a_star.xyz + u_target, 1.0);
    gl_PointSize = (a_star.w < 0.9 ? 1.0 : 1.7) * u_dpr;
    v_b = 0.12 + a_star.w * 0.3;
}`;

export const FS_STAR = `#version 300 es
precision highp float;
in float v_b;
uniform vec3 u_star;
out vec4 o;
void main() {
    o = vec4(u_star * v_b, 0.0);
}`;

export const STAR_COUNT = 260;

/** Sprite quad for nodes/nebulae/stars: `a_corner` spans [-1, 1] on both axes. */
export const SPRITE_QUAD = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
/** Edge quad: `a_corner.x` runs 0→1 along the bond, `a_corner.y` is ±1 across it (ZF `FSt`). */
export const EDGE_QUAD = new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]);

/** Star sphere (`USt`): deterministic LCG, radius 1500·(1..1.7). */
export function makeStars(count = STAR_COUNT, radius = 1500): Float32Array {
  const out = new Float32Array(count * 4);
  let r = 99;
  const next = () => {
    r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
    return r / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const a = next() * Math.PI * 2;
    const s = Math.acos(2 * next() - 1);
    const l = radius * (1 + next() * 0.7);
    out[i * 4] = Math.cos(a) * Math.sin(s) * l;
    out[i * 4 + 1] = Math.cos(s) * l;
    out[i * 4 + 2] = Math.sin(a) * Math.sin(s) * l;
    out[i * 4 + 3] = next();
  }
  return out;
}

export interface GlFrame {
  width: number;
  height: number;
  dpr: number;
  camera: Cam3;
  matrix: Float32Array;
  theme: ZfTheme;
  n: number;
  positions: Float32Array;
  positionsVersion: number;
  paint: PaintBuffers;
  paintVersion: number;
  edgeIndex: Uint32Array;
  /** W67 — arrow sense per edge: 0 mutual, 1 a→b, 2 b→a. */
  edgeDir: Uint8Array;
  edgeVersion: number;
  nebulae: Nebulae;
  stars: boolean;
  time: number;
}

interface Program {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

function compileProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string, names: string[]): Program {
  const make = (type: number, src: string) => {
    const sh = gl.createShader(type);
    if (!sh) throw new Error("could not create a shader");
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`shader: ${log ?? "unknown error"}`);
    }
    return sh;
  };
  const v = make(gl.VERTEX_SHADER, vsSrc);
  const f = make(gl.FRAGMENT_SHADER, fsSrc);
  const program = gl.createProgram();
  if (!program) throw new Error("could not create a program");
  gl.attachShader(program, v);
  gl.attachShader(program, f);
  gl.linkProgram(program);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`program: ${log ?? "unknown error"}`);
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const n of names) uniforms[n] = gl.getUniformLocation(program, n);
  return { program, uniforms };
}

function detectSoftwareGl(gl: WebGL2RenderingContext): boolean {
  let name = "";
  try {
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    if (ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "");
    if (!name) name = String(gl.getParameter(gl.RENDERER) || "");
  } catch {
    name = "";
  }
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}

export class Gl3dRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  readonly kind = "webgl2" as const;
  software: boolean;
  drawCalls = 0;
  private buffers: WebGLBuffer[] = [];
  private vaos: WebGLVertexArrayObject[] = [];
  private programs: Program[] = [];
  private nodes: Program;
  private edges: Program;
  private nebula: Program;
  private star: Program;
  private bPos: WebGLBuffer;
  private bColor: WebGLBuffer;
  private bSize: WebGLBuffer;
  private bGlow: WebGLBuffer;
  private bEdgeA: WebGLBuffer;
  private bEdgeB: WebGLBuffer;
  private bEdgeColor: WebGLBuffer;
  private bEdgeWidth: WebGLBuffer;
  private bEdgeFlags: WebGLBuffer;
  private bNebCentre: WebGLBuffer;
  private bNebRadius: WebGLBuffer;
  private bNebColor: WebGLBuffer;
  private bStars: WebGLBuffer;
  private vaoNodes: WebGLVertexArrayObject;
  private vaoEdges: WebGLVertexArrayObject;
  private vaoNebula: WebGLVertexArrayObject;
  private vaoStars: WebGLVertexArrayObject;
  private starCount = 0;
  private seen = { positions: -1, paint: -1, edges: -1, nebulae: -1, n: -1 };
  private edgeA = new Float32Array(0);
  private edgeB = new Float32Array(0);
  private nodeDrawCount = 0;
  private edgeDrawCount = 0;
  private lost = false;
  private onLost = (ev: Event) => {
    ev.preventDefault();
    this.lost = true;
  };
  onContextLost?: () => void;

  constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    this.software = detectSoftwareGl(gl);
    this.nodes = compileProgram(gl, VS_NODE, FS_NODE, ["u_m", "u_view", "u_focal", "u_flat", "u_glowPass", "u_dark"]);
    this.edges = compileProgram(gl, VS_EDGE, FS_EDGE, ["u_m", "u_view", "u_flat", "u_time", "u_light"]);
    this.nebula = compileProgram(gl, VS_NEBULA, FS_NEBULA, ["u_m", "u_view", "u_focal", "u_flat", "u_dark"]);
    this.star = compileProgram(gl, VS_STAR, FS_STAR, ["u_m", "u_target", "u_dpr", "u_star"]);
    this.programs = [this.nodes, this.edges, this.nebula, this.star];

    const buffer = () => {
      const b = gl.createBuffer();
      if (!b) throw new Error("could not create a buffer");
      this.buffers.push(b);
      return b;
    };
    const vao = () => {
      const v = gl.createVertexArray();
      if (!v) throw new Error("could not create a vertex array");
      this.vaos.push(v);
      return v;
    };
    const spriteQuad = buffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, spriteQuad);
    gl.bufferData(gl.ARRAY_BUFFER, SPRITE_QUAD, gl.STATIC_DRAW);
    const edgeQuad = buffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeQuad);
    gl.bufferData(gl.ARRAY_BUFFER, EDGE_QUAD, gl.STATIC_DRAW);
    const attrib = (loc: number, buf: WebGLBuffer, size: number, divisor: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(loc, divisor);
    };

    this.bPos = buffer();
    this.bColor = buffer();
    this.bSize = buffer();
    this.bGlow = buffer();
    this.vaoNodes = vao();
    gl.bindVertexArray(this.vaoNodes);
    attrib(0, spriteQuad, 2, 0);
    attrib(1, this.bPos, 3, 1);
    attrib(2, this.bColor, 4, 1);
    attrib(3, this.bSize, 1, 1);
    attrib(4, this.bGlow, 1, 1);

    this.bEdgeA = buffer();
    this.bEdgeB = buffer();
    this.bEdgeColor = buffer();
    this.bEdgeWidth = buffer();
    this.bEdgeFlags = buffer();
    this.vaoEdges = vao();
    gl.bindVertexArray(this.vaoEdges);
    attrib(0, edgeQuad, 2, 0);
    attrib(1, this.bEdgeA, 3, 1);
    attrib(2, this.bEdgeB, 3, 1);
    attrib(3, this.bEdgeColor, 4, 1);
    attrib(4, this.bEdgeWidth, 1, 1);
    attrib(5, this.bEdgeFlags, 1, 1);

    this.bNebCentre = buffer();
    this.bNebRadius = buffer();
    this.bNebColor = buffer();
    this.vaoNebula = vao();
    gl.bindVertexArray(this.vaoNebula);
    attrib(0, spriteQuad, 2, 0);
    attrib(1, this.bNebCentre, 3, 1);
    attrib(2, this.bNebRadius, 1, 1);
    attrib(3, this.bNebColor, 4, 1);

    this.bStars = buffer();
    this.vaoStars = vao();
    gl.bindVertexArray(this.vaoStars);
    attrib(0, this.bStars, 4, 0);
    gl.bindVertexArray(null);

    canvas.addEventListener("webglcontextlost", this.onLost);
  }

  get isLost(): boolean {
    return this.lost;
  }

  /** Fall back to the low-power tier when the compositor/GPU is slow even if
   *  the renderer string was masked (WebKitGTK reports Apple GPU on llvmpipe). */
  enableLowPower(): void {
    if (this.software) return;
    this.software = true;
    this.seen = { positions: -1, paint: -1, edges: -1, nebulae: -1, n: -1 };
  }

  resize(width: number, height: number, dpr: number): void {
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  private upload(e: GlFrame): void {
    const { gl } = this;
    const { n, positions, paint, edgeIndex } = e;
    const s = edgeIndex.length / 2;
    if (this.software) {
      this.uploadSoftware(e);
      return;
    }
    this.nodeDrawCount = n;
    this.edgeDrawCount = s;
    const layoutChanged = this.seen.n !== n || this.seen.edges !== e.edgeVersion;
    if (this.edgeA.length !== s * 3) {
      this.edgeA = new Float32Array(s * 3);
      this.edgeB = new Float32Array(s * 3);
    }
    if (layoutChanged || this.seen.positions !== e.positionsVersion) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bPos);
      gl.bufferData(gl.ARRAY_BUFFER, positions.subarray(0, n * 3), gl.DYNAMIC_DRAW);
      for (let c = 0; c < s; c++) {
        const flip = e.edgeDir && e.edgeDir[c] === 2;
        const a = (flip ? edgeIndex[c * 2 + 1] : edgeIndex[c * 2]) * 3;
        const b = (flip ? edgeIndex[c * 2] : edgeIndex[c * 2 + 1]) * 3;
        this.edgeA[c * 3] = positions[a];
        this.edgeA[c * 3 + 1] = positions[a + 1];
        this.edgeA[c * 3 + 2] = positions[a + 2];
        this.edgeB[c * 3] = positions[b];
        this.edgeB[c * 3 + 1] = positions[b + 1];
        this.edgeB[c * 3 + 2] = positions[b + 2];
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bEdgeA);
      gl.bufferData(gl.ARRAY_BUFFER, this.edgeA, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bEdgeB);
      gl.bufferData(gl.ARRAY_BUFFER, this.edgeB, gl.DYNAMIC_DRAW);
      this.seen.positions = e.positionsVersion;
    }
    if (layoutChanged || this.seen.paint !== e.paintVersion) {
      const put = (buf: WebGLBuffer, data: Float32Array) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      };
      put(this.bColor, paint.nodeColor.subarray(0, n * 4));
      put(this.bSize, paint.nodeSize.subarray(0, n));
      put(this.bGlow, paint.nodeGlow.subarray(0, n));
      put(this.bEdgeColor, paint.edgeColor.subarray(0, s * 4));
      put(this.bEdgeWidth, paint.edgeWidth.subarray(0, s));
      put(this.bEdgeFlags, paint.edgeFlags.subarray(0, s));
      this.seen.paint = e.paintVersion;
    }
    if (this.seen.nebulae !== e.nebulae.version) {
      const c = e.nebulae;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bNebCentre);
      gl.bufferData(gl.ARRAY_BUFFER, c.centre.subarray(0, c.count * 3), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bNebRadius);
      gl.bufferData(gl.ARRAY_BUFFER, c.radius.subarray(0, c.count), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bNebColor);
      gl.bufferData(gl.ARRAY_BUFFER, c.color.subarray(0, c.count * 4), gl.DYNAMIC_DRAW);
      this.seen.nebulae = c.version;
    }
    this.seen.n = n;
    this.seen.edges = e.edgeVersion;
  }

  private uploadSoftware(e: GlFrame): void {
    const { gl } = this;
    const { n, positions, paint, edgeIndex } = e;
    const s = edgeIndex.length / 2;
    const changed =
      this.seen.n !== n ||
      this.seen.positions !== e.positionsVersion ||
      this.seen.paint !== e.paintVersion ||
      this.seen.edges !== e.edgeVersion;
    if (!changed) return;
    const put = (buf: WebGLBuffer, data: Float32Array) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    };
    // CPU rasterisers pay per instance: keep a representative subset of the
    // graph (high-degree hubs + evenly spaced nodes/edges) at low resolution.
    const nodeStride = n > 4000 ? 24 : n > 1500 ? 8 : n > 800 ? 2 : 1;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 4);
    const size = new Float32Array(n);
    const glow = new Float32Array(n);
    let nc = 0;
    for (let i = 0; i < n; i++) {
      if (paint.nodeColor[i * 4 + 3] < 0.004) continue;
      if (nodeStride > 1 && i % nodeStride !== 0 && paint.nodeSize[i] <= 10) continue;
      pos[nc * 3] = positions[i * 3];
      pos[nc * 3 + 1] = positions[i * 3 + 1];
      pos[nc * 3 + 2] = positions[i * 3 + 2];
      col[nc * 4] = paint.nodeColor[i * 4];
      col[nc * 4 + 1] = paint.nodeColor[i * 4 + 1];
      col[nc * 4 + 2] = paint.nodeColor[i * 4 + 2];
      col[nc * 4 + 3] = paint.nodeColor[i * 4 + 3];
      size[nc] = paint.nodeSize[i];
      glow[nc] = paint.nodeGlow[i];
      nc++;
    }
    put(this.bPos, pos.subarray(0, nc * 3));
    put(this.bColor, col.subarray(0, nc * 4));
    put(this.bSize, size.subarray(0, nc));
    put(this.bGlow, glow.subarray(0, nc));
    this.nodeDrawCount = nc;

    const edgeStride = Math.max(1, Math.ceil(s / 90));
    const ea = new Float32Array(s * 3);
    const eb = new Float32Array(s * 3);
    const ec = new Float32Array(s * 4);
    const ew = new Float32Array(s);
    const ef = new Float32Array(s);
    let kc = 0;
    for (let c = 0; c < s; c++) {
      const flip = e.edgeDir && e.edgeDir[c] === 2;
      const a = flip ? edgeIndex[c * 2 + 1] : edgeIndex[c * 2];
      const b = flip ? edgeIndex[c * 2] : edgeIndex[c * 2 + 1];
      const alpha = paint.edgeColor[c * 4 + 3];
      if (alpha < 0.004 || paint.edgeWidth[c] <= 0) continue;
      if (edgeStride > 1 && c % edgeStride !== 0) continue;
      ea[kc * 3] = positions[a * 3];
      ea[kc * 3 + 1] = positions[a * 3 + 1];
      ea[kc * 3 + 2] = positions[a * 3 + 2];
      eb[kc * 3] = positions[b * 3];
      eb[kc * 3 + 1] = positions[b * 3 + 1];
      eb[kc * 3 + 2] = positions[b * 3 + 2];
      ec[kc * 4] = paint.edgeColor[c * 4];
      ec[kc * 4 + 1] = paint.edgeColor[c * 4 + 1];
      ec[kc * 4 + 2] = paint.edgeColor[c * 4 + 2];
      ec[kc * 4 + 3] = alpha;
      ew[kc] = paint.edgeWidth[c];
      ef[kc] = paint.edgeFlags[c];
      kc++;
    }
    put(this.bEdgeA, ea.subarray(0, kc * 3));
    put(this.bEdgeB, eb.subarray(0, kc * 3));
    put(this.bEdgeColor, ec.subarray(0, kc * 4));
    put(this.bEdgeWidth, ew.subarray(0, kc));
    put(this.bEdgeFlags, ef.subarray(0, kc));
    this.edgeDrawCount = kc;
    this.seen.n = n;
    this.seen.positions = e.positionsVersion;
    this.seen.paint = e.paintVersion;
    this.seen.edges = e.edgeVersion;
  }

  render(e: GlFrame): void {
    if (this.lost) return;
    const { gl } = this;
    this.upload(e);
    const { theme, camera, matrix } = e;
    const view = [e.width, e.height];
    const focal = focalForView(camera, e.width, e.height);
    const flat = camera.flat ? 1 : 0;
    const dark = theme.dark ? 1 : 0;
    const edgeCount = this.software ? this.edgeDrawCount : e.edgeIndex.length / 2;
    const nodeCount = this.software ? this.nodeDrawCount : e.n;
    let d = 0;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(theme.bg[0], theme.bg[1], theme.bg[2], 1);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);

    const soft = this.software;
    if (!soft && e.nebulae.count > 0) {
      gl.useProgram(this.nebula.program);
      gl.uniformMatrix4fv(this.nebula.uniforms.u_m, false, matrix);
      gl.uniform2f(this.nebula.uniforms.u_view, view[0], view[1]);
      gl.uniform1f(this.nebula.uniforms.u_focal, focal);
      gl.uniform1f(this.nebula.uniforms.u_flat, flat);
      gl.uniform1f(this.nebula.uniforms.u_dark, dark);
      gl.bindVertexArray(this.vaoNebula);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, e.nebulae.count);
      d++;
    }

    if (!soft && e.stars && dark && !flat) {
      if (this.starCount === 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.bStars);
        gl.bufferData(gl.ARRAY_BUFFER, makeStars(STAR_COUNT, 1500), gl.STATIC_DRAW);
        this.starCount = STAR_COUNT;
      }
      gl.useProgram(this.star.program);
      gl.uniformMatrix4fv(this.star.uniforms.u_m, false, matrix);
      gl.uniform3f(this.star.uniforms.u_target, camera.tx, camera.ty, camera.tz);
      gl.uniform1f(this.star.uniforms.u_dpr, e.dpr);
      gl.uniform3f(this.star.uniforms.u_star, theme.text[0], theme.text[1], theme.text[2]);
      gl.bindVertexArray(this.vaoStars);
      gl.drawArrays(gl.POINTS, 0, this.starCount);
      d++;
    }

    if (edgeCount > 0) {
      gl.useProgram(this.edges.program);
      gl.uniformMatrix4fv(this.edges.uniforms.u_m, false, matrix);
      gl.uniform2f(this.edges.uniforms.u_view, view[0], view[1]);
      gl.uniform1f(this.edges.uniforms.u_flat, flat);
      gl.uniform1f(this.edges.uniforms.u_time, e.time);
      gl.uniform3f(this.edges.uniforms.u_light, theme.text[0], theme.text[1], theme.text[2]);
      gl.bindVertexArray(this.vaoEdges);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, edgeCount);
      d++;
    }

    if (nodeCount > 0) {
      gl.useProgram(this.nodes.program);
      gl.uniformMatrix4fv(this.nodes.uniforms.u_m, false, matrix);
      gl.uniform2f(this.nodes.uniforms.u_view, view[0], view[1]);
      gl.uniform1f(this.nodes.uniforms.u_focal, focal);
      gl.uniform1f(this.nodes.uniforms.u_flat, flat);
      gl.uniform1f(this.nodes.uniforms.u_dark, dark);
      gl.bindVertexArray(this.vaoNodes);
      if (!soft) {
        gl.uniform1f(this.nodes.uniforms.u_glowPass, 1);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nodeCount);
        d++;
      }
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.uniform1f(this.nodes.uniforms.u_glowPass, 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nodeCount);
      d++;
      gl.disable(gl.DEPTH_TEST);
    }

    gl.bindVertexArray(null);
    this.drawCalls = d;
  }

  dispose(): void {
    const { gl } = this;
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    for (const b of this.buffers) gl.deleteBuffer(b);
    for (const v of this.vaos) gl.deleteVertexArray(v);
    for (const p of this.programs) gl.deleteProgram(p.program);
    this.buffers = [];
    this.vaos = [];
    this.programs = [];
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function probeSoftwareGl(): boolean {
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2");
    if (!gl) return false;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch {
    return false;
  }
}

/** Create the WebGL2 backend; returns null when WebGL2 is unavailable (`F2e`). */
export function createGlBackend(canvas: HTMLCanvasElement): Gl3dRenderer | null {
  let gl: WebGL2RenderingContext | null = null;
  const soft = probeSoftwareGl();
  try {
    gl = canvas.getContext("webgl2", {
      antialias: !soft,
      alpha: false,
      premultipliedAlpha: true,
      // Keep the last frame: the Canopy parks its loop when settled, and a
      // cleared buffer on re-activation showed up as a blank flash.
      preserveDrawingBuffer: true,
    }) as WebGL2RenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) return null;
  try {
    return new Gl3dRenderer(canvas, gl);
  } catch {
    return null;
  }
}
