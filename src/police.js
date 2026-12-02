// Wanted level + police AI. Cops path-find over the road graph (A*), then ram you directly when close.
// Stay slow next to a cop for a few seconds = BUSTED. Stay out of their range long enough = escape.
import { createVehicle, removeVehicle, driveCar } from './actors.js';
import { sound } from './sound.js';

const COPS_FOR = [0, 2, 3, 4, 5, 6];

// A* over world.nodes (both directions of every road: cops ignore one-ways)
function findPath(from, to) {
  const g = new Map([[from, 0]]), prev = new Map(), open = [[0, from]], h = n => Math.hypot(n.x - to.x, n.z - to.z);
  let guard = 0;
  while (open.length && guard++ < 6000) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i; // ponytail: linear-scan open set, fine for short hops; heap if paths get long
    const [, n] = open.splice(bi, 1)[0];
    if (n === to) break;
    for (const e of n.walk) {
      const ng = g.get(n) + e.len;
      if (ng < (g.get(e.b) ?? Infinity)) { g.set(e.b, ng); prev.set(e.b, n); open.push([ng + h(e.b), e.b]); }
    }
  }
  const path = [];
  for (let n = to; n && n !== from; n = prev.get(n)) path.unshift(n);
  return prev.has(to) ? path : [];
}

