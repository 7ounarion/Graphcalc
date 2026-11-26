import type { Vec2 } from '../core/matrix';
/** `scale` is pixels per x unit; `scaleY` (default: `scale`) is pixels per y unit. */
export interface Camera2D { x: number; y: number; scale: number; scaleY?: number }
export interface Bounds2D { minX: number; maxX: number; minY: number; maxY: number }
const MIN_SCALE = 1e-6, MAX_SCALE = 1e7;
/** Above this x/y distortion an independent-axis fit is used, when allowed. */
export const MAX_UNIFORM_DISTORTION = 4;
const clampScale = (s: number) => Math.max(MIN_SCALE,Math.min(MAX_SCALE,s));
export const scaleYOf = (camera: Camera2D): number => camera.scaleY ?? camera.scale;
export function worldToScreen(p: Vec2, camera: Camera2D, width: number, height: number): Vec2 {
  return [width/2+(p[0]-camera.x)*camera.scale,height/2-(p[1]-camera.y)*scaleYOf(camera)];
}
export function screenToWorld(p: Vec2, camera: Camera2D, width: number, height: number): Vec2 {
  return [camera.x+(p[0]-width/2)/camera.scale,camera.y-(p[1]-height/2)/scaleYOf(camera)];
}
/**
 * Fits bounds with 11% padding on each side. With `uniform` (default) both axes share one
 * scale, keeping circles round. Otherwise axes stay equal while the distortion is small and
 * become independent once one direction would be squashed more than MAX_UNIFORM_DISTORTION×.
 */
