// Ambient traffic: vehicles follow the OSM road graph (keeping LEFT, as in India), brake for whatever
// is ahead, honk at you, and get knocked out of their lane ("free" physics) when you hit them.
// Also keeps a few parked cars around the player so there is always something to steal.
import { createVehicle, removeVehicle, syncVehicle, lerpAngle } from './actors.js';
import { rng } from './world.js';
import { sound } from './sound.js';

const COLORS = ['#f2f2f2', '#f2f2f2', '#f2f2f2', '#e6e6e6', '#b0b6bb', '#c0392b', '#2e5aa8', '#1f1f1f', '#7f8c8d', '#8e1c1c', '#d0c7b0'];
const N_MOVING = 32, N_PARKED = 14, RADIUS = 340, DESPAWN = 430;
const cruise = e => (e.w >= 14 ? 17 : e.w >= 11 ? 14 : e.w >= 9 ? 12 : e.w >= 7 ? 9 : 7);

export function createTraffic(scene, world, vehicles) {
  const r = rng(2024);
  let nearDrive = [], nearPark = [], refresh = 0;

  function pickNext(e) {
    let outs = e.b.out.filter(n => n.b !== e.a);
    if (!outs.length) outs = e.b.out; // dead end: U-turn
    if (!outs.length) return null;
    const ws = outs.map(n => (1.15 + n.dx * e.dx + n.dz * e.dz) * n.w); // prefer straight + wide
    let x = r() * ws.reduce((a, b) => a + b, 0);
    for (let i = 0; i < outs.length; i++) if ((x -= ws[i]) <= 0) return outs[i];
    return outs[0];
  }
  const lanePos = (e, t, lane) => [e.a.x + e.dx * t - e.dz * lane, e.a.z + e.dz * t + e.dx * lane]; // left of travel

  function spawnMoving(px, pz, minD) {
    for (let k = 0; k < 12 && nearDrive.length; k++) {
      const e = nearDrive[Math.floor(r() * nearDrive.length)], t = r() * e.len;
      const lane = e.oneway ? e.w / 4 + (r() < .5 ? 0 : -e.w / 4) * (e.w >= 9 ? 1 : 0) : e.w / 4;
      const [x, z] = lanePos(e, t, lane);
      const d = Math.hypot(x - px, z - pz);
      if (d < minD || d > RADIUS || vehicles.some(v => Math.abs(v.x - x) + Math.abs(v.z - z) < 14)) continue;
      const kr = r(), kind = kr < .16 ? 'auto' : kr < .22 && e.w >= 9 ? 'bus' : kr < .26 ? 'police' : 'car';
      const v = createVehicle(scene, x, z, Math.atan2(e.dx, e.dz), kind, COLORS[Math.floor(r() * COLORS.length)]);
      Object.assign(v, { ai: 'rail', edge: e, t, lane, next: pickNext(e), speed: cruise(e) * .7, wait: 0, driver: true });
      vehicles.push(v);
      return;
    }
  }
  function spawnParked(px, pz, minD) {
    for (let k = 0; k < 8 && nearPark.length; k++) {
      const p = nearPark[Math.floor(r() * nearPark.length)], o = p.w / 2 + .45; // half up on the footpath, Noida style
      const x = p.x + p.dz * o, z = p.z - p.dx * o, d = Math.hypot(x - px, z - pz);
      if (d < minD || d > RADIUS || world.collide(x, z, 1.2).hit || vehicles.some(v => Math.abs(v.x - x) + Math.abs(v.z - z) < 9)) continue;
      vehicles.push(createVehicle(scene, x, z, Math.atan2(p.dx, p.dz), r() < .15 ? 'auto' : 'car', COLORS[Math.floor(r() * COLORS.length)]));
      return;
    }
  }

  function updateRail(v, dt, obstacles, player) {
    const e = v.edge;
    let want = cruise(e);
    const rem = e.len - v.t;
    if (v.next) {
      const turn = 1 - (v.next.dx * e.dx + v.next.dz * e.dz);
      if (turn > .3 && rem < 22) want = Math.min(want, 4 + rem * .4); // slow for corners
    }
    const fx = Math.sin(v.h), fz = Math.cos(v.h);
    let blocker = null;
    if (v.wait < 5) for (const o of obstacles) { // anything in our lane ahead?
      if (o === v) continue;
      const dx = o.x - v.x, dz = o.z - v.z;
      if (Math.abs(dx) > 26 || Math.abs(dz) > 26) continue;
      const along = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
      if (along <= 0 || along > 24 || lat > 1.9) continue;
      const lim = Math.max(0, (along - 6.5) * .7);
      if (lim < want) { want = lim; blocker = o; }
    }
    v.speed += Math.max(-12 * dt, Math.min(3 * dt, want - v.speed));
    v.wait = v.speed < .5 ? v.wait + dt : 0;
    if (v.wait > 7) v.wait = 0; // pushed through after 5 s; reset
    if (blocker && v.wait > 1.5 && (blocker === player || blocker === player.car) && r() < dt * .8) {
      const d = Math.hypot(player.x - v.x, player.z - v.z);
      sound.honk(.04 * Math.max(0, 1 - d / 60));
    }
    v.t += v.speed * dt;
    while (v.t > v.edge.len) {
      v.t -= v.edge.len;
      if (!v.next) return false;
      const prev = v.edge;
      v.edge = v.next; v.next = pickNext(v.edge);
      if (v.edge.oneway !== prev.oneway || v.edge.w !== prev.w) v.lane = v.edge.w / 4;
    }
    const [tx, tz] = lanePos(v.edge, v.t, v.lane);
    const k = Math.min(1, 10 * dt);
    v.x += (tx - v.x) * k; v.z += (tz - v.z) * k;
    v.h = lerpAngle(v.h, Math.atan2(v.edge.dx, v.edge.dz), 7 * dt);
    syncVehicle(v, dt);
    return true;
  }

  return {
    init(px, pz) {
      this.refreshNear(px, pz);
      for (let i = 0; i < N_MOVING; i++) spawnMoving(px, pz, 25);
      for (let i = 0; i < N_PARKED; i++) spawnParked(px, pz, 8);
    },
    refreshNear(px, pz) {
      const near = (x, z, d) => Math.abs(x - px) < d && Math.abs(z - pz) < d;
      nearDrive = world.driveEdges.filter(e => near(e.a.x, e.a.z, RADIUS));
      nearPark = world.roadPts.filter(p => p.w >= 4.5 && p.w <= 7 && near(p.x, p.z, RADIUS));
    },
    update(dt, player, obstacles) {
      if ((refresh -= dt) < 0) { refresh = 1; this.refreshNear(player.x, player.z); }
      let moving = 0, parked = 0;
      for (let i = vehicles.length - 1; i >= 0; i--) {
        const v = vehicles[i];
        if (v === player.car || v.ai === 'police') continue;
        const far = Math.hypot(v.x - player.x, v.z - player.z) > DESPAWN;
        const alive = v.ai !== 'rail' || updateRail(v, dt, obstacles, player);
        if (far || !alive) { removeVehicle(v); vehicles.splice(i, 1); continue; }
        if (v.ai === 'rail') moving++; else if (v.ai === 'parked') parked++;
      }
      if (moving < N_MOVING) spawnMoving(player.x, player.z, 160); // new traffic appears out of sight
      if (parked < N_PARKED) spawnParked(player.x, player.z, 140);
    },
  };
}
