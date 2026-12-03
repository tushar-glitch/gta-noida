// Sketchfab car GLB -> light game GLB.  Run: node tools/convert_cars.mjs [--force]
//   assets/cars/<file>.glb -> public/models/cars/<name>.glb + public/models/cars/cars.json (size, wheel spots)
// Drops the interior, cuts ONE wheel out (the game instances it 4x so wheels can spin/steer),
// bakes the body to +Z forward / ground at y=0 / centred, simplifies, 512px WebP textures, quantizes.
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { flatten, clearNodeTransform, compactPrimitive, transformMesh, simplify, weld, join, dedup, prune, textureCompress, quantize } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

// per model: interior node names to drop, wheel node names, triangle budget for the body
const CARS = {
  swift: { file: '2022_suzuki_swift_1.2_glx.glb', drop: /_IN_|AMT_IN|GAPFILL/, wheel: /WHEEL/, tris: 30000 },
};
const SRC = 'assets/cars', OUT = 'public/models/cars';
mkdirSync(OUT, { recursive: true });
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptSimplifier });
const meta = existsSync(`${OUT}/cars.json`) ? JSON.parse(readFileSync(`${OUT}/cars.json`, 'utf8')) : {};
const tris = doc => doc.getRoot().listMeshes().flatMap(m => m.listPrimitives()).reduce((t, p) => t + (p.getIndices()?.getCount() ?? 0) / 3, 0);

for (const [name, cfg] of Object.entries(CARS)) {
  const src = `${SRC}/${cfg.file}`, out = `${OUT}/${name}.glb`;
  if (!existsSync(src)) { console.log(`missing ${src}`); continue; }
  if (existsSync(out) && statSync(out).mtimeMs > statSync(src).mtimeMs && !process.argv.includes('--force')) continue;
  const doc = await io.read(src), root = doc.getRoot(), scene = root.listScenes()[0];
  console.log(name, 'source tris', tris(doc));

  for (const n of root.listNodes().filter(n => cfg.drop.test(n.getName()))) n.traverse(c => { c.getMesh()?.dispose(); c.dispose(); });
  await doc.transform(prune(), flatten());
  for (const n of root.listNodes()) if (n.getMesh()) clearNodeTransform(n); // bake everything into world space

  // wheel triangles: keep only those of one wheel (+x, front half), drop the rest
  const wheelNodes = root.listNodes().filter(n => n.getMesh() && cfg.wheel.test(n.getName()));
  const wb = getBounds(wheelNodes[0]); for (const n of wheelNodes) { const b = getBounds(n); for (let i = 0; i < 3; i++) { wb.min[i] = Math.min(wb.min[i], b.min[i]); wb.max[i] = Math.max(wb.max[i], b.max[i]); } }
  const midX = (wb.min[0] + wb.max[0]) / 2, midZ = (wb.min[2] + wb.max[2]) / 2;
  const wheel = doc.createNode('wheel'), wheelMesh = doc.createMesh('wheel');
  for (const n of wheelNodes) {
    for (const p of n.getMesh().listPrimitives()) {
      const pos = p.getAttribute('POSITION'), idx = p.getIndices().getArray(), keep = [], v = [0, 0, 0];
      for (let i = 0; i < idx.length; i += 3) {
        let cx = 0, cz = 0;
        for (let k = 0; k < 3; k++) { pos.getElement(idx[i + k], v); cx += v[0]; cz += v[2]; }
        if (cx / 3 > midX && cz / 3 > midZ) keep.push(idx[i], idx[i + 1], idx[i + 2]);
      }
      if (!keep.length) continue;
      const q = p.clone(); q.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(keep)).setBuffer(root.listBuffers()[0]));
      compactPrimitive(q); wheelMesh.addPrimitive(q);
    }
    n.getMesh().dispose(); n.dispose();
  }
  wheel.setMesh(wheelMesh);
  const one = getBounds(wheel), wc = one.min.map((m, i) => (m + one.max[i]) / 2);
  transformMesh(wheelMesh, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -wc[0], -wc[1], -wc[2], 1]);

  // body: centre on x/z, wheels' bottom on the ground
  const bb = getBounds(scene), cx = (bb.min[0] + bb.max[0]) / 2, cz = (bb.min[2] + bb.max[2]) / 2, gy = wb.min[1];
  for (const n of root.listNodes()) if (n.getMesh() && n !== wheel) transformMesh(n.getMesh(), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -cx, -gy, -cz, 1]);
  const body = doc.createNode('body');
  for (const n of scene.listChildren()) body.addChild(n);
  scene.addChild(body); scene.addChild(wheel);

  // glass: no transmission (expensive in Babylon, and there's no interior now) -> dark tinted blend
  for (const m of root.listMaterials()) {
    const t = m.getExtension('KHR_materials_transmission');
    if (!t) continue;
    m.setExtension('KHR_materials_transmission', null).setAlphaMode('BLEND').setBaseColorFactor([.05, .06, .07, .92]).setRoughnessFactor(.05).setMetallicFactor(0);
  }

  await doc.transform(weld(), join(), dedup(), prune());
  const before = tris(doc);
  for (let err = .002; tris(doc) > cfg.tris && err < .1; err *= 2)
    await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: Math.min(1, cfg.tris / tris(doc)), error: err }));
  await doc.transform(prune(), textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [512, 512] }), quantize());
  await io.write(out, doc);

  const fb = getBounds(body), sz = fb.max.map((m, i) => +(m - fb.min[i]).toFixed(3)), w = [wc[0] - cx, wc[1] - gy, wc[2] - cz].map(v => +v.toFixed(3));
  const rearZ = +(2 * (midZ - cz) - w[2]).toFixed(3); // rear axle mirrors front about the wheel-bounds middle
  meta[name] = { size: sz, wheel: { x: Math.abs(w[0]), y: w[1], front: w[2], rear: rearZ, r: +(one.max[1] - one.min[1]).toFixed(3) / 2 } };
  console.log(`  ${before} -> ${tris(doc)} tris, ${(statSync(out).size / 1048576).toFixed(1)} MB`, JSON.stringify(meta[name]));
}
writeFileSync(`${OUT}/cars.json`, JSON.stringify(meta, null, 1));
