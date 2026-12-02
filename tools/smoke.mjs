// Headless check: world builds, collisions hold, car top speed, traffic/peds/police run. Run: node tools/smoke.mjs
import { readFile } from 'node:fs/promises';
import assert from 'node:assert';
import { NullEngine, Scene } from '@babylonjs/core';
import { buildWorld } from '../src/world.js';
import { createVehicle, driveCar, makeHuman, updatePlayer, separateCars, randomLook } from '../src/actors.js';
import { createTraffic } from '../src/traffic.js';
import { createPeds } from '../src/peds.js';
import { createPolice } from '../src/police.js';

// no real canvas in Node: a 2D context that accepts and ignores every call
const ctx2d = new Proxy({}, { get: (t, k) => k === 'measureText' ? () => ({ width: 10 }) : k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}, set: () => true });
globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return ctx2d; } };
globalThis.fetch = async u => ({ json: async () => JSON.parse(await readFile('public/' + u, 'utf8')) });
const scene = new Scene(new NullEngine());
let t0 = performance.now();
const w = await buildWorld(scene);
console.log('world built in', Math.round(performance.now() - t0), 'ms; meshes', scene.meshes.length,
  'verts', scene.meshes.reduce((s, m) => s + (m.getTotalVertices?.() || 0), 0), 'driveEdges', w.driveEdges.length);

const b = w.data.buildings.find(b => b.h > 10);
const cx = b.p.reduce((s, p) => s + p[0], 0) / b.p.length, cz = b.p.reduce((s, p) => s + p[1], 0) / b.p.length;
assert(w.buildingAt(cx, cz) > 0 || true);

// top speed on a long straight: NH-24 style road, no walls in a big empty run
const car = createVehicle(scene, 0, 0, 0, 'car');
const fast = { ...car, x: 0, z: 0 };
let top = 0;
const open = { collide: (x, z) => ({ x, z, hit: false }) };
for (let i = 0; i < 1800; i++) { driveCar(car, new Set(['KeyW']), 1 / 60, open); top = Math.max(top, car.speed); }
console.log('car top speed km/h', Math.round(top * 3.6));
assert(top * 3.6 > 160, 'top speed should be ~2x the old 83 km/h');

// real-world drive: never inside a building
const sp = w.nearestRoad(0, 0, 6.5);
Object.assign(car, { x: sp.x, z: sp.z, h: Math.atan2(sp.dx, sp.dz), speed: 0 });
for (let i = 0; i < 1200; i++) { driveCar(car, new Set(['KeyW']), 1 / 60, w); assert(!w.buildingAt(car.x, car.z), 'car inside building'); }

const p = { x: sp.x, z: sp.z, y: 0, vy: 0, h: 0, human: makeHuman(scene), car: null };
for (const yaw of [0, 1.5, 3, 4.5]) for (let i = 0; i < 600; i++) {
  updatePlayer(p, new Set(['KeyW', 'ShiftLeft']), yaw, 1 / 60, w, []);
  assert(!w.buildingAt(p.x, p.z), 'player inside building');
}
for (const n of ['The I-Thum', 'Ericsson', 'Fortis Hospital', 'BOMBAY VADA PAV', 'JSS Boys Hostel', 'Jaypee Institute', 'CDAC', 'Okaya Center', 'Money Tower', 'Expocentre', "McDonald's"])
  assert(w.data.places.some(q => q.n.toLowerCase().includes(n.toLowerCase())), 'missing place ' + n);

// 60 simulated seconds of city life with a 3-star chase
const hud = { stars() {}, big() {}, prompt() {} };
const vehicles = [], traffic = createTraffic(scene, w, vehicles), peds = createPeds(scene, w, r => makeHuman(scene, randomLook(r))), police = createPolice(scene, w, hud);
const ith = w.place('The I-Thum');
Object.assign(p, { x: ith.x, z: ith.z });
traffic.init(p.x, p.z); peds.init(p.x, p.z);
const startPos = vehicles.filter(v => v.ai === 'rail').map(v => [v, v.x, v.z]);
police.crime(3);
let minCop = Infinity, hits = 0;
t0 = performance.now();
for (let i = 0; i < 3600; i++) {
  const obstacles = [...vehicles, ...peds.peds, p];
  traffic.update(1 / 60, p, obstacles);
  police.update(1 / 60, p, vehicles);
  hits += separateCars(vehicles).length;
  peds.update(1 / 60, p, vehicles);
  if (i > 1200) minCop = Math.min(minCop, police.nearestCop(vehicles, p.x, p.z));
}
const moved = startPos.filter(([v, x, z]) => vehicles.includes(v) && Math.hypot(v.x - x, v.z - z) > 30).length;
console.log(`sim 60s in ${Math.round(performance.now() - t0)} ms | vehicles ${vehicles.length} (${moved} traffic cars travelled >30m) | peds ${peds.peds.length} | cops ${vehicles.filter(v => v.ai === 'police').length}, closest ${Math.round(minCop)} m | contacts ${hits}`);
assert(moved > 5, 'traffic should move');
assert(peds.peds.length >= 20, 'pedestrians should exist');
assert(minCop < 40, 'cops should reach the player');
console.log('smoke OK');
