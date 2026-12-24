import { useEffect, useRef } from 'react';
import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { InstrumentId } from '../../../shared/instruments';
import { buildInstrument, dimensions } from '@/lib/instrument/model';
import { stringBank } from '@/lib/instrument/strings';
import type { loadHands } from '@/lib/instrument/hands';
import { fretWindow } from '@/lib/music/practice';
import type { FretboardNote } from './Fretboard';

export type Shot = 'full' | 'neck' | 'follow';
interface Props {
  instrument: InstrumentId;
  strings: number;
  capo: number;
  notes: FretboardNote[];
  colors: string[];
  shot: Shot;
  reset: number;
  flipped: boolean;
  wireframe: boolean;
  hands: boolean;
  playing: boolean;
  getTick: () => number;
  onHandError: () => void;
  onFret: (string: number, fret: number) => void;
  onUnavailable: () => void;
}

// Billboards keep note numbers readable when the instrument is viewed from the player's side.
function badge(text: string, color?: string) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  if (color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(48, 48, 43, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#171126';
    ctx.lineWidth = 5;
    ctx.stroke();
  }
  ctx.fillStyle = color ? '#0d0c1b' : '#f7f4ff';
  ctx.font = 'bold 53px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 48, 51);
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  const sprite = new T.Sprite(new T.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false }));
  sprite.renderOrder = color ? 2 : 1;
  return sprite;
}