export function fitCamera(bounds: Bounds2D, width: number, height: number, uniform = true): Camera2D {
  // Uniform fits keep the original 1-unit floor so tiny or degenerate figures are not over-zoomed.
  const floor = uniform ? 1 : 1e-6;
  const sx = clampScale(Math.max(1,width)*0.78/Math.max(floor,bounds.maxX-bounds.minX));
  const sy = clampScale(Math.max(1,height)*0.78/Math.max(floor,bounds.maxY-bounds.minY));
  const x = (bounds.minX+bounds.maxX)/2, y = (bounds.minY+bounds.maxY)/2, equal = Math.min(sx,sy);
  if (uniform || Math.max(sx,sy)/equal <= MAX_UNIFORM_DISTORTION) return {x,y,scale:equal};
  return {x,y,scale:sx,scaleY:sy};
}
export function pointBounds(points: Vec2[]): Bounds2D {
  const finite = points.filter(p => p.every(Number.isFinite));
  if (!finite.length) return {minX:-5,maxX:5,minY:-5,maxY:5};
  return finite.reduce((b,p) => ({minX:Math.min(b.minX,p[0]),maxX:Math.max(b.maxX,p[0]),minY:Math.min(b.minY,p[1]),maxY:Math.max(b.maxY,p[1])}),
    {minX:Infinity,maxX:-Infinity,minY:Infinity,maxY:-Infinity});
}
/** A "nice" grid step (1, 2 or 5 × 10^k) roughly `pixels` apart at `scale` px/unit. */
export function gridStep(scale: number, pixels = 70): number {
  const raw = pixels/scale, base = 10**Math.floor(Math.log10(raw)), r = raw/base;
  return base*(r > 5 ? 10 : r > 2 ? 5 : r > 1 ? 2 : 1);
}
/** Formats a tick so float noise (0.30000000000000004) and huge/tiny values stay short. */
export function tickLabel(value: number, step: number): string {
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1e6 || abs < 1e-4) return value.toExponential(Math.max(0,Math.min(6,Math.floor(Math.log10(abs))-Math.floor(Math.log10(step)+1e-9))));
  const decimals = Math.max(0,Math.min(10,-Math.floor(Math.log10(step)+1e-9)));
  return value.toFixed(decimals);
}
/** Liang–Barsky: the part of segment a→b inside box [x0,y0,x1,y1], or undefined. */
export function clipSegment(a: Vec2, b: Vec2, box: readonly [number,number,number,number]): [Vec2,Vec2] | undefined {
  if (![...a,...b].every(Number.isFinite)) return undefined;
  const dx = b[0]-a[0], dy = b[1]-a[1]; let t0 = 0, t1 = 1;
  for (const [p,q] of [[-dx,a[0]-box[0]],[dx,box[2]-a[0]],[-dy,a[1]-box[1]],[dy,box[3]-a[1]]] as const) {
    if (p === 0) { if (q < 0) return undefined; continue; }
    const r = q/p;
    if (p < 0) { if (r > t1) return undefined; if (r > t0) t0 = r; } else { if (r < t0) return undefined; if (r < t1) t1 = r; }
  }
  return [[a[0]+t0*dx,a[1]+t0*dy],[a[0]+t1*dx,a[1]+t1*dy]];
}
type Pointer = {x: number; y: number};
export class Viewport2D {
  readonly canvas = document.createElement('canvas');
  camera: Camera2D = {x:0,y:0,scale:40};
  private grid = document.createElement('canvas');
  private context: CanvasRenderingContext2D;
  private observer: ResizeObserver;
  private frame = 0;
  private dirty = true;
  private disposed = false;
  private painter: (view: Viewport2D) => void = () => {};
  private times: number[] = [];
  private width = 1;
  private height = 1;
  private dpr = 1;
  private colors: Record<string,string> = {};
  /** Active pointers (mouse, pen, every touch finger) by id, at their last seen position. */
  private pointers = new Map<number,Pointer>();
  private pinch?: {distance: number; center: Vec2; world: Vec2; camera: Camera2D};
  private pendingBounds?: {bounds: Bounds2D; uniform: boolean};
  private host: HTMLElement;
  constructor(host: HTMLElement) {
    this.host = host;
    // E2E-only read access; ordinary application URLs expose no test hook.
    if (new URLSearchParams(location.search).has('test')) Object.assign(this.canvas, {__gc: {
      stats: () => this.stats(), pixel: (point: Vec2) => this.pixel(point),
      snapshot: () => ({disposed:this.disposed, pending:!!this.frame, width:this.width, height:this.height, camera:{...this.camera}}),
    }});
    this.canvas.setAttribute('aria-label','Etkileşimli 2D koordinat düzlemi'); this.canvas.setAttribute('role','img');
    this.host.append(this.canvas); this.context = this.canvas.getContext('2d')!;
    this.observer = new ResizeObserver(() => this.resize()); this.observer.observe(host);
    this.canvas.addEventListener('wheel',this.wheel,{passive:false});
    this.canvas.addEventListener('pointerdown',this.down); this.canvas.addEventListener('pointermove',this.move);
    this.canvas.addEventListener('pointerup',this.up); this.canvas.addEventListener('pointercancel',this.up);
    this.canvas.addEventListener('lostpointercapture',this.up);
    // iOS Safari fires its own pinch gestures in addition to pointer events.
    this.canvas.addEventListener('gesturestart',this.prevent); this.canvas.addEventListener('gesturechange',this.prevent);
    this.canvas.addEventListener('dblclick',this.reset); this.refreshTheme(); this.resize();
  }
  color(name: string): string { return this.colors[name] || '#168879'; }
  refreshTheme(): void {
    const css = getComputedStyle(this.host);
    for (const key of ['plot-bg','grid','axis','muted','teal','orange','purple','blue','ink']) this.colors[key] = css.getPropertyValue(`--${key}`).trim();
    this.dirty = true; this.request();
  }
  private resize(): void {
    const rect = this.host.getBoundingClientRect(); this.width = Math.max(1,rect.width); this.height = Math.max(1,rect.height);
    this.dpr = Math.max(1,window.devicePixelRatio || 1);
    for (const canvas of [this.canvas,this.grid]) { canvas.width = Math.round(this.width*this.dpr); canvas.height = Math.round(this.height*this.dpr); }
    if (this.pendingBounds) this.camera = fitCamera(this.pendingBounds.bounds,this.width,this.height,this.pendingBounds.uniform);
    this.dirty = true; this.request();
  }
  setPainter(painter: (view: Viewport2D) => void): void { this.painter = painter; this.request(); }
  request(): void {
    if (this.disposed || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0; const start = performance.now();
      if (this.dpr !== Math.max(1,window.devicePixelRatio || 1)) this.resize();
      if (this.dirty) this.drawGrid();
      this.context.setTransform(1,0,0,1,0,0); this.context.clearRect(0,0,this.canvas.width,this.canvas.height);
      this.context.drawImage(this.grid,0,0); this.context.setTransform(this.dpr,0,0,this.dpr,0,0);
      this.context.save(); this.painter(this); this.context.restore();
      this.times.push(performance.now()-start); if (this.times.length > 240) this.times.shift();
    });
  }
  stats(): number[] { return [...this.times]; }
  /** Visible world rectangle and canvas size in CSS pixels. */
  view(): Bounds2D & {width: number; height: number} {
    const lo = screenToWorld([0,this.height],this.camera,this.width,this.height), hi = screenToWorld([this.width,0],this.camera,this.width,this.height);
    return {minX:lo[0],maxX:hi[0],minY:lo[1],maxY:hi[1],width:this.width,height:this.height};
  }
  fit(bounds: Bounds2D, uniform = true): void {
    this.pendingBounds = {bounds,uniform}; this.camera = fitCamera(bounds,this.width,this.height,uniform); this.changed();
  }
  reset = (): void => { this.pendingBounds = undefined; this.camera = {x:0,y:0,scale:Math.min(this.width,this.height)/12}; this.changed(); };
  pixel(p: Vec2): Vec2 { return worldToScreen(p,this.camera,this.width,this.height); }
  path(points: Vec2[], color = 'teal', width = 2.5, dashed = false, fill = false): void {
    const c = this.context; c.beginPath();
    const screen = points.map(p => this.pixel(p));
    if (fill) {
      // Filled shapes are small, closed figures; clamping keeps them finite for every backend.
      const limit = 1e5+Math.max(this.width,this.height), clamp = (v: number) => Math.max(-limit,Math.min(limit,v));
      screen.forEach(([x,y],i) => { if (i === 0) c.moveTo(clamp(x),clamp(y)); else c.lineTo(clamp(x),clamp(y)); });
    } else {
      // Strokes are clipped segment by segment so far-away endpoints keep the true direction.
      const margin = 50, box = [-margin,-margin,this.width+margin,this.height+margin] as const;
      let pen: Vec2 | undefined;
      for (let i = 1; i < screen.length; i++) {
        const part = clipSegment(screen[i-1]!,screen[i]!,box); if (!part) { pen = undefined; continue; }
        if (!pen || pen[0] !== part[0][0] || pen[1] !== part[0][1]) c.moveTo(part[0][0],part[0][1]);
        c.lineTo(part[1][0],part[1][1]); pen = part[1];
      }
    }
    c.strokeStyle = this.color(color); c.lineWidth = width; c.lineJoin = 'round'; c.setLineDash(dashed ? [5,5] : []);
    if (fill) { c.closePath(); c.save(); c.globalAlpha = 0.13; c.fillStyle = this.color(color); c.fill(); c.restore(); }
    c.stroke(); c.setLineDash([]);
  }
  dot(point: Vec2, label: string, color = 'teal'): void {
    const [x,y] = this.pixel(point), c = this.context;
    c.beginPath(); c.arc(x,y,4,0,2*Math.PI); c.fillStyle = this.color('plot-bg'); c.fill();
    c.strokeStyle = this.color(color); c.lineWidth = 2; c.stroke(); c.fillStyle = this.color(color); c.font = '600 12px system-ui'; c.fillText(label,x+9,y-9);
  }
  arrow(point: Vec2, label: string, color: string): void {
    this.path([[0,0],point],color,3); const [x,y] = this.pixel(point), [ox,oy] = this.pixel([0,0]);
    const angle = Math.atan2(y-oy,x-ox), c = this.context;
    c.beginPath(); c.moveTo(x,y); c.lineTo(x-10*Math.cos(angle-0.4),y-10*Math.sin(angle-0.4));
    c.lineTo(x-10*Math.cos(angle+0.4),y-10*Math.sin(angle+0.4)); c.closePath(); c.fillStyle = this.color(color); c.fill(); this.dot(point,label,color);
  }
  private drawGrid(): void {
    this.dirty = false; const c = this.grid.getContext('2d')!; c.setTransform(this.dpr,0,0,this.dpr,0,0);
    c.fillStyle = this.color('plot-bg'); c.fillRect(0,0,this.width,this.height);
    const view = this.view(), lo = [view.minX,view.minY], hi = [view.maxX,view.maxY];
    const origin = this.pixel([0,0]); c.font = '11px system-ui';
    for (const axis of [0,1] as const) {
      const step = gridStep(axis === 0 ? this.camera.scale : scaleYOf(this.camera));
      const first = Math.ceil(lo[axis]!/step), last = Math.floor(hi[axis]!/step);
      if (!Number.isFinite(first) || !Number.isFinite(last) || last-first > 400) continue;
      for (let i = first; i <= last; i++) {
        const v = i*step, pos = this.pixel(axis === 0 ? [v,0] : [0,v]);
        c.beginPath(); c.strokeStyle = this.color(i === 0 ? 'axis' : 'grid'); c.lineWidth = i === 0 ? 1.5 : 1;
        if (axis === 0) { c.moveTo(pos[0],0); c.lineTo(pos[0],this.height); } else { c.moveTo(0,pos[1]); c.lineTo(this.width,pos[1]); } c.stroke();
        if (i && !(axis === 1 && pos[1] < 36)) { c.fillStyle = this.color('muted'); c.fillText(tickLabel(v,step),axis === 0 ? pos[0]+4 : Math.max(8,Math.min(this.width-42,origin[0]+7)),axis === 0 ? Math.max(16,Math.min(this.height-8,origin[1]+17)) : pos[1]-5); }
      }
    }
    c.fillStyle = this.color('ink'); c.fillText('x',this.width-15,Math.max(16,Math.min(this.height-8,origin[1]-10)));
    c.fillText('y',Math.max(10,Math.min(this.width-15,origin[0]+12)),17);
  }
  private changed(): void { this.dirty = true; this.request(); }
  /** Scales both axes by `factor` (or only x with `xOnly`) keeping `screen` fixed. */
  private zoomAt(screen: Vec2, factor: number, xOnly = false): void {
    this.pendingBounds = undefined;
    const before = screenToWorld(screen,this.camera,this.width,this.height), sy = scaleYOf(this.camera);
    const next: Camera2D = {...this.camera,scale:clampScale(this.camera.scale*factor)};
    if (!xOnly) next.scaleY = clampScale(sy*factor); else next.scaleY = sy;
    if (next.scaleY === next.scale) delete next.scaleY;
    this.camera = next;
    const after = screenToWorld(screen,this.camera,this.width,this.height);
    this.camera.x += before[0]-after[0]; this.camera.y += before[1]-after[1]; this.changed();
  }
  private local(e: {clientX: number; clientY: number}): Vec2 { const rect = this.canvas.getBoundingClientRect(); return [e.clientX-rect.left,e.clientY-rect.top]; }
  private wheel = (e: WheelEvent): void => {
    e.preventDefault();
    // Shift+wheel is often delivered as horizontal scroll; line/page modes come from some mice.
    const delta = e.shiftKey ? e.deltaY || e.deltaX : e.deltaY; if (!delta) return;
    const raw = delta*(e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? this.height : 1);
    this.zoomAt(this.local(e),Math.exp(-Math.max(-200,Math.min(200,raw))*0.002),e.shiftKey);
  };
  private prevent = (e: Event): void => { e.preventDefault(); };
  /** Re-anchors a two-finger gesture whenever the set of fingers changes, so nothing jumps. */
  private startPinch(): void {
    const [a,b] = [...this.pointers.values()];
    if (!a || !b) { this.pinch = undefined; return; }
    const rect = this.canvas.getBoundingClientRect(), center: Vec2 = [(a.x+b.x)/2-rect.left,(a.y+b.y)/2-rect.top];
    this.pinch = {distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),center,world:screenToWorld(center,this.camera,this.width,this.height),camera:{...this.camera}};
  }
  private down = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault(); this.pendingBounds = undefined;
    // Without capture a release off the canvas would never arrive and leave a stale "finger".
    try { this.canvas.setPointerCapture(e.pointerId); } catch { return; }
    this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    this.startPinch();
  };
  private move = (e: PointerEvent): void => {
    const last = this.pointers.get(e.pointerId); if (!last) return;
    const dx = e.clientX-last.x, dy = e.clientY-last.y; last.x = e.clientX; last.y = e.clientY;
    if (this.pinch && this.pointers.size >= 2) {
      const [a,b] = [...this.pointers.values()], rect = this.canvas.getBoundingClientRect();
      const factor = Math.max(1,Math.hypot(a!.x-b!.x,a!.y-b!.y))/this.pinch.distance;
      const center: Vec2 = [(a!.x+b!.x)/2-rect.left,(a!.y+b!.y)/2-rect.top], start = this.pinch.camera;
      const camera: Camera2D = {x:0,y:0,scale:clampScale(start.scale*factor)};
      if (start.scaleY !== undefined) camera.scaleY = clampScale(start.scaleY*factor);
      // Keep the world point that started under the fingers' midpoint under it now (zoom + pan).
      camera.x = this.pinch.world[0]-(center[0]-this.width/2)/camera.scale;
      camera.y = this.pinch.world[1]+(center[1]-this.height/2)/scaleYOf(camera);
      this.camera = camera; this.changed(); return;
    }
    if (!dx && !dy) return;
    this.camera = {...this.camera,x:this.camera.x-dx/this.camera.scale,y:this.camera.y+dy/scaleYOf(this.camera)}; this.changed();
  };
  private up = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return;
    this.startPinch();
  };
  destroy(): void { this.disposed = true; cancelAnimationFrame(this.frame); this.observer.disconnect(); this.canvas.remove(); }
}
