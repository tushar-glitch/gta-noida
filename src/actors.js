// Humans (instanced low-poly boxes) and vehicles (car, auto-rickshaw, bus, police) with arcade driving.
import { MeshBuilder, StandardMaterial, Color3, Color4, TransformNode, Mesh } from '@babylonjs/core';

export const lerpAngle = (a, b, t) => a + ((((b - a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI) * Math.min(1, t);
const down = (keys, ...codes) => codes.some(c => keys.has(c));
const C4 = hex => Color4.FromHexString(hex + 'ff');

let partSrc, wheelSrc, vcMat;
function shared(scene) {
  if (partSrc) return;
  vcMat = new StandardMaterial('vc', scene); vcMat.specularColor = new Color3(.25, .25, .25);
  // every human body part is an instance of this one box -> a single draw call for all people
  partSrc = MeshBuilder.CreateBox('part', { size: 1 }, scene);
  partSrc.registerInstancedBuffer('color', 4); partSrc.instancedBuffers.color = new Color4(1, 1, 1, 1);
  partSrc.material = vcMat; partSrc.position.y = -500; partSrc.isPickable = false;
  wheelSrc = MeshBuilder.CreateCylinder('wheel', { diameter: 1, height: .28, tessellation: 10 }, scene);
  wheelSrc.rotation.z = Math.PI / 2; wheelSrc.bakeCurrentTransformIntoVertices();
  const wm = new StandardMaterial('wheelm', scene); wm.diffuseColor = Color3.FromHexString('#141414'); wm.specularColor = Color3.Black();
  wheelSrc.material = wm; wheelSrc.position.y = -500; wheelSrc.isPickable = false;
}

// ---------------- humans ----------------
const SHIRTS = ['#2a9d8f', '#e9c46a', '#f4a261', '#e76f51', '#ffffff', '#8ecae6', '#6d597a', '#b5838d', '#457b9d', '#d62828', '#f1faee', '#a7c957'];
const PANTS = ['#2b3a55', '#1d1d1d', '#5c4d3c', '#3d405b', '#6c757d', '#e0d5c1'];
const SKINS = ['#a5694f', '#8d5524', '#c68642', '#e0ac69', '#7a4a2e'];
export const randomLook = r => ({ shirt: SHIRTS[Math.floor(r() * SHIRTS.length)], pants: PANTS[Math.floor(r() * PANTS.length)], skin: SKINS[Math.floor(r() * SKINS.length)] });

export function makeHuman(scene, { shirt = '#2a9d8f', pants = '#2b3a55', skin = '#a5694f', hair = '#1d1d1d' } = {}) {
  shared(scene);
  const root = new TransformNode('human', scene);
  const part = (parent, hex, w, h, d, x, y, z) => {
    const p = partSrc.createInstance('p');
    p.scaling.set(w, h, d); p.position.set(x, y, z); p.parent = parent; p.isPickable = false;
    p.instancedBuffers.color = C4(hex);
  };
  const limb = (x, y, parts) => {
    const j = new TransformNode('joint', scene); j.parent = root; j.position.set(x, y, 0);
    for (const [hex, w, h, d, py] of parts) part(j, hex, w, h, d, 0, py, 0);
    return j;
  };
  const leg = [[pants, .22, .9, .24, -.45], ['#222222', .24, .1, .32, -.92]], arm = [[shirt, .16, .36, .18, -.17], [skin, .14, .32, .16, -.5]];
  const legL = limb(-.13, .95, leg), legR = limb(.13, .95, leg), armL = limb(-.37, 1.55, arm), armR = limb(.37, 1.55, arm);
  part(root, shirt, .56, .66, .3, 0, 1.28, 0);
  part(root, skin, .3, .3, .3, 0, 1.78, 0);
  part(root, hair, .32, .1, .32, 0, 1.95, 0);
  let phase = 0;
  return {
    root,
    animate(speed, dt, airborne) {
      phase += dt * speed * 2.2;
      const s = airborne ? .5 : Math.sin(phase) * Math.min(speed / 6, 1) * .8;
      legL.rotation.x = s; legR.rotation.x = -s; armL.rotation.x = -s; armR.rotation.x = s;
    },
  };
}

export function updatePlayer(p, keys, yaw, dt, world, cars) {
  const mz = down(keys, 'KeyW', 'ArrowUp') - down(keys, 'KeyS', 'ArrowDown');
  const mx = down(keys, 'KeyD', 'ArrowRight') - down(keys, 'KeyA', 'ArrowLeft');
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  let vx = fx * mz + fz * mx, vz = fz * mz - fx * mx;
  const l = Math.hypot(vx, vz), speed = l ? (down(keys, 'ShiftLeft', 'ShiftRight') ? 7.5 : 3.6) : 0;
  if (l) { vx /= l; vz /= l; p.h = lerpAngle(p.h, Math.atan2(vx, vz), 14 * dt); }
  let { x, z } = world.collide(p.x + vx * speed * dt, p.z + vz * speed * dt, .35);
  ({ x, z } = pushFromCars(x, z, .35, cars));
  p.x = x; p.z = z;
  if (keys.has('Space') && p.y === 0) p.vy = 5.5;
  p.vy -= 18 * dt; p.y = Math.max(0, p.y + p.vy * dt);
  if (p.y === 0) p.vy = 0;
  p.human.root.position.set(p.x, p.y, p.z); p.human.root.rotation.y = p.h;
  p.human.animate(speed, dt, p.y > 0);
}

export function pushFromCars(x, z, r, cars) {
  for (const c of cars) {
    if (Math.abs(c.x - x) > 8 || Math.abs(c.z - z) > 8) continue;
    for (const [cx, cz] of carCircles(c)) {
      const dx = x - cx, dz = z - cz, d = Math.hypot(dx, dz), m = r + c.spec.r;
      if (d < m && d > 1e-6) { x = cx + dx / d * m; z = cz + dz / d * m; }
    }
  }
  return { x, z };
}

// ---------------- vehicles ----------------
// parts: [hex, w, h, d, x, y, z]; wheels: [x, z, diameter]
const car = color => [
  [color, 1.9, .62, 4.3, 0, .62, 0], ['#1e2a33', 1.68, .55, 2.1, 0, 1.2, -.3], [color, 1.74, .1, 1.9, 0, 1.52, -.35],
  ['#fff3b0', .42, .16, .06, .62, .72, 2.16], ['#fff3b0', .42, .16, .06, -.62, .72, 2.16],
  ['#b3001b', .42, .16, .06, .62, .76, -2.16], ['#b3001b', .42, .16, .06, -.62, .76, -2.16],
  ['#222222', 1.95, .18, .2, 0, .4, 2.16], ['#222222', 1.95, .18, .2, 0, .4, -2.16],
];
const CAR_WHEELS = [[.9, 1.35, .72], [-.9, 1.35, .72], [.9, -1.35, .72], [-.9, -1.35, .72]];
export const SPECS = {
  car: { circ: [1.3, -1.3], r: 1.0, maxF: 70, acc: 16, wb: 2.6, parts: car, wheels: CAR_WHEELS },
  police: {
    circ: [1.3, -1.3], r: 1.0, maxF: 62, acc: 16, wb: 2.6, wheels: CAR_WHEELS,
    parts: () => [...car('#f2f2f2'), ['#1b3f8f', 1.92, .2, 4.32, 0, .62, 0], ['#1b3f8f', 1.0, .14, .02, .96, .95, .4]],
  },
  auto: {
    circ: [.7, -.7], r: .78, maxF: 20, acc: 6, wb: 1.8, wheels: [[0, 1.05, .5], [.6, -.8, .5], [-.6, -.8, .5]],
    parts: () => [
      ['#2e8b3e', 1.3, .55, 2.5, 0, .55, 0], ['#f2c200', 1.36, .1, 2.0, 0, 1.75, -.2], ['#1a1a1a', 1.3, 1.0, .1, 0, 1.25, -1.2],
      ['#2e8b3e', .1, 1.0, .1, .6, 1.25, .75], ['#2e8b3e', .1, 1.0, .1, -.6, 1.25, .75], ['#9fc2cf', 1.1, .55, .04, 0, 1.35, .78],
      ['#fff3b0', .3, .2, .06, 0, .7, 1.27],
    ],
  },
  bus: {
    circ: [3.9, 1.3, -1.3, -3.9], r: 1.3, maxF: 24, acc: 4.5, wb: 6,
    wheels: [[1.15, 3.6, 1.0], [-1.15, 3.6, 1.0], [1.15, -3.4, 1.0], [-1.15, -3.4, 1.0]],
    parts: () => [
      ['#2f6db5', 2.5, 1.3, 11, 0, 1.05, 0], ['#f0f0f0', 2.5, 1.25, 11, 0, 2.3, 0], ['#1e2a33', 2.54, .85, 10.2, 0, 2.3, 0],
      ['#1e2a33', 2.3, .9, .05, 0, 2.2, 5.5], ['#ff8c00', 1.6, .3, .06, 0, 2.85, 5.5], ['#f0f0f0', 2.4, .2, 10.6, 0, 3.0, 0],
    ],
  },
};

let vid = 0;
export function createVehicle(scene, x, z, h, kind = 'car', color = '#c0392b') {
  shared(scene);
  const spec = SPECS[kind], root = new TransformNode('veh', scene);
  const boxes = spec.parts(color).map(([hex, w, ht, d, px, py, pz]) => {
    const b = MeshBuilder.CreateBox('b', { width: w, height: ht, depth: d, faceColors: Array(6).fill(C4(hex)) }, scene);
    b.position.set(px, py, pz);
    return b;
  });
  const body = Mesh.MergeMeshes(boxes, true);
  body.parent = root; body.material = vcMat; body.isPickable = false;
  const wheels = spec.wheels.map(([wx, wz, dia], i) => {
    const pivot = new TransformNode('wp', scene); pivot.parent = root; pivot.position.set(wx, dia / 2, wz);
    const w = wheelSrc.createInstance('w'); w.parent = pivot; w.scaling.set(1, dia, dia); w.isPickable = false;
    return { pivot, w, dia, front: wz > 0 && i < 2 };
  });
  const v = { id: vid++, kind, spec, root, body, wheels, x, z, h, speed: 0, steer: 0, ai: 'parked' };
  if (kind === 'police') { // flashing light bar (separate meshes so they can blink)
    v.lights = ['#ff2020', '#2050ff'].map((hex, i) => {
      const m = new StandardMaterial('pl' + i, scene); m.emissiveColor = Color3.FromHexString(hex); m.base = m.emissiveColor.clone(); m.disableLighting = true;
      const b = MeshBuilder.CreateBox('lb', { width: .45, height: .14, depth: .3 }, scene);
      b.parent = root; b.position.set(i ? -.25 : .25, 1.64, -.35); b.material = m; b.isPickable = false;
      return m;
    });
  }
  syncVehicle(v);
  return v;
}

export const carCircles = c => c.spec.circ.map(o => [c.x + Math.sin(c.h) * o, c.z + Math.cos(c.h) * o]);

export function syncVehicle(c, dt = 0) {
  c.root.position.set(c.x, 0, c.z); c.root.rotation.y = c.h;
  for (const w of c.wheels) {
    w.w.rotation.x += c.speed * dt / (w.dia / 2);
    if (w.front) w.pivot.rotation.y = c.steer;
  }
}

export function removeVehicle(c) { c.root.dispose(); }

// arcade driving with substepped wall collisions; keys is a Set of KeyboardEvent.code (real or AI-faked)
export function driveCar(c, keys, dt, world) {
  const { maxF, acc, wb } = c.spec;
  const fwd = down(keys, 'KeyW', 'ArrowUp'), back = down(keys, 'KeyS', 'ArrowDown'), hand = keys.has('Space');
  if (fwd) c.speed += (c.speed < 0 ? 22 : acc * (1 - c.speed / maxF)) * dt;
  else if (back) c.speed -= (c.speed > 0 ? 22 : 6 * (1 + c.speed / 9)) * dt;
  else c.speed -= Math.sign(c.speed) * Math.min(Math.abs(c.speed), 2.5 * dt);
  if (hand) c.speed -= Math.sign(c.speed) * Math.min(Math.abs(c.speed), 9 * dt);
  c.speed -= c.speed * .1 * dt;

  const steerIn = down(keys, 'KeyD', 'ArrowRight') - down(keys, 'KeyA', 'ArrowLeft');
  const maxSteer = .6 / (1 + (c.speed / 14) ** 2); // less lock at speed so 150+ km/h stays drivable
  c.steer += (steerIn * maxSteer - c.steer) * Math.min(1, 10 * dt);
  c.h += c.speed / wb * Math.tan(c.steer) * dt * (hand ? 1.6 : 1);

  const dist = c.speed * dt, n = Math.max(1, Math.ceil(Math.abs(dist) / .4));
  c.crash = 0;
  for (let i = 0; i < n; i++) {
    const fx = Math.sin(c.h), fz = Math.cos(c.h);
    c.x += fx * dist / n; c.z += fz * dist / n;
    let bounced = false;
    for (const o of c.spec.circ) {
      const cx = c.x + fx * o, cz = c.z + fz * o, r = world.collide(cx, cz, c.spec.r);
      if (!r.hit) continue;
      const dx = r.x - cx, dz = r.z - cz, l = Math.hypot(dx, dz) || 1;
      c.x += dx; c.z += dz;
      if ((dx * fx + dz * fz) / l * Math.sign(c.speed) < -.6) { c.crash = Math.abs(c.speed); c.speed *= -.25; bounced = true; }
      else c.speed *= .985;
    }
    if (bounced) break;
  }
  syncVehicle(c, dt);
}

// vehicle-vs-vehicle shoves; returns list of [a, b, impactSpeed] for crime/AI reactions
export function separateCars(cars) {
  const hits = [];
  for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
    const a = cars[i], b = cars[j];
    if (Math.abs(a.x - b.x) > 14 || Math.abs(a.z - b.z) > 14) continue;
    // traffic manages its own spacing and never touches parked cars
    if (a.ai === 'rail' && (b.ai === 'rail' || b.ai === 'parked') || b.ai === 'rail' && a.ai === 'parked') continue;
    for (const [ax, az] of carCircles(a)) for (const [bx, bz] of carCircles(b)) {
      const m = a.spec.r + b.spec.r, dx = bx - ax, dz = bz - az, d = Math.hypot(dx, dz);
      if (d >= m || d < 1e-6) continue;
      const nx = dx / d, nz = dz / d, push = (m - d) / 2;
      // police plough through traffic: the civilian gets shoved aside but stays in its lane logic
      const shoved = a.ai === 'police' && b.ai === 'rail' ? b : b.ai === 'police' && a.ai === 'rail' ? a : null;
      if (shoved) {
        const s = shoved === b ? 2 : -2;
        shoved.x += nx * push * s; shoved.z += nz * push * s; shoved.speed *= .5; syncVehicle(shoved);
        continue;
      }
      hits.push([a, b, Math.abs(a.speed - b.speed)]);
      for (const c of [a, b]) if (c.ai === 'rail') c.ai = 'free'; // knocked out of traffic
      a.x -= nx * push; a.z -= nz * push; b.x += nx * push; b.z += nz * push;
      const va = a.speed, vb = b.speed;
      b.speed = (vb + va * .3 * (Math.sin(b.h) * nx + Math.cos(b.h) * nz)) * .8;
      a.speed = (va - vb * .3 * (Math.sin(a.h) * nx + Math.cos(a.h) * nz)) * .8;
      syncVehicle(a); syncVehicle(b);
    }
  }
  return hits;
}
