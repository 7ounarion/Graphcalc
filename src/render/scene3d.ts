import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { layoutLabels } from './label-layout';
import type { ScreenPoint, ScreenSegment } from './label-layout';

/** Releases resources owned by a detached scene subtree, including label nodes. */
export function disposeObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse(object => {
    if (object instanceof CSS2DObject) object.element.remove();
    if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
      geometries.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        materials.add(material);
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) textures.add(value);
        }
      }
    }
  });
  textures.forEach(texture => texture.dispose());
  materials.forEach(material => material.dispose());
  geometries.forEach(geometry => geometry.dispose());
  root.removeFromParent();
  root.clear();
}

export function label3D(text: string, position: THREE.Vector3, color: string): CSS2DObject {
  const element = document.createElement('span');
  element.textContent = text;
  Object.assign(element.style, {
    color, font: '600 14px system-ui', padding: '2px 5px', borderRadius: '4px',
    background: 'var(--scene3d-label-background)', pointerEvents: 'none', whiteSpace: 'nowrap',
  });
  const label = new CSS2DObject(element);
  label.position.copy(position);
  return label;
}

/** Azimuth of a z-up camera offset, in radians. */
export const azimuthOf = (offset: THREE.Vector3): number => Math.atan2(offset.y, offset.x);

/**
 * Angular velocity (rad/s) of the most recent drag, from timestamped azimuth samples.
 * Wrap-around at ±π is unwrapped; samples older than `window` ms before the last are ignored.
 * Returns 0 when the pointer rested before release, so a careful placement never spins.
 */
export function flingVelocity(samples: readonly { t: number; a: number }[], releasedAt: number, window = 120): number {
  const last = samples.at(-1);
  if (!last || releasedAt - last.t > 90) return 0;
  const recent = samples.filter(sample => last.t - sample.t <= window);
  if (recent.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < recent.length; i++) {
    let delta = recent[i]!.a - recent[i - 1]!.a;
    if (delta > Math.PI) delta -= 2 * Math.PI;
    if (delta < -Math.PI) delta += 2 * Math.PI;
    total += delta;
  }
  const seconds = (last.t - recent[0]!.t) / 1000;
  if (seconds < 0.012) return 0;
  const velocity = total / seconds;
  return Math.abs(velocity) < 0.35 ? 0 : Math.sign(velocity) * Math.min(4, Math.abs(velocity));
}

export type ViewPreset = 'xy' | 'xz' | 'yz' | '3d';
const PRESETS: Record<ViewPreset, THREE.Vector3> = {
  // A hair off the pole: OrbitControls cannot look exactly along its up axis.
  xy: new THREE.Vector3(0, -0.0015, 1).normalize(),
  xz: new THREE.Vector3(0, -1, 0),
  yz: new THREE.Vector3(1, 0, 0),
  '3d': new THREE.Vector3(7, -10, 7).normalize(),
};
const Z = new THREE.Vector3(0, 0, 1);
const AUTO_SPIN = 0.6;

/** Returns the readout text for a tapped surface point, or null when it is not pickable. */
export type Picker = (hit: THREE.Intersection) => string | null;

export class Scene3D {
  readonly scene = new THREE.Scene();
  readonly content = new THREE.Group();
  readonly camera = new THREE.PerspectiveCamera(42, 1, 0.01, 1000);
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  private readonly labels = new CSS2DRenderer();
  private readonly reference = new THREE.Group();
  private readonly pickGroup = new THREE.Group();
  private readonly observer: ResizeObserver;
  private readonly visibility: IntersectionObserver;
  private readonly host: HTMLElement;
  private readonly tools: HTMLElement;
  private readonly spinButton: HTMLButtonElement;
  private readonly events = new AbortController();
  private readonly labelSizes = new WeakMap<HTMLElement, { text: string; width: number; height: number }>();
  private frame = 0;
  private disposed = false;
  private visible = true;
  private dark = false;
  private extent = 3;
  private showGrid = true;
  /** Azimuthal spin in rad/s; persists until the user touches the scene again. */
  private spin = 0;
  private lastFrame = 0;
  private dragging = false;
  private lastMove = 0;
  private samples: { t: number; a: number }[] = [];
  private tap?: { x: number; y: number; t: number; id: number };
  private tween?: { from: THREE.Vector3; to: THREE.Vector3; start: number; distance: number };
  private picker?: Picker;

