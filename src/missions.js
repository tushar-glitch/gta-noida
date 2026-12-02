// Mission system: walk into a yellow marker to start, then complete steps (get a car, reach places, beat the timer).
import { MeshBuilder, StandardMaterial, Color3 } from '@babylonjs/core';

// `place` names are matched against OSM names in Sector 62 (substring, case-insensitive).
const MISSIONS = [
  {
    title: 'Hospital Run', start: 'spawn', reward: 3000,
    intro: 'Your colleague fainted at the Ericsson office. Get him to Fortis — fast!',
    steps: [
      { car: true, text: 'Get in a car (E)' },
      { place: 'Ericsson', text: 'Pick up your colleague at Ericsson' },
      { place: 'Fortis Hospital', text: 'Rush him to Fortis Hospital!', timed: true },
    ],
  },
  {
    title: 'Vada Pav Express', start: 'BOMBAY VADA PAV', reward: 4500,
    intro: 'The hostels ordered vada pav. Deliver them hot or no tip.',
    steps: [
      { car: true, text: 'Get in a car (E)' },
      { place: 'JSS Boys Hostel', text: 'Deliver to JSS Boys Hostel', timed: true },
      { place: 'Jaypee Institute', text: 'Next order: Jaypee Institute', timed: true },
    ],
  },
  {
    title: 'Sector 62 Sprint', start: 'CDAC', reward: 8000,
    intro: 'Street race. Hit every checkpoint before the clock runs out.',
    steps: [
      { car: true, text: 'Get in a car (E)' },
      ...['Okaya Center', 'Money Tower', 'Expocentre', "McDonald's", 'Fortis Hospital']
        .map((p, i) => ({ place: p, text: `Checkpoint ${i + 1}/5: ${p}`, timed: true, tight: true })),
    ],
  },
  {
    title: 'Heat Check', start: 'spawn', reward: 6000,
    intro: 'A rival crew bet you cannot shake the Noida police. Prove them wrong.',
    steps: [
      { stars: 2, text: 'Cause trouble: get a 2-star wanted level (ram a police car, run someone over...)' },
      { evade: true, text: 'Lose the cops! Get out of their sight.' },
    ],
  },
];

export function createMissions(scene, world, hud, spawnPoint, wallet) {
  const m = new StandardMaterial('marker', scene);
  m.emissiveColor = new Color3(1, .82, .1); m.disableLighting = true; m.alpha = .4; m.backFaceCulling = false;
  const marker = MeshBuilder.CreateCylinder('marker', { diameter: 1, height: 1, tessellation: 24, cap: 0 }, scene);
  marker.material = m; marker.isPickable = false;

  let idx = 0, active = null, step = 0, timeLeft = null, target = null, t = 0;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const placeMarker = (p, d, h) => { marker.setEnabled(!!p); if (p) { marker.position.set(p.x, h / 2, p.z); marker.scaling.set(d, h, d); } };

  function offerNext() {
    active = null; timeLeft = null; hud.timer(null);
    const mis = MISSIONS[idx];
    if (!mis) { target = null; placeMarker(null); hud.objective('All missions complete! More coming soon.'); return; }
    target = mis.start === 'spawn' ? spawnPoint : world.place(mis.start);
    placeMarker(target, 3, 2.5);
    hud.objective(`Next mission: ${mis.title} — go to the yellow marker`);
  }

  function beginStep(player) {
    const s = active.steps[step];
    if (!s) return pass();
    hud.objective(s.text);
    if (!s.place) { target = null; placeMarker(null); return; }
    const next = world.place(s.place), d = dist(player, next);
    // time limits scale with straight-line distance (roads are ~1.4x longer)
    if (s.timed) timeLeft = s.tight ? (timeLeft ?? 0) + d * 1.4 / 16 + 5 : d * 1.5 / 13 + 12;
    target = next;
    placeMarker(target, 7, 5);
  }

  function pass() {
    wallet.cash += active.reward; hud.cash(wallet.cash);
    hud.big(`MISSION PASSED\n+₹${active.reward.toLocaleString('en-IN')}`, 4000);
    idx++; offerNext();
  }
  function fail(why) { hud.big(`MISSION FAILED\n${why}`, 4000); offerNext(); }

  offerNext(); hud.cash(0);

  return {
    blips: () => (target ? [{ x: target.x, z: target.z, color: '#ffd21f' }] : []),
    fail(why) { if (active) fail(why); },
    update(dt, player, police) {
      t += dt; m.alpha = .3 + Math.sin(t * 4) * .1;
      if (!active) {
        if (target && dist(player, target) < 3) {
          active = MISSIONS[idx]; step = 0;
          hud.big(active.title.toUpperCase(), 2500); hud.sub(active.intro);
          beginStep(player);
        }
        return;
      }
      if (timeLeft != null) {
        timeLeft -= dt; hud.timer(timeLeft);
        if (timeLeft <= 0) return fail('Too slow!');
      }
      const s = active.steps[step];
      const done = s.car ? !!player.car : s.stars ? police.wanted >= s.stars : s.evade ? police.wanted === 0
        : dist(player, target) < (player.car ? 6 : 3);
      if (done) {
        step++;
        const next = active.steps[step];
        if (!next?.tight) { timeLeft = null; hud.timer(null); }
        beginStep(player);
      }
    },
  };
}