export function createPolice(scene, world, hud) {
  let wanted = 0, evadeT = 0, bustT = 0, cooldown = 0, blink = 0, seen = null;
  // nearest node on the main network; with a heading, prefer nodes ahead (no U-turns mid-road)
  const nearestNode = (x, z, fx = 0, fz = 0) => {
    let best = null, bd = Infinity;
    for (const n of world.nodes) {
      if (!n.main) continue;
      const dx = n.x - x, dz = n.z - z, d = dx * dx + dz * dz + (dx * fx + dz * fz < 0 ? 6e4 : 0);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  };

  // road distances from the player's node, up to maxD (small Dijkstra)
  function reach(from, maxD) {
    const dist = new Map([[from, 0]]), done = new Set();
    for (;;) {
      let n = null, bd = maxD;
      for (const [k, d] of dist) if (!done.has(k) && d < bd) { bd = d; n = k; }
      if (!n) return dist;
      done.add(n);
      for (const e of n.walk) if (bd + e.len < (dist.get(e.b) ?? Infinity)) dist.set(e.b, bd + e.len);
    }
  }
  function spawnCop(vehicles, px, pz) {
    const ring = [...reach(nearestNode(px, pz), 260)].filter(([n, d]) => d > 120 && n.walk.length && Math.hypot(n.x - px, n.z - pz) > 70);
    for (let k = 0; k < 15 && ring.length; k++) {
      const [n] = ring[Math.floor(Math.random() * ring.length)];
      if (vehicles.some(v => Math.abs(v.x - n.x) + Math.abs(v.z - n.z) < 10)) continue;
      const v = createVehicle(scene, n.x, n.z, Math.atan2(px - n.x, pz - n.z), 'police');
      Object.assign(v, { ai: 'police', path: [], repath: 0, stuck: 0, reverse: 0 });
      vehicles.push(v);
      return;
    }
  }

  function steer(v, dt, player) {
    const keys = new Set(), tgtCar = player.car;
    const dPlayer = Math.hypot(player.x - v.x, player.z - v.z);
    if ((v.repath -= dt) < 0) {
      v.repath = 1.5;
      v.path = dPlayer > 45 ? findPath(nearestNode(v.x, v.z, Math.sin(v.h), Math.cos(v.h)), nearestNode(player.x, player.z)) : [];
    }
    // drop waypoints we've reached or already driven past (otherwise fast cars orbit them)
    const fx = Math.sin(v.h), fz = Math.cos(v.h);
    while (v.path.length) {
      const dx = v.path[0].x - v.x, dz = v.path[0].z - v.z, d = Math.hypot(dx, dz);
      if (d < 9 || (dx * fx + dz * fz < 0 && d < 30)) v.path.shift(); else break;
    }
    let tx = player.x, tz = player.z, corner = false;
    if (v.path.length && dPlayer > 45) {
      // look-ahead: aim at the first waypoint beyond L metres; slow down if the route bends sharply within it
      const L = 8 + Math.abs(v.speed) * .6;
      let tgt = v.path[0], prevDir = null;
      for (const n of v.path) {
        const d = Math.hypot(n.x - v.x, n.z - v.z), dir = Math.atan2(n.x - tgt.x, n.z - tgt.z);
        if (prevDir !== null && d < L * 1.6 && Math.abs(Math.atan2(Math.sin(dir - prevDir), Math.cos(dir - prevDir))) > .7) corner = true;
        if (n !== tgt) prevDir = dir;
        tgt = n;
        if (d > L) break;
      }
      tx = tgt.x; tz = tgt.z;
      corner = corner && v.speed > 14;
    } else if (tgtCar) { tx += Math.sin(tgtCar.h) * tgtCar.speed * .4; tz += Math.cos(tgtCar.h) * tgtCar.speed * .4; } // lead the target
    const want = Math.atan2(tx - v.x, tz - v.z);
    const diff = Math.atan2(Math.sin(want - v.h), Math.cos(want - v.h));
    if (v.reverse > 0) { // backing out after getting stuck
      v.reverse -= dt; keys.add('KeyS'); keys.add(diff > 0 ? 'KeyA' : 'KeyD');
    } else {
      const close = dPlayer < 9 && !tgtCar;
      if (!close) keys.add((Math.abs(diff) > 1.1 && v.speed > 10) || corner ? 'KeyS' : 'KeyW');
      if (diff > .06) keys.add('KeyD'); else if (diff < -.06) keys.add('KeyA');
      v.stuck = v.speed < 1.5 && !close ? v.stuck + dt : 0;
      if (v.stuck > 1.5) { v.reverse = 1.3; v.stuck = 0; }
    }
    driveCar(v, keys, dt, world);
  }

  const api = {
    get wanted() { return wanted; },
    get danger() { return bustT > 0; },
    crime(n) {
      if (cooldown > 0 && n < 2) return;
      cooldown = 2.5;
      wanted = Math.min(5, wanted + n); evadeT = 0; seen = null;
      hud.stars(wanted);
    },
    clear() { wanted = 0; evadeT = 0; bustT = 0; hud.stars(0); },
    nearestCop(vehicles, x, z) {
      let d = Infinity;
      for (const v of vehicles) if (v.kind === 'police' && v.ai !== 'player') d = Math.min(d, Math.hypot(v.x - x, v.z - z));
      return d;
    },
    blips: vehicles => vehicles.filter(v => v.ai === 'police').map(v => ({ x: v.x, z: v.z, color: blink % .5 < .25 ? '#ff3030' : '#3060ff', r: 4 })),
    // returns 'busted' when the player gets caught
    update(dt, player, vehicles, footCop = Infinity) { // footCop: distance to the nearest cop on foot
      cooldown -= dt; blink += dt;
      const cops = vehicles.filter(v => v.ai === 'police');
      if (wanted === 0) {
        for (const c of cops) c.ai = 'free'; // stand down
        sound.siren(0);
        return;
      }
      // patrol cars nearby join the chase, extra units arrive from out of sight
      for (const v of vehicles) if (v.kind === 'police' && v.ai === 'rail' && Math.hypot(v.x - player.x, v.z - player.z) < 150)
        Object.assign(v, { ai: 'police', path: [], repath: 0, stuck: 0, reverse: 0 });
      if (cops.length < COPS_FOR[wanted]) spawnCop(vehicles, player.x, player.z);
      for (const c of cops) {
        steer(c, dt, player);
        if (Math.hypot(c.x - player.x, c.z - player.z) > 600) { removeVehicle(c); vehicles.splice(vehicles.indexOf(c), 1); }
      }
      const on = Math.floor(blink * 4) % 2;
      for (const v of cops) v.lights.forEach((m, i) => m.base.scaleToRef(i === on ? 1 : .12, m.emissiveColor));

      const d = api.nearestCop(vehicles, player.x, player.z);
      sound.siren(1 - d / 160);
      const slow = !player.car || Math.abs(player.car.speed) < 2.5;
      bustT = (slow && d < 8) || (!player.car && footCop < 2.2) ? bustT + dt : Math.max(0, bustT - dt);
      if (bustT > 2.5) {
        for (const c of cops) { removeVehicle(c); vehicles.splice(vehicles.indexOf(c), 1); }
        api.clear(); sound.siren(0);
        return 'busted';
      }
      // escape = get far from where the cops last saw you (or stay hidden for a long time)
      if (!seen || d < 110 || footCop < 60) { seen = { x: player.x, z: player.z }; evadeT = 0; } else evadeT += dt;
      const gone = Math.hypot(player.x - seen.x, player.z - seen.z) > 160 + wanted * 40 || evadeT > 40;
      hud.stars(wanted, d >= 110);
      if (gone) { api.clear(); hud.big('You lost the cops', 2500); }
    },
  };
  return api;
}
