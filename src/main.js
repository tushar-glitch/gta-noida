import {
  Engine, Scene, FreeCamera, Vector3, HemisphericLight, DirectionalLight, Color3, Color4, CascadedShadowGenerator,
  DefaultRenderingPipeline, ImageProcessingConfiguration, MeshBuilder, StandardMaterial,
} from '@babylonjs/core';
import { buildWorld } from './world.js';
import { updatePlayer, driveCar, separateCars, lerpAngle, carCircles } from './actors.js';
import { createHud } from './hud.js';
import { createMissions } from './missions.js';
import { createTraffic } from './traffic.js';
import { createPeds } from './peds.js';
import { loadHumans, MODELS } from './humans.js';
import { createPolice } from './police.js';
import { initAudio, sound } from './sound.js';

const canvas = document.getElementById('game');
const engine = new Engine(canvas, true, { stencil: false });
const scene = new Scene(engine);
const SKY = new Color3(.74, .80, .86); // NCR haze
scene.clearColor = new Color4(SKY.r, SKY.g, SKY.b, 1);
scene.fogMode = Scene.FOGMODE_LINEAR; scene.fogStart = 220; scene.fogEnd = 950; scene.fogColor = SKY;
scene.skipPointerMovePicking = true;

const cam = new FreeCamera('cam', new Vector3(0, 5, -10), scene);
cam.minZ = .3; cam.maxZ = 1200; cam.fov = .95; cam.inputs.clear();
// ---- lighting: hazy afternoon sun with real-time shadows ----
const hemi = new HemisphericLight('sky', new Vector3(.3, 1, .2), scene);
hemi.intensity = .65; hemi.diffuse = new Color3(.85, .9, 1); hemi.groundColor = new Color3(.42, .38, .32);
const sun = new DirectionalLight('sun', new Vector3(-.55, -.8, -.35), scene);
sun.intensity = 1.35; sun.diffuse = new Color3(1, .95, .86);
const shadows = new CascadedShadowGenerator(2048, sun);
Object.assign(shadows, { numCascades: 3, shadowMaxZ: 320, lambda: .85, stabilizeCascades: true, darkness: .35, bias: .004, normalBias: .02 });
shadows.usePercentageCloserFiltering = true; shadows.filteringQuality = CascadedShadowGenerator.QUALITY_MEDIUM;

// sky dome: vertex-coloured gradient, not affected by fog
const dome = MeshBuilder.CreateSphere('sky', { diameter: 2200, segments: 16, sideOrientation: 1 }, scene);
const domeMat = new StandardMaterial('skym', scene);
domeMat.disableLighting = true; domeMat.emissiveColor = Color3.White(); domeMat.fogEnabled = false;
dome.material = domeMat; dome.isPickable = false; dome.infiniteDistance = true;
dome.setVerticesData('color', dome.getVerticesData('position').flatMap((v, i, a) => {
  if (i % 3) return [];
  const t = Math.max(0, a[i + 1] / 1100); // 0 at horizon, 1 at zenith
  return [.78 - t * .38, .83 - t * .25, .88 - t * .08, 1];
}));

// camera post-processing: anti-aliasing, filmic tone mapping, a touch of bloom
const post = new DefaultRenderingPipeline('post', true, scene, [cam]);
post.samples = 4; post.fxaaEnabled = true;
post.imageProcessing.toneMappingEnabled = true;
post.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
post.imageProcessing.exposure = 1.6; post.imageProcessing.contrast = 1.1;
post.imageProcessing.vignetteEnabled = true; post.imageProcessing.vignetteWeight = 1.2;
post.bloomEnabled = true; post.bloomThreshold = .85; post.bloomWeight = .25;