  constructor(host: HTMLElement, theme: 'light' | 'dark' = 'light') {
    this.host = host;
    host.style.position = 'relative';
    host.style.overflow = 'hidden';
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // E2E-only read access, including the detached canvas after disposal.
    if (new URLSearchParams(location.search).has('test')) Object.assign(this.renderer.domElement, {__gc: {
      snapshot: () => ({disposed:this.disposed, pending:!!this.frame, contextLost:this.renderer.getContext().isContextLost(),
        camera:this.camera.position.toArray(), spin:this.spin}),
    }});
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    canvas.setAttribute('aria-label', '3D sahne. Sürükleyerek döndür, fırlatınca kendiliğinden döner; tekerlek veya iki parmakla yakınlaştır. Ok tuşları döndürür, + ve − yakınlaştırır, boşluk dönmeyi açıp kapatır.');
    canvas.tabIndex = 0;
    Object.assign(this.labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
    this.tools = document.createElement('div');
    this.tools.className = 'scene3d-tools';
    this.tools.setAttribute('role', 'toolbar');
    this.tools.setAttribute('aria-label', '3D görünüm');
    host.append(canvas, this.labels.domElement, this.tools);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(7, -10, 7);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.addEventListener('change', this.changed);
    this.controls.addEventListener('end', this.released);
    this.scene.add(this.content, this.reference, this.pickGroup, new THREE.HemisphereLight(0xffffff, 0x65758a, 2));
    const light = new THREE.DirectionalLight(0xffffff, 2.5);
    light.position.set(4, -6, 10);
    this.scene.add(light);

    const signal = this.events.signal;
    // Capture phase: runs before OrbitControls, so a touch always stops the spin first.
    canvas.addEventListener('pointerdown', this.pointerDown, { capture: true, signal });
    canvas.addEventListener('pointerup', this.pointerUp, { signal });
    canvas.addEventListener('pointercancel', () => { this.tap = undefined; }, { signal });
    canvas.ownerDocument.addEventListener('pointermove', () => { if (this.dragging) this.lastMove = performance.now(); }, { signal, passive: true });
    canvas.addEventListener('keydown', this.keyDown, { signal });
    this.spinButton = this.toolButton('⟳ Döndür', 'Sahneyi kendiliğinden döndür', () => this.setSpin(this.spin ? 0 : AUTO_SPIN));
    this.spinButton.setAttribute('aria-pressed', 'false');
    for (const [preset, text, title] of [['xy', 'xy', 'Üstten bak (xy düzlemi)'], ['xz', 'xz', 'Önden bak (xz düzlemi)'],
      ['yz', 'yz', 'Yandan bak (yz düzlemi)'], ['3d', '3B', 'Standart 3B görünüm']] as const) {
      this.toolButton(text, title, () => this.view(preset));
    }
    const gridButton = this.toolButton('Izgara', 'Eksenleri ve ızgarayı göster/gizle', () => {
      this.showGrid = !this.showGrid;
      gridButton.setAttribute('aria-pressed', String(this.showGrid));
      this.reference.visible = this.showGrid;
      this.invalidate();
    });
    gridButton.setAttribute('aria-pressed', 'true');

    this.setTheme(theme);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(host);
    // Off-screen (e.g. scrolled away on a phone) scenes stop drawing; the spin resumes on return.
    this.visibility = new IntersectionObserver(entries => {
      this.visible = entries.some(entry => entry.isIntersecting);
      if (this.visible) this.invalidate();
    });
    this.visibility.observe(host);
    this.resize();
  }

  private toolButton(text: string, title: string, action: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', action, { signal: this.events.signal });
    this.tools.append(button);
    return button;
  }

  readonly invalidate = (): void => {
    if (!this.disposed && this.visible && !this.frame) this.frame = requestAnimationFrame(this.render);
  };

  private readonly changed = (): void => {
    // Only frames caused by real pointer motion count; damping frames after the finger
    // stopped would otherwise make a careful release look like a fling.
    if (this.dragging && performance.now() - this.lastMove < 40) {
      const t = performance.now();
      this.samples.push({ t, a: azimuthOf(this.camera.position.clone().sub(this.controls.target)) });
      while (this.samples.length > 2 && t - this.samples[0]!.t > 200) this.samples.shift();
    }
    this.invalidate();
  };

  private readonly pointerDown = (event: PointerEvent): void => {
    this.setSpin(0);
    this.tween = undefined;
    this.controls.enableDamping = true;
    // A second finger (pinch) or a non-left mouse button is never a tap.
    const first = !this.dragging;
    this.dragging = true;
    this.samples = [];
    this.lastMove = 0;
    this.tap = first && (event.pointerType !== 'mouse' || event.button === 0)
      ? { x: event.clientX, y: event.clientY, t: performance.now(), id: event.pointerId } : undefined;
  };

  private readonly released = (): void => {
    if (!this.dragging) return;
    this.dragging = false;
    const now = performance.now();
    const velocity = now - this.lastMove > 60 ? 0 : flingVelocity(this.samples, now);
    this.samples = [];
    if (velocity) this.setSpin(velocity);
  };

  private readonly pointerUp = (event: PointerEvent): void => {
    const tap = this.tap;
    this.tap = undefined;
    if (!tap || tap.id !== event.pointerId || !this.picker) return;
    if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 6 || performance.now() - tap.t > 500) return;
    this.pick(event.clientX, event.clientY);
  };

