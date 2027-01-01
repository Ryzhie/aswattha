// W49 — the camera grabs the content: orbit and pan follow the hand, zoom
// anchors at the pointer. Regression tests for the direction complaint.
import { describe, expect, it } from "vitest";
import { buildMatrix, defaultCamera, dragCamera, pixelFocal, projectPoint, zoomAtPointer } from "../camera";

const W = 1440;
const H = 900;
type Cam = ReturnType<typeof defaultCamera>;

function proj(cam: Cam, x: number, y: number, z: number) {
  const m = new Float32Array(16);
  buildMatrix(cam, W, H, m);
  return projectPoint(m, cam, x, y, z, W, H)!;
}

describe("graph camera conventions (W49)", () => {
  it("3D orbit: dragging right spins the tree right (content follows the hand)", () => {
    const cam = defaultCamera(false);
    const before = proj(cam, 300, 0, 300);
    dragCamera(cam, { ...cam }, 40, 0, false);
    const after = proj(cam, 300, 0, 300);
    expect(after.x - before.x).toBeGreaterThan(0);
  });

  it("3D orbit: dragging down tips the tree down (content follows the hand)", () => {
    const cam = defaultCamera(false);
    const before = proj(cam, 300, 200, 300);
    dragCamera(cam, { ...cam }, 0, 40, false);
    const after = proj(cam, 300, 200, 300);
    expect(after.y - before.y).toBeGreaterThan(0);
  });

  it("2D flat pan: content follows the pointer 1:1", () => {
    const cam = defaultCamera(true);
    const before = proj(cam, 300, 0, 300);
    dragCamera(cam, { ...cam }, 40, 30, false);
    const after = proj(cam, 300, 0, 300);
    expect(after.x - before.x).toBeCloseTo(40, 4);
    expect(after.y - before.y).toBeCloseTo(30, 4);
  });

  it("3D pan: content follows the pointer 1:1 at the focal plane", () => {
    const cam = defaultCamera(false);
    const f = pixelFocal(W, H);
    const rx = Math.cos(cam.yaw);
    const rz = -Math.sin(cam.yaw);
    const px = rx * 300;
    const pz = rz * 300;
    const before = proj(cam, px, 0, pz);
    const from = { ...cam };
    dragCamera(cam, from, 40, 0, true, from.dist / f);
    const after = proj(cam, px, 0, pz);
    expect(after.x - before.x).toBeCloseTo(40, 1);
  });

  it("3D pan default scale still pans rightward (no sign regression)", () => {
    const cam = defaultCamera(false);
    const before = proj(cam, 300, 0, 300);
    dragCamera(cam, { ...cam }, 40, 0, true);
    const after = proj(cam, 300, 0, 300);
    expect(after.x - before.x).toBeGreaterThan(0);
  });

  it("wheel zoom anchors at the pointer (3D, zoom in)", () => {
    const cam = defaultCamera(false);
    const before = proj(cam, 300, 0, 300);
    zoomAtPointer(cam, before.x, before.y, W, H, 0.7, 90000);
    const after = proj(cam, 300, 0, 300);
    expect(after.x - before.x).toBeCloseTo(0, 4);
    expect(after.y - before.y).toBeCloseTo(0, 4);
  });

  it("wheel zoom anchors at the pointer (3D, zoom out)", () => {
    const cam = defaultCamera(false);
    const before = proj(cam, -500, 100, -200);
    zoomAtPointer(cam, before.x, before.y, W, H, 1.6, 90000);
    const after = proj(cam, -500, 100, -200);
    expect(after.x - before.x).toBeCloseTo(0, 4);
    expect(after.y - before.y).toBeCloseTo(0, 4);
  });

  it("wheel zoom anchors at the pointer (2D flat)", () => {
    const cam = defaultCamera(true);
    const before = proj(cam, 300, 0, 300);
    zoomAtPointer(cam, before.x, before.y, W, H, 0.7, 90000);
    const after = proj(cam, 300, 0, 300);
    expect(after.x - before.x).toBeCloseTo(0, 4);
    expect(after.y - before.y).toBeCloseTo(0, 4);
  });

  it("zoom clamps to the distance bounds like zoomCamera", () => {
    const cam = defaultCamera(false);
    zoomAtPointer(cam, 100, 100, W, H, 0.001, 90000);
    expect(cam.dist).toBeGreaterThanOrEqual(60);
    zoomAtPointer(cam, 100, 100, W, H, 4000, 90000);
    expect(cam.dist).toBeLessThanOrEqual(90000);
  });
});
