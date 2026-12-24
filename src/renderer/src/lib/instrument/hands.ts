import * as T from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { FretboardNote } from '../../components/Fretboard';
import type { dimensions } from './model';

const V = T.Vector3;
const fingers = ['index', 'middle', 'ring', 'pinky'];
type Layout = ReturnType<typeof dimensions>;

/** A suggested grip, not a reconstruction of the player's fingers. Keep the lowest fret
 * for the index, including partial barres. Don't stretch through impossible chord shapes. */
export function grip(notes: FretboardNote[], capo: number) {
  const stopped = notes.filter(n => n.fret > capo).sort((a,b) => a.fret - b.fret || a.string - b.string);
  const first = stopped[0]?.fret;
  const slots: (FretboardNote | undefined)[] = new Array(4);
  if (!first) return slots;
  for (const note of stopped) {
    if (note.fret - first > 4) continue;
    if (slots[0] && note.fret === first && stopped.length > 4) continue;
    let i = Math.min(3, note.fret - first);
    while (slots[i] && i < 4) i++;
    if (i < 4) slots[i] = note;
  }
  return slots;
}

// WebXR generic-hand stores all joints as siblings in metres. Work in the instrument's
// local centimetres so that orbiting/flipping never changes a finger's target.
async function rig(left: boolean) {
  const { scene } = await new GLTFLoader().loadAsync('./hands/' + (left ? 'left' : 'right') + '.glb');
  const mesh = scene.getObjectByProperty('isSkinnedMesh', true) as T.SkinnedMesh;
  mesh.frustumCulled = false;
  const skin = mesh.material as T.MeshStandardMaterial;
  skin.color.set('#ba8064');
  skin.roughness = 0.72;
  mesh.skeleton.pose();
  const size = 91;
  scene.scale.setScalar(size);
  const rotation = new T.Quaternion().setFromEuler(new T.Euler(left ? -0.5 : Math.PI - 0.38, Math.PI / 2, 0));
  const joint = (name: string) => mesh.skeleton.getBoneByName(name)!;
  const pivot = joint('middle-finger-phalanx-proximal').position.clone();
  const rest = new Map(mesh.skeleton.bones.map(b => [b, {
    p: b.position.clone().sub(pivot).multiplyScalar(size).applyQuaternion(rotation),
    q: rotation.clone().multiply(b.quaternion),
  }]));
  const root = new V();
  // Keep the cuff and nails in centimetres alongside the skinned mesh.
  const detail = new T.Group();
  scene.add(detail);
  detail.scale.setScalar(1 / size);
  const cuff = new T.Mesh(new T.CylinderGeometry(3.55, 3.2, 8, 32).scale(1, 1, 0.8),
    new T.MeshStandardMaterial({ color: '#222134', roughness: 0.95 }));
  detail.add(cuff);
  const nailGeometry = new T.SphereGeometry(1, 16, 10).scale(0.44, 0.57, 0.18);
  const nailMaterial = new T.MeshStandardMaterial({ color: '#d99f89', roughness: 0.46 });
  const nails = fingers.map((_, i) => {
    const nail = new T.Mesh(nailGeometry, nailMaterial);
    nail.scale.setScalar(i === 3 ? 0.8 : 1);
    detail.add(nail);
    return nail;
  });
  const home = (b: T.Bone) => rest.get(b)!.p.clone().add(root);
  function pose(chain: T.Bone[], points: T.Vector3[]) {
    for (const [i, bone] of chain.entries()) {
      const k = Math.min(i, chain.length - 2);
      const axis = home(chain[k + 1]).sub(home(chain[k])).normalize();
      const direction = points[k + 1].clone().sub(points[k]).normalize();
      bone.quaternion.setFromUnitVectors(axis, direction).multiply(rest.get(bone)!.q);
      bone.position.copy(points[i]).divideScalar(size);
    }
  }
  function finger(index: number, tip: T.Vector3, flat = false) {
    const name = fingers[index] + '-finger-';
    const chain = ['phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'].map(s => joint(name + s));
    const [base, mid, distal, end] = chain.map(home);
    const l1 = base.distanceTo(mid), l2 = mid.distanceTo(distal), l3 = distal.distanceTo(end);
    // Point the distal phalanx into the string. Solve the elbow of the two remaining
    // phalanges on a circle about the line from knuckle to distal joint.
    const last = new V(0, left ? 0.26 : -0.35, 1).normalize();
    if (flat) last.copy(base).sub(tip).normalize();
    const dip = tip.clone().addScaledVector(last, l3);
    const axis = dip.clone().sub(base);
    const length = T.MathUtils.clamp(axis.length(), Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.01);
    axis.normalize();
    dip.copy(base).addScaledVector(axis, length);
    const along = (length * length + l1 * l1 - l2 * l2) / (2 * length);
    const up = new V(0, left ? -0.5 : 0.5, 1);
    up.addScaledVector(axis, -up.dot(axis)).normalize();
    const pip = base.clone().addScaledVector(axis, along).addScaledVector(up, Math.sqrt(Math.max(0, l1 * l1 - along * along)));
    const pad = dip.clone().addScaledVector(last, -l3);
    pose(chain, [base, pip, dip, pad]);
    // The nail faces away from the curled palm.
    const normal = new V(0, left ? -1 : 1, 0);
    normal.addScaledVector(last, -normal.dot(last)).normalize();
    if (flat) normal.set(0, 0, 1);
    nails[index].position.lerpVectors(dip, pad, 0.51).addScaledVector(normal, index === 3 ? 0.33 : 0.43);
    nails[index].quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(last.clone().cross(normal).normalize(), last, normal));
  }
  function palm(x: number, y: number, z: number, bass = -1.7, pulse = 0) {
    root.set(x, y, z);
    for (const [b, { q }] of rest) {
      b.position.copy(home(b)).divideScalar(size);
      b.quaternion.copy(q);
    }
    const wrist = home(joint('wrist'));
    const direction = wrist.clone().sub(root).normalize();
    cuff.position.copy(wrist).addScaledVector(direction, 2.8);
    cuff.quaternion.setFromUnitVectors(new V(0, 1, 0), direction);
    const thumb = ['metacarpal', 'phalanx-proximal', 'phalanx-distal', 'tip'].map(s => joint('thumb-' + s));
    const base = home(thumb[0]);
    const tip = left ? new V(x - 1, -0.2, -3.2) : new V(x - 4.7, bass + pulse, 0.62 + pulse * 0.85);
    const middle = base.clone().lerp(tip, 0.49).add(new V(-1.6, 0, left ? -0.7 : 0.7));
    pose(thumb, [base, middle, middle.clone().lerp(tip, 0.68), tip]);
  }
  return { scene, palm, finger, dispose() {
    mesh.geometry.dispose();
    mesh.skeleton.dispose();
    skin.dispose();
    nailGeometry.dispose();
    nailMaterial.dispose();
    cuff.geometry.dispose();
    cuff.material.dispose();
  } };
}

