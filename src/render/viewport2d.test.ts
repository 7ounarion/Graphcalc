import { expect, it } from 'vitest';
import { clipSegment, fitCamera, gridStep, pointBounds, screenToWorld, tickLabel, worldToScreen } from './viewport2d';
it('preserves equal scale and round trips translated screen coordinates',() => {
  const c = {x:3,y:-2,scale:37}, p: [number,number] = [-4,6];
  const pixel = worldToScreen(p,c,800,450), result = screenToWorld(pixel,c,800,450);
  expect(result[0]).toBeCloseTo(p[0]); expect(result[1]).toBeCloseTo(p[1]);
  expect(worldToScreen([4,-2],c,800,450)[0]-400).toBe(37);
  expect(225-worldToScreen([3,-1],c,800,450)[1]).toBe(37);
});
it('fits the tall matrix image with padding in landscape and narrow views',() => {
  const points: [number,number][] = [[0,0],[3,1],[3,12],[0,11],[1,1]];
  for (const [w,h] of [[700,450],[350,230]]) {
    const camera = fitCamera(pointBounds(points),w!,h!);
    for (const p of points) { const [x,y] = worldToScreen(p,camera,w!,h!); expect(x).toBeGreaterThan(0); expect(x).toBeLessThan(w!); expect(y).toBeGreaterThan(0); expect(y).toBeLessThan(h!); }
  }
});
it('provides finite fit for coincident and empty geometry',() => {
  expect(Object.values(fitCamera(pointBounds([[2,2]]),800,450)).every(Number.isFinite)).toBe(true);
  expect(pointBounds([])).toEqual({minX:-5,maxX:5,minY:-5,maxY:5});
});
it('uses independent axes only when an equal fit would squash the graph',() => {
  const flat = fitCamera({minX:-100,maxX:100,minY:-1,maxY:1},800,450,false);
  expect(flat.scaleY).toBeGreaterThan(flat.scale*50);
  const tall = fitCamera({minX:-100,maxX:100,minY:0,maxY:10000},800,450,false);
  expect(tall.scaleY!).toBeLessThan(tall.scale/10);
  const near = fitCamera({minX:-5,maxX:5,minY:-4,maxY:4},800,450,false);
  expect(near.scaleY).toBeUndefined();
  expect(fitCamera({minX:-100,maxX:100,minY:-1,maxY:1},800,450).scaleY).toBeUndefined();
  for (const camera of [flat,tall]) for (const p of [[-100,-1],[100,1],[0,0]] as [number,number][]) {
    const back = screenToWorld(worldToScreen(p,camera,800,450),camera,800,450);
    expect(back[0]).toBeCloseTo(p[0]); expect(back[1]).toBeCloseTo(p[1]);
  }
});
it('chooses 1-2-5 grid steps and prints ticks without float noise',() => {
  expect(gridStep(40)).toBe(2); expect(gridStep(0.035)).toBe(2000); expect(gridStep(700)).toBe(0.1);
  expect(tickLabel(0.30000000000000004,0.1)).toBe('0.3');
  expect(tickLabel(2000,1000)).toBe('2000'); expect(tickLabel(-0.5,0.5)).toBe('-0.5');
  expect(tickLabel(3e7,1e7)).toBe('3e+7');
});
it('clips segments without bending them',() => {
  const box = [0,0,100,100] as const;
  const part = clipSegment([-1000,50-500],[1000,50+500],box)!;
  const slope = (part[1][1]-part[0][1])/(part[1][0]-part[0][0]);
  expect(slope).toBeCloseTo(0.5); expect(part[0][0]).toBeCloseTo(0); expect(part[1][0]).toBeCloseTo(100);
  expect(clipSegment([-10,-10],[-5,200],box)).toBeUndefined();
  expect(clipSegment([10,10],[20,20],box)).toEqual([[10,10],[20,20]]);
  expect(clipSegment([0,0],[NaN,1],box)).toBeUndefined();
});
