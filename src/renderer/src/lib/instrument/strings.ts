import * as T from 'three';
import type { InstrumentId } from '../../../../shared/instruments';
import type { FretboardNote } from '../../components/Fretboard';
import { dimensions } from './model';

/** alphaTab bend points are quarter tones at offsets 0…60, including pre-bends and releases. */
export function bendAt(note: FretboardNote, tick: number) {
  const points = note.bend;
  if (!points?.length) return 0;
  const time = T.MathUtils.clamp((tick - (note.tick ?? 0)) / Math.max(1, note.duration ?? 1), 0, 1) * 60;
  let a = points[0];
  for (const b of points.slice(1)) {
    if (time <= b.offset) return T.MathUtils.lerp(a.value, b.value, Math.max(0, time - a.offset) / Math.max(1, b.offset - a.offset)) / 2;
    a = b;
  }
  return a.value / 2;
}

// The visual oscillation is deliberately slowed below the display's Nyquist frequency.
// Only the speaking length vibrates. The part behind the fret follows the finger.
export function lateral(x: number, nut: number, contact: number, bridge: number, bend: number, amplitude: number, phase: number) {
  if (x <= nut || x >= bridge) return 0;
  if (x <= contact) return bend * (x - nut) / (contact - nut);
  const u = (x - contact) / (bridge - contact);
  return bend * (1 - u) + amplitude * (Math.sin(Math.PI * u) * Math.cos(phase) + 0.32 * Math.sin(2 * Math.PI * u) * Math.cos(phase * 2.01));
}

export function stringBank(model: T.Group, instrument: InstrumentId, count: number, capo: number) {
  const { scale, lane, wire } = dimensions(instrument, count);
  const bank = Array.from({ length: count }, (_, s) => {
    const bass = instrument === 'bass';
    const radius = (bass ? 0.09 : 0.065) - s * (bass ? 0.011 : 0.007);
    const geometry = new T.CylinderGeometry(radius, radius, scale, 8, 128, true).rotateZ(-Math.PI / 2).translate(scale / 2, lane(s), 0);
    const vertices = geometry.getAttribute('position') as T.BufferAttribute;
    vertices.setUsage(T.DynamicDrawUsage);
    const base = vertices.clone();
    const wound = bass || (instrument === 'guitar' && s < 3);
    const material = new T.MeshStandardMaterial({ color: wound ? '#e2bc89' : '#eceeff', roughness: wound ? 0.42 : 0.23, metalness: 0.48 });
    model.add(new T.Mesh(geometry, material));
    return { base, vertices, material, last: '', started: -Infinity, shift: 0, dirty: true };
  });
  return {
    bank,
    strike(s: number) {
      bank[s].started = performance.now();
    },
    update(notes: FretboardNote[], playing: boolean, colors: string[]) {
      for (const [s, line] of bank.entries()) {
        const note = notes.find(n => n.string === s);
        const key = note ? [note.fret, note.tick].join('/') : '';
        if (playing && key !== line.last && note && !note.ringing) line.started = performance.now();
        if (!note || (!playing && note.tick !== undefined)) line.started = -Infinity;
        line.last = key;
        line.material.emissive.set(colors[s % colors.length]);
        line.dirty = true;
      }
    },
    draw(notes: FretboardNote[], tick: number, now: number, playing: boolean, reduced: boolean) {
      let active = false;
      for (const [s, line] of bank.entries()) {
        if (!line.dirty) continue;
        const note = notes.find(n => n.string === s);
        const age = (now - line.started) / 1000;
        const moving = !reduced && age < 1.15;
        const phase = moving ? age * (31 + s * 4) : 0;
        const strength = moving ? Math.exp(-3.3 * age) : 0;
        const vibrato = note?.vibrato && playing && !reduced;
        const amount = (note ? bendAt(note, tick) : 0) + (vibrato ? 0.22 * Math.sin(now * 0.026) : 0);
        const contact = wire(note?.fret ?? capo);
        line.shift = contact > wire(capo) ? Math.min(0.7, amount * 0.32) * (s < count / 2 ? 1 : -1) : 0;
        const { base, vertices, material } = line;
        material.emissiveIntensity = note ? 0.4 + strength * 0.95 : 0;
        for (let i = 0; i < base.count; i += 9) {
          const x = base.getX(i);
          const dy = lateral(x, wire(capo), contact, scale, line.shift, strength * 0.21, phase);
          const dz = 0.32 + 0.07 * x / scale;
          for (let j = i; j < i + 9; j++) vertices.setXYZ(j, x, base.getY(j) + dy, base.getZ(j) + dz);
        }
        vertices.needsUpdate = true;
        line.dirty = moving || !!vibrato || !!(playing && note?.bend?.length && !reduced);
        active ||= line.dirty;
      }
      return active;
    },
  };
}