  private readonly keyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return; // Leave browser zoom and shortcuts alone.
    const step = THREE.MathUtils.degToRad(event.shiftKey ? 15 : 5);
    const offset = this.camera.position.clone().sub(this.controls.target);
    switch (event.key) {
      case 'ArrowLeft': offset.applyAxisAngle(Z, -step); break;
      case 'ArrowRight': offset.applyAxisAngle(Z, step); break;
      case 'ArrowUp': case 'ArrowDown': {
        const axis = new THREE.Vector3().crossVectors(Z, offset).normalize();
        if (axis.lengthSq() === 0) return;
        const turned = offset.clone().applyAxisAngle(axis, event.key === 'ArrowUp' ? -step : step);
        const polar = turned.angleTo(Z);
        if (polar < 0.01 || polar > Math.PI - 0.01) return;
        offset.copy(turned);
        break;
      }
      case '+': case '=': offset.multiplyScalar(0.88); break;
      case '-': case '_': offset.multiplyScalar(1 / 0.88); break;
      case ' ': this.setSpin(this.spin ? 0 : AUTO_SPIN); event.preventDefault(); return;
      default: return;
    }
    event.preventDefault();
    this.setSpin(0);
    this.tween = undefined;
    this.controls.enableDamping = true;
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
    this.invalidate();
  };

  /** Starts (rad/s, sign = direction) or stops (0) the persistent rotation about z. */
  setSpin(velocity: number): void {
    this.spin = velocity;
    this.spinButton.setAttribute('aria-pressed', String(velocity !== 0));
    this.lastFrame = 0;
    this.invalidate();
  }

  /** Animates to a standard viewing direction, keeping the current distance and target. */
  view(preset: ViewPreset): void {
    this.setSpin(0);
    const offset = this.camera.position.clone().sub(this.controls.target);
    this.tween = { from: offset.clone().normalize(), to: PRESETS[preset].clone(), start: performance.now(), distance: offset.length() };
    // Damping would otherwise keep adding leftover drag motion on top of the animation.
    this.controls.enableDamping = false;
    this.invalidate();
  }

  setPicker(picker: Picker | undefined): void {
    this.picker = picker;
    if (!picker) this.clearPick();
  }

  clearPick(): void {
    for (const child of [...this.pickGroup.children]) disposeObject(child);
    this.invalidate();
  }

  private pick(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, this.camera);
    const hit = raycaster.intersectObject(this.content, true).find(candidate => {
      const object = candidate.object;
      if (!(object instanceof THREE.Mesh) || !object.visible) return false;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      return !materials.some(material => 'wireframe' in material && material.wireframe);
    });
    this.clearPick();
    const text = hit && this.picker?.(hit);
    if (!hit || !text) return;
    const marker = new THREE.Mesh(new THREE.SphereGeometry(this.extent * 0.018, 16, 12),
      new THREE.MeshBasicMaterial({ color: this.dark ? 0xffca74 : 0xb85c00, depthTest: false }));
    marker.renderOrder = 10;
    marker.position.copy(hit.point);
    this.pickGroup.add(marker, label3D(text, hit.point, this.dark ? '#ffca74' : '#8a4600'));
    this.invalidate();
  }

  private readonly render = (now: number): void => {
    this.frame = 0;
    if (this.disposed) return;
    const dt = this.lastFrame ? Math.min(0.05, (now - this.lastFrame) / 1000) : 1 / 60;
    this.lastFrame = now;
    let animating = false;
    if (this.tween) {
      const t = Math.min(1, (now - this.tween.start) / 450);
      const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      const rotation = new THREE.Quaternion().setFromUnitVectors(this.tween.from, this.tween.to);
      const direction = this.tween.from.clone().applyQuaternion(new THREE.Quaternion().slerp(rotation, eased));
      this.camera.position.copy(this.controls.target).addScaledVector(direction, this.tween.distance);
      if (t >= 1) { this.tween = undefined; this.controls.enableDamping = true; } else animating = true;
    } else if (this.spin && !this.dragging) {
      const offset = this.camera.position.clone().sub(this.controls.target).applyAxisAngle(Z, this.spin * dt);
      this.camera.position.copy(this.controls.target).add(offset);
      animating = true;
    }
    // OrbitControls emits change while damping settles, scheduling only necessary frames.
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
    this.layoutLabels();
    if (animating) this.invalidate();
    else this.lastFrame = 0;
  };

  /** Label text never changes after creation in practice; measuring once avoids a forced layout per frame. */
  private labelSize(element: HTMLElement): { width: number; height: number } {
    const text = element.textContent ?? '';
    const cached = this.labelSizes.get(element);
    if (cached && cached.text === text) return cached;
    const size = { text, width: element.offsetWidth, height: element.offsetHeight };
    if (size.width > 0) this.labelSizes.set(element, size);
    return size;
  }

  private layoutLabels(): void {
    const width = this.host.clientWidth;
    const height = this.host.clientHeight;
    const project = (point: THREE.Vector3): THREE.Vector3 => {
      point.project(this.camera);
      return point.set((point.x + 1) * width / 2, (1 - point.y) * height / 2, point.z);
    };
    const origin = project(new THREE.Vector3());
    const labels: CSS2DObject[] = [];
    const arrows: ScreenSegment[] = [];
    this.scene.traverseVisible(object => {
      if (object instanceof CSS2DObject) labels.push(object);
      if (object instanceof THREE.ArrowHelper) {
        const start = project(object.getWorldPosition(new THREE.Vector3()));
        const end = project(object.cone.getWorldPosition(new THREE.Vector3()));
        // Do not project segments crossing the camera plane into huge obstacles.
        if (start.z >= -1 && start.z <= 1 && end.z >= -1 && end.z <= 1) arrows.push({ start, end });
      }
    });
    const anchors = labels.map(label => {
      const point = project(label.getWorldPosition(new THREE.Vector3()));
      const size = this.labelSize(label.element);
      return {
        x: point.z >= -1 && point.z <= 1 ? point.x : -Infinity, y: point.y,
        width: size.width, height: size.height,
        direction: { x: point.x - origin.x, y: point.y - origin.y },
      };
    });
    const placements = layoutLabels(anchors, arrows, width, height);
    labels.forEach((label, index) => {
      const placement: ScreenPoint | null = placements[index]!;
      label.element.style.visibility = placement ? 'visible' : 'hidden';
      label.element.style.translate = placement
        ? `${placement.x - anchors[index]!.x}px ${placement.y - anchors[index]!.y}px` : '';
    });
  }

  readonly resize = (): void => {
    if (this.disposed) return;
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.labels.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  };

  setTheme(theme: 'light' | 'dark'): void {
    this.dark = theme === 'dark';
    this.scene.background = new THREE.Color(this.dark ? 0x101c29 : 0xf4f8fb);
    this.host.style.setProperty('--scene3d-label-background', this.dark ? '#101c29' : '#f4f8fb');
    this.updateReference();
    this.invalidate();
  }

  private updateReference(): void {
    for (const child of [...this.reference.children]) disposeObject(child);
    const length = this.extent;
    const colors = this.dark ? ['#65d9ce', '#c5a0ff', '#ffca74'] : ['#007a70', '#7750b5', '#985a00'];
    for (let axis = 0; axis < 3; axis++) {
      const direction = new THREE.Vector3().setComponent(axis, 1);
      const arrow = new THREE.ArrowHelper(direction, direction.clone().multiplyScalar(-length), 2 * length,
        colors[axis], length * 0.055, length * 0.025);
      this.reference.add(arrow, label3D(['x', 'y', 'z'][axis]!, direction.multiplyScalar(length * 1.07), colors[axis]!));
    }
    const grid = new THREE.GridHelper(length * 2, 20, this.dark ? 0x3e5268 : 0xa8bbc9, this.dark ? 0x29394b : 0xd9e2e9);
    grid.rotation.x = Math.PI / 2;
    this.reference.add(grid);
  }

  fit(box: THREE.Box3): void {
    if (box.isEmpty() || ![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite)) return;
    this.tween = undefined;
    this.controls.enableDamping = true;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(0.5, box.getSize(new THREE.Vector3()).length() / 2);
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const limitingFov = Math.min(halfFov, Math.atan(Math.tan(halfFov) * this.camera.aspect));
    const distance = 1.4 * radius / Math.sin(limitingFov);
    const direction = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(direction, distance);
    this.camera.near = Math.max(0.0001, distance / 10000);
    this.camera.far = Math.max(100, distance * 100);
    this.controls.maxDistance = distance * 20;
    this.camera.updateProjectionMatrix();
    this.extent = Math.max(1.5, ...box.min.toArray().map(Math.abs), ...box.max.toArray().map(Math.abs)) * 1.15;
    this.updateReference();
    this.controls.update();
    this.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.events.abort();
    this.observer.disconnect();
    this.visibility.disconnect();
    this.controls.removeEventListener('change', this.changed);
    this.controls.removeEventListener('end', this.released);
    this.controls.dispose();
    disposeObject(this.scene);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.labels.domElement.remove();
    this.tools.remove();
  }
}
