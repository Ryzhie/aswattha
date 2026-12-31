// WebGL2 additive-glow graph renderer (the 3D map).
//
// Instanced quads for every shape — nodes, edge light pulses, fresh rings,
// nebulae, hover halo/ring — plus instanced edge quads with a travelling pulse
// in the fragment shader. Depth-sorted back to front with a reused index array;
// no per-frame allocations and no depth buffer (painter's order + additive).
//
// Draw calls per frame (max 8): edges, nebula, node glow, node core, pulse
// glow, pulse core, fresh rings, hover ring. One program switch (edge → sprite).

import { clamp } from "../lib/format";
import { colOf, rgb01 } from "./color";
import type { Cam3, CamMatrices } from "./camera";
import type { GraphLayout } from "./layout";
import { multFor, nodeBaseHex, type GraphOptions, type GraphViewState } from "./view";

const INST_FLOATS = 10;
const INST_BYTES = INST_FLOATS * 4;
const EDGE_FLOATS = 13;
const EDGE_BYTES = EDGE_FLOATS * 4;

// Per-kind glow alpha — the design lesson from the prototype: at 5,104 nodes
// the old .62/.78/.42 accumulation blew the centre out to white.
const GLOW_HUB = 0.36;
const GLOW_CLUSTER = 0.24;
const GLOW_FIELD = 0.46;

const VS_SPR = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec3 a_col;
layout(location=2) in float a_glowA;
layout(location=3) in float a_coreA;
layout(location=4) in float a_size;
layout(location=5) in float a_glow;
layout(location=6) in vec2 a_corner;
uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec2 u_res;
uniform float u_focal;
uniform float u_pass;
uniform float u_scale;
out vec2 v_uv;
out vec3 v_col;
out float v_glowA;
out float v_coreA;
out float v_pass;
void main() {
  vec4 vp = u_view * vec4(a_pos * u_scale, 1.0);
  vec4 cp = u_proj * vp;
  float depth = -vp.z;
  if (depth < 16.0 || cp.w <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_uv = vec2(0.0); v_col = vec3(0.0); v_glowA = 0.0; v_coreA = 0.0; v_pass = 0.0;
    return;
  }
  float r = a_size;
  if (u_pass < 0.5) r *= 1.0 + 3.6 * a_glow;
  float px = r * u_focal / depth;
  cp.xy += a_corner * px * 2.0 / u_res * cp.w;
  gl_Position = cp;
  v_uv = a_corner;
  v_col = a_col;
  v_glowA = a_glowA;
  v_coreA = a_coreA;
  v_pass = u_pass;
}`;

const FS_SPR = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec3 v_col;
in float v_glowA;
in float v_coreA;
in float v_pass;
uniform float u_dark;
uniform float u_bloom;
uniform float u_glowFade;
out vec4 outColor;
void main() {
  float d = length(v_uv);
  float a = 0.0;
  if (v_pass < 0.5) {
    float g = exp(-d * d * 4.5) * (1.0 - smoothstep(0.7, 1.0, d));
    a = g * v_glowA * (u_dark > 0.5 ? 0.62 : 0.30) * u_bloom;
  } else if (v_pass < 1.5) {
    a = (1.0 - smoothstep(0.42, 1.0, d)) * v_coreA;
  } else if (v_pass < 2.5) {
    float ring = smoothstep(0.6, 0.72, d) * (1.0 - smoothstep(0.84, 0.98, d));
    a = ring * v_glowA;
  } else {
    float g = exp(-d * d * 2.4) * (1.0 - smoothstep(0.55, 1.0, d));
    a = g * v_glowA * (u_dark > 0.5 ? 1.0 : 0.55) * u_bloom * u_glowFade;
  }
  // Clamp the bloom so overlapping sprites stay coloured instead of clipping to white.
  a = clamp(a, 0.0, 0.92);
  if (a <= 0.001) discard;
  outColor = vec4(v_col * a, a);
}`;