// ---- input ----
const NOLOCK = location.search.includes('nolock'); // ?nolock runs without pointer lock (screenshots/debug)
const keys = new Set(), tapped = new Set(), NOKEYS = new Set();
if (location.search.includes('autowalk')) keys.add('KeyW'); // debug: walk forward without input
let mdx = 0, mdy = 0, lastMouse = 0;
addEventListener('keydown', e => { if (!keys.has(e.code)) tapped.add(e.code); keys.add(e.code); if (e.code === 'Space') e.preventDefault(); });
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
addEventListener('resize', () => engine.resize());
addEventListener('mousemove', e => {
  if (document.pointerLockElement !== canvas) return;
  mdx += e.movementX; mdy += e.movementY; lastMouse = performance.now();
});
const play = () => { initAudio(); canvas.requestPointerLock(); };
canvas.addEventListener('click', play);
document.getElementById('overlay').addEventListener('click', play);

async function main() {
  const world = await buildWorld(scene);
  document.getElementById('loading').textContent = 'Loading people…';
  const makePerson = await loadHumans(scene, m => { shadows.addShadowCaster(m); m.receiveShadows = true; });
  for (const m of world.casters) shadows.addShadowCaster(m);
  for (const m of scene.meshes) if (m !== dome) m.receiveShadows = true;
  const hud = createHud(world);
  if (!NOLOCK) document.addEventListener('pointerlockchange', () => hud.paused(document.pointerLockElement !== canvas));

  // spawn on the footpath outside The I-Thum, Sector 62
  const ithum = world.place('The I-Thum');
  const sp = world.nearestRoad(ithum.x, ithum.z, 6.5, 9);
  const rx = sp.dz, rz = -sp.dx, off = sp.w / 2 + 1.5;
  const home = { x: sp.x + rx * off, z: sp.z + rz * off, h: Math.atan2(sp.dx, sp.dz) };
  const player = { ...home, y: 0, vy: 0, car: null, human: makePerson(MODELS.player) };
  const spawnMarker = { x: player.x + sp.dx * 7, z: player.z + sp.dz * 7 };

  const vehicles = [], wallet = { cash: 0 };
  const traffic = createTraffic(scene, world, vehicles);
  const peds = createPeds(scene, world, (r, cop) => makePerson(cop ? MODELS.cop : MODELS.peds[Math.floor(r() * MODELS.peds.length)]));
  const police = createPolice(scene, world, hud);
  const missions = createMissions(scene, world, hud, spawnMarker, wallet);
  traffic.init(player.x, player.z);
  shadows.addShadowCaster(scene.getMeshByName('wheel')); // every wheel is an instance of this
  peds.init(player.x, player.z);
  hud.stars(0);
  hud.loaded();
  hud.paused(!NOLOCK);

  let yaw = player.h + (+new URLSearchParams(location.search).get('yaw') || 0), pitch = .3; // ?yaw= debug camera turn
  const target = new Vector3();

  const nearestVehicle = () => vehicles.find(v =>
    Math.abs(v.speed) < 4 && carCircles(v).some(([cx, cz]) => Math.hypot(cx - player.x, cz - player.z) < v.spec.r + 2.4));

  function toggleCar() {
    if (player.car) {
      const c = player.car;
      if (Math.abs(c.speed) > 5) return;
      const side = c.kind === 'bus' ? 2.6 : 1.9;
      const p = world.collide(c.x - Math.cos(c.h) * side, c.z + Math.sin(c.h) * side, .35); // driver's (left) side
      Object.assign(player, { x: p.x, z: p.z, y: 0, h: c.h, car: null });
      c.ai = 'free';
      player.human.root.setEnabled(true);
      return;
    }
    const c = nearestVehicle();
    if (!c) return;
    if (c.driver) { // carjacking!
      peds.flee(c.x + Math.cos(c.h) * 2, c.z - Math.sin(c.h) * 2);
      c.driver = false;
      if (police.nearestCop(vehicles, c.x, c.z) < 80) police.crime(1);
    }
    if (c.kind === 'police') police.crime(2);
    c.ai = 'player'; player.car = c;
    player.human.root.setEnabled(false);
  }

  function busted() {
    hud.big('BUSTED', 4000);
    const fine = Math.min(wallet.cash, 2000);
    wallet.cash -= fine; hud.cash(wallet.cash);
    if (fine) hud.sub(`Fined ₹${fine.toLocaleString('en-IN')}`, 4000);
    missions.fail('Busted');
    if (player.car) { player.car.ai = 'free'; player.car = null; }
    Object.assign(player, home, { y: 0, vy: 0 });
    player.human.root.setEnabled(true);
  }

  function update(dt) {
    yaw += mdx * .0022; pitch = Math.max(-.15, Math.min(1.2, pitch + mdy * .0022)); mdx = mdy = 0;
    if (tapped.has('KeyE')) toggleCar();

    for (const v of vehicles) if (!v.shadow) { v.shadow = true; shadows.addShadowCaster(v.body); v.body.receiveShadows = true; }
    const car = player.car;
    if (car) {
      driveCar(car, keys, dt, world);
      if (car.crash > 6) sound.crash(car.crash);
      player.x = car.x; player.z = car.z;
      if (performance.now() - lastMouse > 1200 && Math.abs(car.speed) > 3) yaw = lerpAngle(yaw, car.h, 2.5 * dt);
    } else {
      updatePlayer(player, keys, yaw, dt, world, vehicles);
    }
    sound.engine(car ? car.speed : 0, !!car);

    const obstacles = [...vehicles, ...peds.peds.filter(p => p.state !== 'down')];
    if (!car) obstacles.push(player);
    traffic.update(dt, player, obstacles);
    for (const v of vehicles) if ((v.ai === 'free' || v.ai === 'parked') && Math.abs(v.speed) > .05) driveCar(v, NOKEYS, dt, world);
    if (police.update(dt, player, vehicles, peds.nearestFootCop) === 'busted') busted();

    for (const [a, b, impact] of separateCars(vehicles)) {
      if (a !== player.car && b !== player.car) continue;
      if (impact > 4) sound.crash(impact);
      const other = a === player.car ? b : a;
      if (other.kind === 'police' && impact > 3) police.crime(1);
    }
    for (const [ped, v] of peds.update(dt, player, vehicles, police.wanted)) {
      if (v === player.car) { police.crime(ped.cop ? 2 : 1); sound.crash(5); }
    }

    // third-person camera, pulled in when a building is in the way
    target.set(player.x, (car ? (car.kind === 'bus' ? 3 : 1.4) : player.y + 1.6), player.z);
    const dx = -Math.sin(yaw) * Math.cos(pitch), dy = Math.sin(pitch), dz = -Math.cos(yaw) * Math.cos(pitch);
    let dist = car ? (car.kind === 'bus' ? 14 : 8) : 4.5;
    for (let t = .5; t < dist; t += .5) {
      if (world.buildingAt(target.x + dx * t, target.z + dz * t) > target.y + dy * t) { dist = Math.max(.8, t - .5); break; }
    }
    cam.position.set(target.x + dx * dist, Math.max(.3, target.y + dy * dist), target.z + dz * dist);
    cam.setTarget(target);

    missions.update(dt, player, police);
    const nv = !car && nearestVehicle();
    hud.prompt(police.danger ? 'The cops are on you — MOVE!' : nv ? `Press E to ${nv.driver ? 'jack this ride' : 'drive'}` : car && Math.abs(car.speed) < 5 ? 'E to get out' : '');
    hud.speed(car ? Math.abs(car.speed) * 3.6 : null);
    hud.minimap(player.x, player.z, yaw, car ? car.h : player.h, [...missions.blips(), ...police.blips(vehicles)]);
    tapped.clear();
  }

  engine.runRenderLoop(() => {
    const dt = Math.min(engine.getDeltaTime() / 1000, .05);
    if (!hud.isPaused) update(dt);
    scene.render();
  });
  window.game = { player, vehicles, police, world, peds, keys }; // handy in the browser console
}

main().catch(e => { document.getElementById('loading').textContent = 'Failed to load: ' + e.message; console.error(e); });
