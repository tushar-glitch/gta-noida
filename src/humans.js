// Realistic people: Mixamo characters (public/models/*.glb) + shared Mixamo animations (public/models/anim/*.glb).
// All Mixamo rigs share bone names (apart from a "mixamorigN:" prefix), so one walk clip drives every character.
import { LoadAssetContainerAsync, TransformNode, AnimationGroup } from '@babylonjs/core';
import '@babylonjs/loaders/glTF';

const strip = n => n.replace(/^.*:/, '');
const ANIMS = {
  idle: 'breathing-idle', walk: 'walking', run: 'running', jump: 'jumping', hit: 'stumble-backwards',
  drive: 'driving', enter: 'entering-car', exit: 'exiting-car', block: 'body-block',
};
const ONCE = new Set(['jump', 'hit', 'enter', 'exit']);
export const MODELS = { player: 'Ch06', cop: 'Ch15', peds: ['Ch07', 'Ch22', 'Ch31'] };

export async function loadHumans(scene, onMesh = () => {}) {
  const names = [MODELS.player, MODELS.cop, ...MODELS.peds];
  const containers = Object.fromEntries(await Promise.all(names.map(async m => [m, await LoadAssetContainerAsync(`models/${m}.glb`, scene)])));
  const clips = Object.fromEntries(await Promise.all(Object.entries(ANIMS).map(async ([k, f]) => {
    const g = (await LoadAssetContainerAsync(`models/anim/${f}.glb`, scene)).animationGroups[0];
    // remove root motion: hips keep bobbing up/down but don't travel; game code moves the character
    for (const ta of g.targetedAnimations) {
      if (strip(ta.target.name) !== 'Hips' || ta.animation.targetProperty !== 'position') continue;
      const keys = ta.animation.getKeys(), { x, z } = keys[0].value;
      for (const k of keys) { k.value = k.value.clone(); k.value.x = x; k.value.z = z; }
    }
    return [k, g];
  })));
  for (const c of Object.values(containers)) for (const m of c.meshes) {
    const mat = m.material;
    if (!mat) continue;
    // Mixamo marks whole bodies as alpha-blended: render opaque (hair/lashes alpha-tested) to avoid sorting glitches
    mat.transparencyMode = /lash|hair/i.test(mat.name) ? 1 : 0;
  }

  return function make(model) {
    const inst = containers[model].instantiateModelsToScene(n => n, false, { doNotInstantiate: true });
    inst.animationGroups.forEach(g => g.dispose()); // empty clip that ships with the character
    const root = new TransformNode('human', scene), body = inst.rootNodes[0];
    body.parent = root;
    const bones = new Map(body.getChildTransformNodes(false).map(n => [strip(n.name), n]));
    for (const m of body.getChildMeshes()) { m.isPickable = false; onMesh(m); }

    const groups = {}, weight = {};
    for (const [k, clip] of Object.entries(clips)) {
      const g = new AnimationGroup(`${model}-${k}`, scene);
      for (const ta of clip.targetedAnimations) { const t = bones.get(strip(ta.target.name)); if (t) g.addTargetedAnimation(ta.animation, t); }
      groups[k] = g; weight[k] = 0;
    }
    let state = null;
    const setState = s => {
      if (s === state) return;
      state = s;
      const g = groups[s];
      if (!g.isPlaying || ONCE.has(s)) g.start(!ONCE.has(s), g.speedRatio || 1, g.from, g.to);
    };
    setState('idle'); weight.idle = 1;

    return {
      root,
      get state() { return state; },
      // play a one-shot clip (hit, enter, exit, jump)
      once(s) { state = null; setState(s); },
      animate(speed, dt, airborne) {
        if (!(ONCE.has(state) && groups[state].isPlaying && state !== 'jump')) // let one-shots finish
          setState(airborne ? 'jump' : speed < .2 ? 'idle' : speed < 4 ? 'walk' : 'run');
        groups.walk.speedRatio = Math.max(.5, speed / 1.7);
        groups.run.speedRatio = Math.max(.6, speed / 4.2);
        const k = Math.min(1, dt * 8);
        for (const [name, g] of Object.entries(groups)) { // cross-fade
          weight[name] += ((name === state ? 1 : 0) - weight[name]) * k;
          if (weight[name] < .01 && name !== state) { if (g.isPlaying) g.stop(); weight[name] = 0; continue; }
          g.setWeightForAllAnimatables(weight[name]);
        }
      },
      dispose() { Object.values(groups).forEach(g => g.dispose()); root.dispose(); },
    };
  };
}