function createView(canvas: HTMLCanvasElement, instrument: InstrumentId, strings: number, capo: number) {
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(28, 1, 0.1, 600);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 9;
  controls.maxDistance = 260;
  controls.zoomSpeed = 0.8;
  const key = new T.DirectionalLight(0xffefd7, 2.15);
  key.position.set(-2, 4, 6);
  const edge = new T.DirectionalLight(0xaccaff, 2.5);
  edge.position.set(1, -3, -2);
  scene.add(key, edge, new T.HemisphereLight(0xffffff, 0xc3b3ff, 1.55));
  const model = buildInstrument(instrument, strings, capo);
  scene.add(model);
  const { scale, width, frets, wire, lane } = dimensions(instrument, strings);
  const lines = stringBank(model, instrument, strings, capo);
  let pose: Awaited<ReturnType<typeof loadHands>> | undefined;
  let loading = false;
  let disposed = false;
  let state: Props | undefined;
  const numbers = new Map<number, T.Sprite>();
  const dots = new Map<string, T.Sprite>();
  for (let fret = 1; fret <= frets; fret++) {
    const number = badge(String(fret));
    number.position.set((wire(fret - 1) + wire(fret)) / 2, width / 2 + 0.92, 0.6);
    numbers.set(fret, number);
    scene.add(number);
  }
  let frame = 0;
  let lastNotes = '';
  let shot: Shot = 'neck';
  let sign = 1;
  let wireframe = false;
  let reset = -1;
  let start = 0;
  let end = frets;
  const aim = new T.Vector3();
  let tween = false;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const draw = () => {
    frame = 0;
    if (state) {
      const now = performance.now();
      if (lines.draw(state.notes, state.getTick(), now, state.playing, reducedMotion)) requestDraw();
      for (const note of state.notes) {
        const dot = dots.get(note.string + '/' + note.fret);
        if (dot) dot.position.y = sign * (lane(note.string) + lines.bank[note.string].shift);
      }
      if (pose?.group.visible && pose.draw(state.notes, lines.bank, now, reducedMotion)) requestDraw();
    }
    if (tween) {
      const shift = aim.clone().sub(controls.target);
      tween = shift.length() > 0.08 && !reducedMotion;
      if (tween) shift.multiplyScalar(0.28);
      controls.target.add(shift);
      camera.position.add(shift);
      controls.update();
      if (tween) requestDraw();
    }
    const distance = camera.position.distanceTo(controls.target);
    const unit = distance * Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * 2 / Math.max(1, canvas.clientHeight);
    const face = camera.position.z > controls.target.z;
    for (const [fret, number] of numbers) {
      const landmark = [3, 5, 7, 9, 12, 15, 17, 19, 21].includes(fret);
      number.visible = face && shot !== 'full' && (landmark || (shot === 'follow' && wire(fret) - wire(fret - 1) > unit * 26));
      number.scale.setScalar(unit * 21);
    }
    for (const dot of dots.values()) if (dot.visible) dot.scale.setScalar(shot === 'full' ? unit * 13 : Math.max(0.42, Math.min(1.05, unit * 26)));
    renderer.render(scene, camera);
  };
  function requestDraw() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function frameShot(orient: boolean) {
    const full = shot === 'full';
    const left = full ? (instrument === 'ukulele' ? -13 : -18) : wire(start) - 2;
    const right = full ? scale + (instrument === 'ukulele' ? 10 : 15) : wire(end) + 2;
    const h = Math.max(full ? (instrument === 'ukulele' ? 22 : 36) : width + (shot === 'follow' ? 2.45 : 3.9), (right - left) / camera.aspect);
    const distance = h * 0.53 / Math.tan(T.MathUtils.degToRad(camera.fov / 2));
    const axis = orient ? new T.Vector3(-0.035, -0.21, 1) : camera.position.clone().sub(controls.target);
    aim.set(sign * (left + right) / 2, 0, 0);
    controls.target.copy(aim);
    camera.position.copy(axis.normalize().multiplyScalar(distance).add(aim));
    controls.update();
    requestDraw();
  }
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    frameShot(false);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  controls.addEventListener('change', requestDraw);
  controls.addEventListener('start', () => { tween = false; });
  resize();
  return {
    pick(clientX: number, clientY: number) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height || camera.position.z <= 0.35) return null;
      const pointer = new T.Vector2(
        2 * (clientX - rect.left) / rect.width - 1,
        1 - 2 * (clientY - rect.top) / rect.height,
      );
      const ray = new T.Raycaster();
      ray.setFromCamera(pointer, camera);
      const hit = ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 0, 1), -0.35), new T.Vector3());
      if (!hit) return null;
      const { x, y } = model.worldToLocal(hit);
      if (x < wire(capo) - 1.2 || x > wire(frets) || Math.abs(y) > width / 2) return null;
      let fret = capo;
      while (fret < frets && x > wire(fret)) fret++;
      let string = 0;
      for (let i = 1; i < strings; i++) if (Math.abs(lane(i) - y) < Math.abs(lane(string) - y)) string = i;
      lines.strike(string);
      lines.bank[string].dirty = true;
      requestDraw();
      return { string, fret };
    },
    update(options: Props) {
      const key = JSON.stringify([options.notes, options.playing, options.hands]);
      const flipped = sign !== (options.flipped ? -1 : 1);
      if (wireframe === options.wireframe && !flipped && shot === options.shot && reset === options.reset && key === lastNotes) return;
      lastNotes = key;
      state = options;
      lines.update(options.notes, options.playing, options.colors);
      if (pose) pose.group.visible = options.hands;
      if (options.hands && !pose && !loading) {
        loading = true;
        import('@/lib/instrument/hands').then(m => m.loadHands(dimensions(instrument, strings), capo)).then(result => {
          if (disposed) return result.dispose();
          pose = result;
          model.add(pose.group);
          pose.group.visible = !!state?.hands;
          canvas.dataset.hands = 'ready';
          requestDraw();
        }).catch(() => {
          loading = false;
          if (!disposed) options.onHandError();
        });
      }
      if (wireframe !== options.wireframe) {
        wireframe = options.wireframe;
        model.traverse((node) => {
          if (node instanceof T.Mesh && !(node instanceof T.SkinnedMesh)) node.material.wireframe = wireframe;
        });
      }
      if (flipped) {
        sign *= -1;
        model.rotation.z = sign === 1 ? 0 : Math.PI;
        for (const number of numbers.values()) number.position.x *= -1;
      }
      for (const dot of dots.values()) dot.visible = false;
      for (const n of options.notes) {
        const color = options.colors[n.string % options.colors.length];
        const id = n.string + '/' + n.fret;
        let dot = dots.get(id);
        if (!dot) {
          dot = badge(String(n.fret - capo), color);
          dots.set(id, dot);
          scene.add(dot);
        }
        const x = n.fret === capo ? wire(capo) - 0.5 : T.MathUtils.lerp(wire(n.fret - 1), wire(n.fret), 0.68);
        dot.position.set(sign * x, sign * lane(n.string), 0.86);
        dot.material.opacity = n.ringing ? 0.62 : 1;
        dot.visible = true;
      }
      const changed = flipped || shot !== options.shot || reset !== options.reset;
      shot = options.shot;
      reset = options.reset;
      const pressed = options.notes.filter((n) => n.fret > capo);
      if (shot === 'follow' && (changed || pressed.length)) {
        const area = fretWindow(frets, capo, pressed);
        if (changed || area.start !== start || area.end !== end) {
          start = area.start;
          end = area.end;
          aim.set(sign * (wire(start) + wire(end)) / 2, 0, 0);
          tween = !changed;
        }
      } else if (shot !== 'follow') {
        start = 0;
        end = frets;
      }
      if (changed) {
        tween = false;
        frameShot(true);
      }
      requestDraw();
    },
    dispose() {
      disposed = true;
      delete canvas.dataset.hands;
      pose?.group.removeFromParent();
      pose?.dispose();
      observer.disconnect();
      controls.dispose();
      cancelAnimationFrame(frame);
      model.traverse((node) => {
        if (node instanceof T.Mesh) {
          node.geometry.dispose();
          node.material.map?.dispose();
          node.material.dispose();
        }
      });
      for (const sprite of [...dots.values(), ...numbers.values()]) {
        sprite.material.map?.dispose();
        sprite.material.dispose();
      }
      renderer.dispose();
    },
  };
}

