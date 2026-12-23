import * as T from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { INSTRUMENTS, type InstrumentId } from '../../../../shared/instruments';

// Local geometry in centimetres, positive X from nut to bridge, positive Z out of the soundboard.
export function dimensions(instrument: InstrumentId, count: number) {
  const scale = { guitar: 64.8, bass: 86.4, ukulele: 38 }[instrument];
  const width = { guitar: 5.5, bass: count === 5 ? 6.4 : 5.5, ukulele: 4.2 }[instrument];
  const wire = (fret: number) => scale * (1 - 2 ** (-fret / 12));
  const lane = (s: number) => (s / (count - 1) - 0.5) * (width - 0.85);
  return { scale, width, wire, lane, frets: INSTRUMENTS[instrument].frets };
}

/** A deterministic, fine maple grain, with no external texture dependencies. */
function grain() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#ffefce';
  g.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < 540; i++) {
    const x = (i * 131) % 1200 - 200;
    const y = (i * 47) % 256;
    g.strokeStyle = `rgba(106,45,12,${0.04 + (i % 7) * 0.017})`;
    g.beginPath();
    g.moveTo(x, y);
    g.bezierCurveTo(x + 95, y + 5, x + 173, y - 5, x + 240 + 85 * Math.sin(i), y);
    g.stroke();
  }
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function buildInstrument(instrument: InstrumentId, count: number, capo: number) {
  const { scale, width, wire, lane, frets } = dimensions(instrument, count);
  const uke = instrument === 'ukulele';
  const bass = instrument === 'bass';
  // The long-scale bass needs a heel past its last wire to meet the body.
  const end = Math.max(wire(frets) + 0.6, scale - (uke ? 16 : 23));
  const maple = new T.MeshStandardMaterial({ color: uke ? '#84503a' : '#f5c27e', map: grain(), roughness: 0.48 });
  const finish = new T.MeshStandardMaterial({ color: uke ? '#b76229' : bass ? '#127891' : '#be301e', roughness: 0.24, metalness: 0.2 });
  const chrome = new T.MeshStandardMaterial({ color: '#ced3dd', metalness: 0.42, roughness: 0.28 });
  const dark = new T.MeshStandardMaterial({ color: '#1e1820', roughness: 0.36 });
  const ivory = new T.MeshStandardMaterial({ color: '#fff0d6', roughness: 0.4 });
  const steel = new T.MeshStandardMaterial({ color: '#767580', metalness: 0.65, roughness: 0.3 });
  const brass = new T.MeshStandardMaterial({ color: '#db9141', metalness: 0.3 });
  const group = new T.Group();
  // Batch static hardware by material. Strings and pole pieces do not need individual draw calls.
  const batches = new Map<T.Material, T.BufferGeometry[]>();
  function add(material: T.Material, geo: T.BufferGeometry, x: number, y: number, z: number) {
    const parts = batches.get(material) ?? [];
    parts.push((geo.index ? geo.toNonIndexed() : geo).translate(x, y, z));
    batches.set(material, parts);
  }
  const box = (m: T.Material, x: number, y: number, z: number, w: number, h: number, d: number) =>
    add(m, new T.BoxGeometry(w, h, d), x, y, z);
  const disc = (m: T.Material, x: number, y: number, z: number, r: number, h: number) =>
    add(m, new T.CylinderGeometry(r, r, h, 24).rotateX(Math.PI / 2), x, y, z);
  function rod(m: T.Material, a: T.Vector3, b: T.Vector3, radius: number) {
    const d = b.clone().sub(a);
    const mid = a.clone().lerp(b, 0.5);
    const g = new T.CylinderGeometry(radius, radius, d.length(), 12);
    g.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), d.normalize()));
    add(m, g, mid.x, mid.y, mid.z);
  }
  const outline = (m: T.Material, shape: T.Shape, x: number, z: number, depth: number, bevel: number) =>
    add(m, new T.ExtrudeGeometry(shape, { depth, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4, curveSegments: 16 }), x, 0, z);
  const body = new T.Shape();
  if (uke) {
    body.moveTo(-17, 0);
    body.bezierCurveTo(-17, 11, -11, 6, -7, 6);
    body.bezierCurveTo(-3, 6, 8, 15, 8, 0);
    body.bezierCurveTo(8, -15, -3, -6, -7, -6);
    body.bezierCurveTo(-11, -6, -17, -11, -17, 0);
  } else {
    body.moveTo(-25, 0);
    body.bezierCurveTo(-25, 7, -15, 4, -22, 10);
    body.bezierCurveTo(-27, 16, -14, 11, -10, 12);
    body.bezierCurveTo(-2, 14, 13, 23, 13, 0);
    body.bezierCurveTo(13, -23, -2, -15, -11, -12);
    body.bezierCurveTo(-17, -10, -29, -17, -31, -12);
    body.bezierCurveTo(-32, -8, -20, -9, -25, -3);
  }
  body.closePath();
  const depth = uke ? 6 : 3.8;
  outline(finish, body, scale, -depth - 1.5, depth, 0.48);

  // Neck with a rounded back, fingerboard, wire crowns, inlays and a real nut.
  add(maple, new T.CylinderGeometry(width / 2, width / 2, end, 28).rotateZ(Math.PI / 2).scale(1, 1, 0.45), end / 2, 0, -1.5);
  box(maple, end / 2, 0, -0.7, end, width, 1.4);
  box(ivory, 0, 0, 0.1, 0.3, width, 0.36);
  for (let n = 1; n <= frets; n++) {
    const x = wire(n);
    const middle = (wire(n - 1) + x) / 2;
    add(chrome, new T.CylinderGeometry(0.09, 0.09, width, 12), x, 0, 0.03);
    const pearl = uke ? ivory : dark;
    if (n === 12) for (const sign of [-1, 1]) disc(pearl, middle, sign * width * 0.23, 0, 0.245, 0.018);
    if ([3, 5, 7, 9, 15, 17, 19, 21].includes(n)) disc(pearl, middle, 0, 0, 0.25, 0.018);
  }
  if (capo > 0) {
    box(dark, wire(capo) - 0.42, 0, 0.46, 0.58, width + 0.55, 0.39);
    box(brass, wire(capo) - 0.42, 0, 0.68, 0.48, width + 0.5, 0.09);
  }
  const head = new T.Shape();
  const headLength = uke ? 11 : 15;
  const headWidth = width / 2 + 0.75;
  head.moveTo(0, -width / 2);
  head.bezierCurveTo(-4, -width / 2, -3, -headWidth, -headLength, -headWidth);
  head.quadraticCurveTo(-headLength - 1.5, 0, -headLength, headWidth);
  head.bezierCurveTo(-3, headWidth, -4, width / 2, 0, width / 2);
  head.closePath();
  outline(finish, head, 0, -2.35, 1.45, 0.18);
  if (uke) {
    disc(brass, scale - 9, 0, -1, 3.52, 0.12);
    disc(ivory, scale - 9, 0, -0.92, 3.25, 0.08);
    disc(dark, scale - 9, 0, -0.84, 3, 0.12);
  } else {
    // Recessed pickguard, pickups, pole pieces, volume and tone knobs.
    const guard = new T.Shape();
    guard.moveTo(-18, -6);
    guard.bezierCurveTo(-10, -8, 7, -12, 6, -5);
    guard.bezierCurveTo(5, 2, -8, 2, -9, 8);
    guard.bezierCurveTo(-12, 11, -17, 6, -18, 3);
    guard.closePath();
    outline(bass ? dark : ivory, guard, scale, -1, 0.16, 0.08);
    for (const x of [scale - 14, scale - 5]) {
      box(chrome, x, 0, -0.69, 3.9, width + 2.4, 0.26);
      box(dark, x, 0, -0.32, 3.5, width + 1.9, 0.54);
      for (let i = 0; i < count; i++) for (const dx of [-0.8, 0.8]) disc(chrome, x + dx, lane(i), -0.04, 0.24, 0.09);
    }
    for (let i = 0; i < 3; i++) {
      const x = scale - 4 + 3.5 * i;
      const y = 6 + i * 1.4;
      disc(dark, x, y, -0.42, 1.31, 1.2);
      disc(brass, x, y, 0.23, 1.06, 0.18);
      box(ivory, x - 0.69, y, 0.33, 0.53, 0.13, 0.05);
    }
  }
  box(uke ? dark : chrome, scale + 0.6, 0, -0.53, 2.85, width + 2, 0.93);
  for (let s = 0; s < count; s++) {
    const sign = s < count / 2 ? -1 : 1;
    const x = -3.1 - Math.min(s, count - 1 - s) * (uke ? 3.5 : 4.1);
    const y = sign * (headWidth - 1.21);
    disc(chrome, x, y, -0.82, 0.67, 0.36);
    disc(brass, x, y, -0.35, 0.35, 0.8);
    add(chrome, new T.CylinderGeometry(0.2, 0.2, 2.6, 12), x, y + sign * 1.25, -1.55);
    add(chrome, new T.SphereGeometry(1, 12, 8).scale(0.85, 0.42, 0.63), x, sign * (headWidth + 1.2), -1.55);
    box(uke ? ivory : brass, scale, lane(s), 0.1, 1.12, 0.72, 0.49);
    const nut = new T.Vector3(0, lane(s), 0.32);
    const gauge = (bass ? 0.09 : 0.065) - s * (bass ? 0.011 : 0.007);
    rod(steel, new T.Vector3(x, y, -0.12), nut, gauge);
    rod(steel, nut, new T.Vector3(scale, lane(s), 0.39), gauge);
  }
  for (const [material, geometries] of batches) {
    const geo = mergeGeometries(geometries);
    group.add(new T.Mesh(geo, material));
    geometries.forEach((g) => g.dispose());
  }
  return group;
}