export async function loadHands(layout: Layout, capo: number) {
  const [left, right] = await Promise.all([rig(true), rig(false)]);
  const group = new T.Group();
  group.add(left.scene, right.scene);
  const { scale, wire, lane, width } = layout;
  const tips = Array.from({ length: 4 }, () => new V());
  let x = NaN;
  let previous = 0;
  let bass = -1.7;
  return {
    group,
    dispose() { left.dispose(); right.dispose(); },
    draw(notes: FretboardNote[], lines: { shift: number; started: number }[], now: number, reduced: boolean) {
      const slots = grip(notes, capo);
      const first = slots[0];
      const blend = reduced || now - previous > 250 ? 1 : 1 - Math.exp(-(now - previous) / 35);
      previous = now;
      let moving = false;
      left.scene.visible = !!first;
      if (first) {
        const at = (fret: number) => T.MathUtils.lerp(wire(fret - 1), wire(fret), 0.77);
        const target = at(first.fret) + 1.95;
        x = Number.isFinite(x) ? T.MathUtils.lerp(x, target, blend) : target;
        const y = width / 2 + 0.85;
        left.palm(x, y, 0.85);
        for (let i = 0; i < slots.length; i++) {
          const note = slots[i];
          const point = note ? new V(at(note.fret), lane(note.string) + lines[note.string].shift, 0.48)
            : new V(x + (i - 1) * 1.85, y - 2.9 + i * 0.29, 1.85);
          const tip = tips[i];
          if (!tip.lengthSq() || tip.distanceTo(point) > 8) tip.copy(point);
          tip.lerp(point, blend);
          moving ||= tip.distanceTo(point) > 0.035 || Math.abs(target - x) > 0.035;
          left.finger(i, tip, i === 0 && notes.length > 4 && notes.filter(n => n.fret === first.fret).length > 1);
        }
      }
      const pick = scale - 9;
      const bassNote = notes.find(n => n.string < lines.length - 3);
      const pulseAt = (s: number) => reduced ? 0 : Math.sin(Math.PI * T.MathUtils.clamp((now - lines[s].started) / 210, 0, 1));
      const target = bassNote ? lane(bassNote.string) : -1.7;
      bass = T.MathUtils.lerp(bass, target, blend);
      moving ||= Math.abs(bass - target) > 0.035;
      right.palm(pick, -3.1, 4.15, bass, bassNote ? pulseAt(bassNote.string) : 0);
      for (let i = 0; i < 4; i++) {
        const s = lines.length - 3 + i;
        const pluck = notes.some(n => n.string === s);
        const pulse = pluck ? pulseAt(s) : 0;
        right.finger(i, new V(pick + 1.76 * (i - 1), lane(Math.min(lines.length - 1, s)) - pulse, pluck ? 0.55 + pulse : 1.45));
      }
      return moving;
    },
  };
}