export default function Instrument3D(props: Props) {
  const press = useRef<{ id: number; x: number; y: number } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ReturnType<typeof createView> | null>(null);
  const { instrument, strings, capo, onUnavailable } = props;
  useEffect(() => {
    const node = canvas.current!;
    if (!node.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' })) {
      onUnavailable();
      return;
    }
    node.addEventListener('webglcontextlost', onUnavailable);
    try {
      view.current = createView(node, instrument, strings, capo);
    } catch (error) {
      console.warn('3D view unavailable', error);
      onUnavailable();
    }
    return () => {
      node.removeEventListener('webglcontextlost', onUnavailable);
      view.current?.dispose();
      view.current = null;
    };
  }, [instrument, strings, capo, onUnavailable]);
  useEffect(() => { view.current?.update(props); }, [props]);
  return (
    <canvas ref={canvas} data-testid="instrument-3d" aria-label={`Interactive 3D ${instrument}, ${strings} strings`}
      title="Click a fret to play · Drag to rotate · Scroll to zoom · Right-drag to pan"
      onPointerDownCapture={(e) => {
        press.current = e.button === 0 && e.isPrimary ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
      }}
      onPointerMoveCapture={(e) => {
        const p = press.current;
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 4) press.current = null;
      }}
      onPointerCancelCapture={() => { press.current = null; }}
      onPointerUpCapture={(e) => {
        const p = press.current;
        press.current = null;
        if (!p || e.pointerId !== p.id || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 4) return;
        const hit = view.current?.pick(e.clientX, e.clientY);
        if (hit) props.onFret(hit.string, hit.fret);
      }}
      className={`block w-full cursor-grab active:cursor-grabbing ${props.shot === 'neck' ? 'h-[clamp(170px,24vh,280px)]' : 'h-[clamp(210px,31vh,340px)]'}`}
      style={{ background: 'radial-gradient(ellipse at 55% 52%, #25223c, #0d0c1b 74%)' }} />
  );
}
