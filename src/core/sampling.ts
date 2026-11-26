import type { Vec2, Vec3 } from './matrix';
function validate(lo: number, hi: number, n: number): void {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi || !Number.isInteger(n) || n < 2 || n > 2000)
    throw new Error('Sonlu ve artan aralık, 2–2000 örnek gerekli.');
}
function safe(fn: () => number): number { try { return fn(); } catch { return NaN; } }
const REFINE_STEPS = 48;
/** Last finite point next to the boundary between a finite `good` and a non-finite `bad` x. */
function domainEdge(fn: (x: number) => number, good: number, bad: number): Vec2 | undefined {
  let found: Vec2 | undefined;
  for (let i = 0; i < REFINE_STEPS; i++) {
    const m = (good+bad)/2, y = safe(() => fn(m));
    if (m === good || m === bad) break;
    if (Number.isFinite(y)) { good = m; found = [m,y]; } else bad = m;
  }
  return found;
}
/**
 * Narrows [a,b] around a pole or jump so each branch can be extended right up to it:
 * bisection on sign change for odd poles, golden-section on |f| for even ones.
 */
function poleEnds(fn: (x: number) => number, a: number, b: number, ya: number, yb: number): [Vec2 | undefined, Vec2 | undefined] {
  const signed = Math.sign(ya) !== Math.sign(yb);
  for (let i = 0; i < REFINE_STEPS; i++) {
    if (signed) {
      const m = (a+b)/2; if (m === a || m === b) break;
      const y = safe(() => fn(m)); if (!Number.isFinite(y)) break;
      if (Math.sign(y) === Math.sign(ya)) { a = m; ya = y; } else { b = m; yb = y; }
    } else {
      const m1 = a+(b-a)*0.382, m2 = a+(b-a)*0.618; if (m1 === a || m2 === b) break;
      const y1 = Math.abs(safe(() => fn(m1))), y2 = Math.abs(safe(() => fn(m2)));
      if (!Number.isFinite(y1) || !Number.isFinite(y2)) break;
      if (y1 > y2) b = m2; else a = m1;
    }
  }
  const left = safe(() => fn(a)), right = safe(() => fn(b));
  return [Number.isFinite(left) ? [a,left] : undefined,Number.isFinite(right) ? [b,right] : undefined];
}
export interface CurveOptions {
  /** Extend branches to domain edges and poles with extra samples (output may exceed n points). */
  refine?: boolean;
}
/** n evenly spaced samples including endpoints; invalid samples never join branches. */
export function sampleCurve(fn: (x: number) => number, lo: number, hi: number, n = 721, options: CurveOptions = {}): Vec2[][] {
  validate(lo,hi,n);
  const paths: Vec2[][] = []; let branch: Vec2[] = [];
  const flush = () => { if (branch.length) paths.push(branch); branch = []; };
  let invalidX: number | undefined;
  for (let i = 0; i < n; i++) {
    const x = lo+(hi-lo)*i/(n-1), y = safe(() => fn(x));
    if (!Number.isFinite(y)) {
      const previous = branch.at(-1);
      if (options.refine && previous) { const edge = domainEdge(fn,previous[0],x); if (edge) branch.push(edge); }
      flush(); invalidX = x; continue;
    }
    const previous = branch.at(-1);
    if (previous) {
      const middle = safe(() => fn((previous[0]+x)/2));
      // Midpoint deviation distinguishes a pole from a steep zero-crossing line.
      // A fixed magnitude floor also catches tan poles over wide x intervals.
      const jump = Math.abs(y-previous[1]);
      const signChangingPole = jump > 2 &&
        Math.sign(y) !== Math.sign(previous[1]) && Math.min(Math.abs(y),Math.abs(previous[1])) > 1 &&
        Math.abs(middle-(y/2+previous[1]/2)) > jump/4;
      // Even-order poles need no sign change: the midpoint rises above both ends.
      const midpointPeak = Math.abs(middle) > 2*Math.max(Math.abs(y),Math.abs(previous[1]));
      if (!Number.isFinite(middle) || signChangingPole || midpointPeak) {
        let start: Vec2 | undefined;
        if (options.refine) {
          if (!Number.isFinite(middle)) {
            const mid = (previous[0]+x)/2, end = domainEdge(fn,previous[0],mid);
            if (end) branch.push(end); start = domainEdge(fn,x,mid);
          } else {
            const [end,next] = poleEnds(fn,previous[0],x,previous[1],y);
            if (end && end[0] > previous[0]) branch.push(end); if (next && next[0] < x) start = next;
          }
        }
        flush(); if (start) branch.push(start);
      }
    } else if (options.refine && invalidX !== undefined) {
      const edge = domainEdge(fn,x,invalidX); if (edge) branch.push(edge);
    }
    invalidX = undefined;
    branch.push([x,y]);
  }
  flush(); return paths;
}
export interface SurfaceSamples { grid: Vec3[][]; mask: boolean[][] }
/** mask[row][column] is true iff that vertex is finite; rows follow y, columns x. */
export function sampleSurface(fn: (x: number, y: number) => number, lo: number, hi: number, n = 61): SurfaceSamples {
  validate(lo,hi,n);
  const grid: Vec3[][] = [], mask: boolean[][] = [];
  for (let row = 0; row < n; row++) {
    const points: Vec3[] = [], valid: boolean[] = [], y = lo+(hi-lo)*row/(n-1);
    for (let col = 0; col < n; col++) {
      const x = lo+(hi-lo)*col/(n-1), z = safe(() => fn(x,y));
      points.push([x,y,z]); valid.push(Number.isFinite(z));
    }
    grid.push(points); mask.push(valid);
  }
  return { grid, mask };
}
