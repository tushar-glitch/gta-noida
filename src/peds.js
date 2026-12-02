// Pedestrians walk the footpaths of the road graph, scatter from speeding cars, and get knocked flat when hit.
import { carCircles, lerpAngle } from './actors.js';
import { rng } from './world.js';

const N = 30, RADIUS = 220, DESPAWN = 280, COP_SHARE = .12;

// spawnHuman(r, cop) must return { root, animate(speed, dt, airborne), once?(clip), dispose?() }
export function createPeds(scene, world, spawnHuman) {
  const r = rng(77), peds = [];
  let near = [], refresh = 0;

  function make(x, z, h, cop = r() < COP_SHARE) {
    const p = { human: spawnHuman(r, cop), cop, x, z, h, state: 'walk', speed: 1.1 + r() * .5, timer: 0, vx: 0, vz: 0 };
    p.human.root.position.set(x, 0, z);
    peds.push(p);
    return p;
  }
  function spawn(px, pz, minD) {
    for (let k = 0; k < 10 && near.length; k++) {
      const e = near[Math.floor(r() * near.length)], t = r() * e.len, side = r() < .5 ? 1 : -1, off = e.w / 2 + 1.4;
      const x = e.a.x + e.dx * t - e.dz * off * side, z = e.a.z + e.dz * t + e.dx * off * side;
      const d = Math.hypot(x - px, z - pz);
      if (d < minD || d > RADIUS || world.buildingAt(x, z)) continue;
      return Object.assign(make(x, z, Math.atan2(e.dx, e.dz)), { edge: e, t, side });
    }
  }
  function nextEdge(e) {
    const outs = e.b.walk.filter(n => n.w >= 6.5 && n.b !== e.a);
    return outs.length ? outs[Math.floor(r() * outs.length)] : e.b.walk.find(n => n.b === e.a) || null;
  }
  function knock(p, v) {
    p.state = 'down'; p.timer = 0;
    p.vx = Math.sin(v.h) * v.speed * .6; p.vz = Math.cos(v.h) * v.speed * .6;
    p.human.once?.('hit');
  }
  const remove = (p, i) => { p.human.dispose ? p.human.dispose() : p.human.root.dispose(); peds.splice(i, 1); };

  return {
    peds,
    init(px, pz) { this.refreshNear(px, pz); for (let i = 0; i < N; i++) spawn(px, pz, 5); },
    refreshNear(px, pz) {
      near = world.walkEdges.filter(e => Math.abs(e.a.x - px) < RADIUS && Math.abs(e.a.z - pz) < RADIUS);
    },
    // a frightened driver jumps out of a carjacked vehicle
    flee(x, z) { const p = make(x, z, 0, false); p.state = 'flee'; p.timer = 0; return p; },
    nearestFootCop: Infinity,
    // returns peds newly hit by a vehicle this frame as [ped, vehicle]
    update(dt, player, vehicles, wanted = 0) {
      this.nearestFootCop = Infinity;
      if ((refresh -= dt) < 0) { refresh = 1; this.refreshNear(player.x, player.z); }
      const hits = [];
      const threat = player.car && Math.abs(player.car.speed) > 8 ? player.car : null;
      for (let i = peds.length - 1; i >= 0; i--) {
        const p = peds[i], root = p.human.root;
        p.timer += dt;
        if (p.state === 'walk') {
          p.t += p.speed * dt;
          while (p.edge && p.t > p.edge.len) { p.t -= p.edge.len; p.edge = nextEdge(p.edge); }
          if (!p.edge) { p.state = 'flee'; continue; }
          const e = p.edge, off = e.w / 2 + 1.4;
          const tx = e.a.x + e.dx * p.t - e.dz * off * p.side, tz = e.a.z + e.dz * p.t + e.dx * off * p.side;
          const c = world.collide(tx, tz, .3);
          p.x += (c.x - p.x) * Math.min(1, 8 * dt); p.z += (c.z - p.z) * Math.min(1, 8 * dt);
          p.h = lerpAngle(p.h, Math.atan2(e.dx, e.dz), 6 * dt);
          p.human.animate(p.speed, dt, false);
          if (p.cop && wanted > 0 && Math.hypot(player.x - p.x, player.z - p.z) < 60) { p.state = 'chase'; p.timer = 0; }
          else if (threat && Math.hypot(threat.x - p.x, threat.z - p.z) < 12) { p.state = 'flee'; p.timer = 0; }
        } else if (p.state === 'flee') {
          const from = player.car || player;
          let dx = p.x - from.x, dz = p.z - from.z; const d = Math.hypot(dx, dz) || 1;
          dx /= d; dz /= d;
          const c = world.collide(p.x + dx * 5.5 * dt, p.z + dz * 5.5 * dt, .3);
          p.x = c.x; p.z = c.z; p.h = lerpAngle(p.h, Math.atan2(dx, dz), 8 * dt);
          p.human.animate(6, dt, false);
          if (p.timer > 6 && p.edge) { p.state = 'walk'; } // calm down, carry on (snaps back to the footpath)
        } else if (p.state === 'chase') { // foot cop running at the player
          let dx = player.x - p.x, dz = player.z - p.z; const d = Math.hypot(dx, dz) || 1;
          dx /= d; dz /= d;
          const run = d > 1.6 ? 6.2 : 0, c = world.collide(p.x + dx * run * dt, p.z + dz * run * dt, .3);
          p.x = c.x; p.z = c.z; p.h = lerpAngle(p.h, Math.atan2(dx, dz), 10 * dt);
          p.human.animate(run, dt, false);
          this.nearestFootCop = Math.min(this.nearestFootCop, d);
          if (wanted === 0 || d > 120) p.state = p.edge ? 'walk' : 'flee';
        } else { // down: stumble back, then run off
          const c = world.collide(p.x + p.vx * dt, p.z + p.vz * dt, .3);
          p.x = c.x; p.z = c.z; p.vx *= Math.exp(-3 * dt); p.vz *= Math.exp(-3 * dt);
          p.human.animate(0, dt, false);
          if (p.timer > 2) { p.state = 'flee'; p.timer = 0; }
        }
        root.position.set(p.x, 0, p.z);
        root.rotation.y = p.h;

        if (p.state !== 'down') for (const v of vehicles) {
          if (Math.abs(v.speed) < 3 || Math.abs(v.x - p.x) > 8 || Math.abs(v.z - p.z) > 8) continue;
          if (carCircles(v).some(([cx, cz]) => Math.hypot(cx - p.x, cz - p.z) < v.spec.r + .35)) {
            knock(p, v); hits.push([p, v]);
            for (const q of peds) if (q !== p && q.state === 'walk' && Math.hypot(q.x - p.x, q.z - p.z) < 18) { q.state = 'flee'; q.timer = 0; }
            break;
          }
        }
        const far = Math.hypot(p.x - player.x, p.z - player.z) > DESPAWN;
        if (far || (p.state === 'flee' && !p.edge && p.timer > 10)) remove(p, i);
      }
      if (peds.length < N) spawn(player.x, player.z, 90);
      return hits;
    },
  };
}