const VS_EDGE = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_corner;
layout(location=1) in vec3 a_a;
layout(location=2) in vec3 a_b;
layout(location=3) in vec3 a_col;
layout(location=4) in float a_alpha;
layout(location=5) in float a_width;
layout(location=6) in float a_pulse;
layout(location=7) in float a_seed;
uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec2 u_res;
uniform float u_scale;
out vec3 v_col;
out float v_alpha;
out float v_across;
out float v_t;
out float v_pulse;
out float v_seed;
void main() {
  vec4 ca = u_proj * u_view * vec4(a_a * u_scale, 1.0);
  vec4 cb = u_proj * u_view * vec4(a_b * u_scale, 1.0);
  float eps = 0.08;
  if (ca.w < eps && cb.w < eps) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_col = a_col; v_alpha = 0.0; v_across = 0.0; v_t = 0.0; v_pulse = 0.0; v_seed = 0.0;
    return;
  }
  if (ca.w < eps) ca = mix(ca, cb, (eps - ca.w) / (cb.w - ca.w));
  else if (cb.w < eps) cb = mix(cb, ca, (eps - cb.w) / (ca.w - cb.w));
  vec2 sa = ca.xy / ca.w * u_res * 0.5;
  vec2 sb = cb.xy / cb.w * u_res * 0.5;
  vec2 dir = sb - sa;
  float len = length(dir);
  dir = len > 0.0001 ? dir / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float along = a_corner.y;
  vec4 c = mix(ca, cb, along);
  vec2 sp = mix(sa, sb, along) + nrm * a_corner.x * a_width * 0.5;
  c.xy = sp * 2.0 / u_res * c.w;
  gl_Position = c;
  v_col = a_col;
  v_alpha = a_alpha;
  v_across = a_corner.x;
  v_t = along;
  v_pulse = a_pulse;
  v_seed = a_seed;
}`;

const FS_EDGE = `#version 300 es
precision highp float;
in vec3 v_col;
in float v_alpha;
in float v_across;
in float v_t;
in float v_pulse;
in float v_seed;
uniform float u_time;
uniform float u_dark;
out vec4 outColor;
void main() {
  float edge = 1.0 - smoothstep(0.42, 1.0, abs(v_across));
  float a = v_alpha * edge;
  vec3 col = v_col;
  if (v_pulse > 0.5) {
    float u = fract(u_time / 2600.0 + v_seed * 0.137);
    float u2 = fract(u + 0.5);
    float w = 0.06;
    float d1 = (v_t - u) / w;
    float d2 = (v_t - u2) / w;
    float p = clamp(exp(-d1 * d1) + exp(-d2 * d2), 0.0, 1.0);
    col = mix(col, vec3(1.0), 0.55 * p);
    a = max(a, p * edge * (u_dark > 0.5 ? 0.8 : 0.5));
  }
  if (a <= 0.001) discard;
  outColor = vec4(col * a, a);
}`;

function pushInst(
  arr: Float32Array,
  o: number,
  x: number,
  y: number,
  z: number,
  r: number,
  g: number,
  b: number,
  glowA: number,
  coreA: number,
  size: number,
  glow: number,
): number {
  arr[o++] = x;
  arr[o++] = y;
  arr[o++] = z;
  arr[o++] = r;
  arr[o++] = g;
  arr[o++] = b;
  arr[o++] = glowA;
  arr[o++] = coreA;
  arr[o++] = size;
  arr[o++] = glow;
  return o;
}

export interface GlFrame {
  now: number;
  /** World scale for the 900 ms entrance settle (1 = settled). */
  scale: number;
  /** Accumulation clamp in [0.55, 1]; drops as node count grows. */
  bloom: number;
}

export class Gl3dRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private ok = false;
  private spriteProg: WebGLProgram | null = null;
  private edgeProg: WebGLProgram | null = null;
  private spriteLoc: Record<string, WebGLUniformLocation | null> = {};
  private edgeLoc: Record<string, WebGLUniformLocation | null> = {};
  private quadBuf: WebGLBuffer | null = null;
  private nodeBuf: WebGLBuffer | null = null;
  private dynBuf: WebGLBuffer | null = null;
  private ringBuf: WebGLBuffer | null = null;
  private nebBuf: WebGLBuffer | null = null;
  private edgeBuf: WebGLBuffer | null = null;
  private hoverBuf: WebGLBuffer | null = null;
  private nodeVao: WebGLVertexArrayObject | null = null;
  private dynVao: WebGLVertexArrayObject | null = null;
  private ringVao: WebGLVertexArrayObject | null = null;
  private nebVao: WebGLVertexArrayObject | null = null;
  private edgeVao: WebGLVertexArrayObject | null = null;
  private hoverVao: WebGLVertexArrayObject | null = null;

  private layout: GraphLayout | null = null;
  private nodeInst = new Float32Array(0);
  private edgeInst = new Float32Array(0);
  private dynInst = new Float32Array(0);
  private ringInst = new Float32Array(0);
  private nebInst = new Float32Array(0);
  private hoverInst = new Float32Array(INST_FLOATS);
  private order = new Uint32Array(0);
  private depth = new Float32Array(0);
  private fresh: number[] = [];
  private pulseSeed = new Map<string, number>();
  private nebCount = 0;
  private W = 1200;
  private H = 834;
  private cmp = (a: number, b: number) => this.depth[a] - this.depth[b];
  lastDrawCalls = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl2", {
        antialias: false,
        alpha: true,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
      }) as WebGL2RenderingContext | null;
    } catch {
      gl = null;
    }
    if (!gl) return;
    this.gl = gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error("[graph3d] shader:", gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };
    const program = (vs: string, fs: string) => {
      const v = compile(gl.VERTEX_SHADER, vs);
      const f = compile(gl.FRAGMENT_SHADER, fs);
      if (!v || !f) {
        if (v) gl.deleteShader(v);
        if (f) gl.deleteShader(f);
        return null;
      }
      const p = gl.createProgram();
      if (!p) return null;
      gl.attachShader(p, v);
      gl.attachShader(p, f);
      gl.linkProgram(p);
      gl.deleteShader(v);
      gl.deleteShader(f);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        console.error("[graph3d] link:", gl.getProgramInfoLog(p));
        gl.deleteProgram(p);
        return null;
      }
      return p;
    };
    this.spriteProg = program(VS_SPR, FS_SPR);
    this.edgeProg = program(VS_EDGE, FS_EDGE);
    if (!this.spriteProg || !this.edgeProg) return;
    for (const u of ["u_view", "u_proj", "u_res", "u_focal", "u_pass", "u_dark", "u_scale", "u_bloom", "u_glowFade"]) {
      this.spriteLoc[u] = gl.getUniformLocation(this.spriteProg, u);
    }
    for (const u of ["u_view", "u_proj", "u_res", "u_scale", "u_time", "u_dark"]) {
      this.edgeLoc[u] = gl.getUniformLocation(this.edgeProg, u);
    }
    this.quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.ok = true;
  }

  isOk(): boolean {
    return this.ok;
  }

  private makeSpriteVao(buf: WebGLBuffer): WebGLVertexArrayObject | null {
    const gl = this.gl;
    if (!gl) return null;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribPointer(6, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const stride = INST_BYTES;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 24);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 28);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 32);
    gl.vertexAttribDivisor(4, 1);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 1, gl.FLOAT, false, stride, 36);
    gl.vertexAttribDivisor(5, 1);
    gl.bindVertexArray(null);
    return vao;
  }

  private disposeBuffers(): void {
    const gl = this.gl;
    if (!gl) return;
    for (const b of [this.nodeBuf, this.dynBuf, this.ringBuf, this.nebBuf, this.edgeBuf, this.hoverBuf]) {
      if (b) gl.deleteBuffer(b);
    }
    for (const v of [this.nodeVao, this.dynVao, this.ringVao, this.nebVao, this.edgeVao, this.hoverVao]) {
      if (v) gl.deleteVertexArray(v);
    }
    this.nodeBuf = this.dynBuf = this.ringBuf = this.nebBuf = this.edgeBuf = this.hoverBuf = null;
    this.nodeVao = this.dynVao = this.ringVao = this.nebVao = this.edgeVao = this.hoverVao = null;
  }

  setLayout(layout: GraphLayout): void {
    this.layout = layout;
    const n = layout.nodes.length;
    const e = layout.edges.length;
    this.nodeInst = new Float32Array(Math.max(1, n) * INST_FLOATS);
    this.edgeInst = new Float32Array(Math.max(1, e) * EDGE_FLOATS);
    this.dynInst = new Float32Array((layout.pulses.length * 2 + 2) * INST_FLOATS);
    this.order = new Uint32Array(n);
    this.depth = new Float32Array(n);
    this.fresh = [];
    this.pulseSeed.clear();
    for (const pe of layout.pulses) {
      const key = pe.a < pe.b ? `${pe.a}:${pe.b}` : `${pe.b}:${pe.a}`;
      this.pulseSeed.set(key, pe.seed);
    }
    for (const node of layout.nodes) if (node.fresh) this.fresh.push(node.i);
    this.ringInst = new Float32Array((this.fresh.length + 1) * INST_FLOATS);
    this.nebInst = new Float32Array((layout.regions.length + 2) * INST_FLOATS);

    const gl = this.gl;
    if (!gl || !this.ok) return;
    this.disposeBuffers();
    const alloc = (bytes: number, usage: number) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, Math.max(4, bytes), usage);
      return b;
    };
    this.nodeBuf = alloc(n * INST_BYTES, gl.DYNAMIC_DRAW);
    this.dynBuf = alloc(this.dynInst.byteLength, gl.DYNAMIC_DRAW);
    this.ringBuf = alloc(this.ringInst.byteLength, gl.DYNAMIC_DRAW);
    this.nebBuf = alloc(this.nebInst.byteLength, gl.STATIC_DRAW);
    this.edgeBuf = alloc(e * EDGE_BYTES, gl.DYNAMIC_DRAW);
    this.hoverBuf = alloc(INST_BYTES, gl.DYNAMIC_DRAW);
    this.nodeVao = this.makeSpriteVao(this.nodeBuf);
    this.dynVao = this.makeSpriteVao(this.dynBuf);
    this.ringVao = this.makeSpriteVao(this.ringBuf);
    this.nebVao = this.makeSpriteVao(this.nebBuf);
    this.hoverVao = this.makeSpriteVao(this.hoverBuf);

    // Edge VAO: quad corner (loc 0) + 13-float instance.
    this.edgeVao = gl.createVertexArray();
    gl.bindVertexArray(this.edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeBuf);
    const stride = EDGE_BYTES;
    const attr = (loc: number, size: number, offset: number) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(loc, 1);
    };
    attr(1, 3, 0);
    attr(2, 3, 12);
    attr(3, 3, 24);
    attr(4, 1, 36);
    attr(5, 1, 40);
    attr(6, 1, 44);
    attr(7, 1, 48);
    gl.bindVertexArray(null);

    // Static nebula instances: one billboard per region + two cool washes.
    let o = 0;
    for (const reg of layout.regions) {
      const c = rgb01(reg.color);
      o = pushInst(this.nebInst, o, reg.cx, -reg.cy, reg.cz, c[0], c[1], c[2], 0.17, 0, 150, 1);
    }
    const accentHex = (typeof document !== "undefined" && getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()) || "#7c83ff";
    let c = rgb01(accentHex);
    o = pushInst(this.nebInst, o, -130, 120, -60, c[0], c[1], c[2], 0.09, 0, 420, 1);
    c = rgb01("#efe6d6");
    o = pushInst(this.nebInst, o, 150, -130, 80, c[0], c[1], c[2], 0.055, 0, 400, 1);
    this.nebCount = o / INST_FLOATS;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nebBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.nebInst, 0, o);
  }

  resize(W: number, H: number, DPR: number): void {
    this.W = W;
    this.H = H;
    this.canvas.width = Math.round(W * DPR);
    this.canvas.height = Math.round(H * DPR);
    if (this.gl) this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  render(cam: Cam3, state: GraphViewState, options: GraphOptions, M: CamMatrices, frame: GlFrame): number {
    const gl = this.gl;
    const layout = this.layout;
    if (!gl || !this.ok || !layout) return 0;
    const nodes = layout.nodes;
    const day = state.day;
    const W = this.W;
    const H = this.H;
    const sc = frame.scale;
    let draws = 0;
    const additiveBlend = () => {
      if (day) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      else gl.blendFunc(gl.ONE, gl.ONE);
    };
    const coreBlend = () => {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    };

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    additiveBlend();

    // View-space depth for the painter's sort.
    const view = M.view;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      this.depth[i] = view[2] * n.wx + view[6] * n.wy + view[10] * n.wz + view[14];
      this.order[i] = i;
    }

    // 1. Edges (instanced quads, 0.75–0.95 px wide, pulse light in the fragment shader).
    if (options.edges && layout.edges.length) {
      let o = 0;
      const ei = this.edgeInst;
      for (let k = 0; k < layout.edges.length; k++) {
        const e = layout.edges[k];
        const a = nodes[e.a];
        const b = nodes[e.b];
        const m = Math.min(multFor(a, state), multFor(b, state));
        if (m <= 0) continue;
        const col = rgb01(colOf(e.color, day));
        const alpha = clamp(e.alpha * (day ? 1.5 : 1) * m * m, 0, 1);
        const key = e.a < e.b ? `${e.a}:${e.b}` : `${e.b}:${e.a}`;
        const seed = this.pulseSeed.get(key);
        ei[o++] = a.wx;
        ei[o++] = a.wy;
        ei[o++] = a.wz;
        ei[o++] = b.wx;
        ei[o++] = b.wy;
        ei[o++] = b.wz;
        ei[o++] = col[0];
        ei[o++] = col[1];
        ei[o++] = col[2];
        ei[o++] = alpha;
        ei[o++] = e.w * (day ? 1.15 : 1.0);
        ei[o++] = seed !== undefined && !state.reduced ? 1 : 0;
        ei[o++] = seed ?? 0;
      }
      const edgeCount = o / EDGE_FLOATS;
      if (edgeCount > 0) {
        gl.useProgram(this.edgeProg);
        gl.uniformMatrix4fv(this.edgeLoc.u_view, false, M.view);
        gl.uniformMatrix4fv(this.edgeLoc.u_proj, false, M.proj);
        gl.uniform2f(this.edgeLoc.u_res, W, H);
        gl.uniform1f(this.edgeLoc.u_scale, sc);
        gl.uniform1f(this.edgeLoc.u_time, state.reduced ? 0 : frame.now);
        gl.uniform1f(this.edgeLoc.u_dark, day ? 0 : 1);
        gl.bindVertexArray(this.edgeVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, ei, 0, o);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, edgeCount);
        draws++;
      }
    }

    gl.useProgram(this.spriteProg);
    gl.uniformMatrix4fv(this.spriteLoc.u_view, false, M.view);
    gl.uniformMatrix4fv(this.spriteLoc.u_proj, false, M.proj);
    gl.uniform2f(this.spriteLoc.u_res, W, H);
    gl.uniform1f(this.spriteLoc.u_focal, M.f);
    gl.uniform1f(this.spriteLoc.u_dark, day ? 0 : 1);
    gl.uniform1f(this.spriteLoc.u_bloom, frame.bloom);
    const glowFade = clamp((cam.dist - 120) / 560, 0.16, 1);

    // 2. Nebula billboards (unscaled during the entrance; fade out as the camera closes in).
    if (this.nebCount > 0) {
      gl.uniform1f(this.spriteLoc.u_glowFade, glowFade);
      gl.uniform1f(this.spriteLoc.u_scale, 1);
      gl.uniform1f(this.spriteLoc.u_pass, 3);
      gl.bindVertexArray(this.nebVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.nebCount);
      draws++;
    }
    gl.uniform1f(this.spriteLoc.u_glowFade, 1);

    // 3–4. Nodes, depth-sorted back to front (farthest / most negative view-z first).
    this.order.sort(this.cmp);
    const ni = this.nodeInst;
    let o = 0;
    const lodThin = cam.dist > 1400 && nodes.length > 2500;
    for (let q = 0; q < nodes.length; q++) {
      const n = nodes[this.order[q]];
      const m = multFor(n, state);
      if (m <= 0) continue;
      if (lodThin && n.kind === "field" && !n.fresh && (n.i & 1) === 1) continue;
      const baseHex = nodeBaseHex(n, options.colourBy);
      const coreCol = rgb01(colOf(baseHex, day), day ? 0 : n.kind === "field" ? 0.28 : 0.36);
      const gk = n.kind === "hub" ? GLOW_HUB : n.kind === "field" ? GLOW_FIELD : GLOW_CLUSTER;
      const baseA = n.alpha * m;
      const glowA = clamp(baseA * (day ? 0.9 : gk) * glowFade, 0, 1);
      const coreA = clamp(baseA * (day ? 1 : 0.96), 0, 1);
      o = pushInst(ni, o, n.wx, n.wy, n.wz, coreCol[0], coreCol[1], coreCol[2], glowA, coreA, n.r, n.glow);
    }
    const nodeCount = o / INST_FLOATS;
    gl.uniform1f(this.spriteLoc.u_scale, sc);
    gl.bindVertexArray(this.nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nodeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, ni, 0, o);
    gl.uniform1f(this.spriteLoc.u_pass, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nodeCount);
    draws++;
    // Cores occlude rather than add: overlapping cores keep their hue instead of clipping to white.
    coreBlend();
    gl.uniform1f(this.spriteLoc.u_pass, 1);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nodeCount);
    draws++;
    additiveBlend();

    // 5–6. Edge light pulses (2600 ms, two per edge half a cycle apart) + hover halo.
    const di = this.dynInst;
    let d = 0;
    if (!state.reduced) {
      for (let k = 0; k < layout.pulses.length; k++) {
        const pe = layout.pulses[k];
        const a = nodes[pe.a];
        const b = nodes[pe.b];
        const m = Math.min(multFor(a, state), multFor(b, state));
        if (m < 0.5) continue;
        const col = rgb01(colOf(pe.color, day), day ? 0 : 0.5);
        const u1 = ((frame.now / 2600 + pe.seed * 0.137) % 1 + 1) % 1;
        for (let p = 0; p < 2; p++) {
          const u = p === 0 ? u1 : (u1 + 0.5) % 1;
          d = pushInst(
            di,
            d,
            a.wx + (b.wx - a.wx) * u,
            a.wy + (b.wy - a.wy) * u,
            a.wz + (b.wz - a.wz) * u,
            col[0],
            col[1],
            col[2],
            0.85,
            0.95,
            4.2,
            1,
          );
        }
      }
    }
    if (state.hover >= 0 && state.hover < nodes.length) {
      const n = nodes[state.hover];
      if (multFor(n, state) > 0) {
        const col = rgb01(colOf(nodeBaseHex(n, options.colourBy), day), 0.25);
        d = pushInst(di, d, n.wx, n.wy, n.wz, col[0], col[1], col[2], 0.9, 0, n.r * 1.5, 1);
      }
    }
    if (d > 0) {
      gl.bindVertexArray(this.dynVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, di, 0, d);
      gl.uniform1f(this.spriteLoc.u_pass, 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, d / INST_FLOATS);
      draws++;
      coreBlend();
      gl.uniform1f(this.spriteLoc.u_pass, 1);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, d / INST_FLOATS);
      draws++;
      additiveBlend();
    }

    // 7. Fresh-note rings (3200 ms, expanding 3→10 px equivalent).
    if (!state.reduced && options.rings && this.fresh.length) {
      const ri = this.ringInst;
      let r = 0;
      for (let k = 0; k < this.fresh.length; k++) {
        const idx = this.fresh[k];
        const n = nodes[idx];
        const m = multFor(n, state);
        if (m < 0.5) continue;
        const col = rgb01(colOf(nodeBaseHex(n, options.colourBy), day));
        const u = ((frame.now / 3200 + n.freshSeed) % 1 + 1) % 1;
        const depth = Math.max(10, -this.depth[idx]);
        const rad = ((3 + u * 7) * depth) / M.f * 1.6;
        r = pushInst(ri, r, n.wx, n.wy, n.wz, col[0], col[1], col[2], (day ? 0.5 : 0.62) * (1 - u) * m, 0, rad, 0);
      }
      const ringCount = r / INST_FLOATS;
      if (ringCount > 0) {
        gl.uniform1f(this.spriteLoc.u_pass, 2);
        gl.bindVertexArray(this.ringVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.ringBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, ri, 0, r);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, ringCount);
        draws++;
      }
    }

    // 8. Hover ring.
    if (state.hover >= 0 && state.hover < nodes.length) {
      const n = nodes[state.hover];
      if (multFor(n, state) > 0) {
        const depth = Math.max(10, -this.depth[state.hover]);
        const rad = ((n.r * 2.4 + 4) * depth) / M.f * 1.5;
        const hi = this.hoverInst;
        pushInst(hi, 0, n.wx, n.wy, n.wz, day ? 0.1 : 0.95, day ? 0.13 : 0.95, day ? 0.18 : 1, 1, 0, rad, 0);
        gl.uniform1f(this.spriteLoc.u_pass, 2);
        gl.bindVertexArray(this.hoverVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.hoverBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, hi, 0, INST_FLOATS);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
        draws++;
      }
    }

    gl.bindVertexArray(null);
    this.lastDrawCalls = draws;
    return draws;
  }

  dispose(): void {
    const gl = this.gl;
    if (!gl) return;
    this.disposeBuffers();
    if (this.quadBuf) gl.deleteBuffer(this.quadBuf);
    if (this.spriteProg) gl.deleteProgram(this.spriteProg);
    if (this.edgeProg) gl.deleteProgram(this.edgeProg);
    this.quadBuf = null;
    this.spriteProg = null;
    this.edgeProg = null;
    this.gl = null;
    this.ok = false;
  }
}
