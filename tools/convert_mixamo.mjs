// Mixamo FBX -> small web-ready GLB.  Run: node tools/convert_mixamo.mjs
//   assets/mixamo/*.fbx  ->  public/models/<name>.glb
// Steps: FBX2glTF convert, merge the per-garment skins into one skeleton (otherwise shoes/hair
// detach in Babylon), then gltf-transform optimize: 1K WebP textures + quantized meshes.
// Animation files (downloaded "Without Skin") keep only skeleton + animation.
import { execFileSync } from 'node:child_process';
import { readdirSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { prune } from '@gltf-transform/functions';

const SRC = 'assets/mixamo', TMP = 'tools/conv', OUT = 'public/models';
const FBX2GLTF = `node_modules/fbx2gltf/bin/${process.platform === 'win32' ? 'Windows_NT/FBX2glTF.exe' : process.platform === 'darwin' ? 'Darwin/FBX2glTF' : 'Linux/FBX2glTF'}`;
mkdirSync(TMP, { recursive: true }); mkdirSync(OUT, { recursive: true });
const io = new NodeIO();

async function mergeSkins(file) {
  const doc = await io.read(file), root = doc.getRoot(), skins = root.listSkins();
  if (skins.length < 2) { skins[0]?.setSkeleton(skins[0].listJoints().find(j => !j.listParents().some(p => skins[0].listJoints().includes(p)))); await io.write(file, doc); return; }
  const joints = [], ibm = [];
  for (const s of skins) {
    const mats = s.getInverseBindMatrices().getArray();
    s.listJoints().forEach((j, i) => { if (!joints.includes(j)) { joints.push(j); ibm.push(...mats.slice(i * 16, i * 16 + 16)); } });
  }
  const acc = doc.createAccessor('ibm').setType('MAT4').setArray(new Float32Array(ibm)).setBuffer(root.listBuffers()[0]);
  // skeleton root = the joint whose parent isn't a joint (Hips); a wrong root detaches garments in Babylon
  const rootJoint = joints.find(j => !j.listParents().some(p => joints.includes(p)));
  const skin = doc.createSkin('skin').setInverseBindMatrices(acc).setSkeleton(rootJoint);
  joints.forEach(j => skin.addJoint(j));
  for (const node of root.listNodes()) {
    const old = node.getSkin();
    if (!old) continue;
    const map = old.listJoints().map(j => joints.indexOf(j));
    for (const prim of node.getMesh().listPrimitives()) {
      const J = prim.getAttribute('JOINTS_0'), a = J.getArray(), out = new Uint16Array(a.length);
      for (let i = 0; i < a.length; i++) out[i] = map[a[i]];
      J.setArray(out);
    }
    node.setSkin(skin);
  }
  skins.forEach(s => s.dispose());
  await doc.transform(prune());
  await io.write(file, doc);
  console.log(`  merged ${skins.length} skins -> 1 (${joints.length} joints)`);
}

mkdirSync(`${OUT}/anim`, { recursive: true });
for (const f of readdirSync(SRC).filter(f => f.toLowerCase().endsWith('.fbx'))) {
  // characters are Mixamo "ChNN" downloads; everything else is an animation ("Without Skin")
  const isAnim = !/^ch\d+/i.test(f);
  const name = isAnim ? f.replace(/\.fbx$/i, '').toLowerCase().replace(/\s+/g, '-') : f.replace(/_nonPBR|\.fbx$/gi, '');
  const tmp = `${TMP}/${name}.glb`, out = isAnim ? `${OUT}/anim/${name}.glb` : `${OUT}/${name}.glb`;
  if (existsSync(out) && statSync(out).mtimeMs > statSync(`${SRC}/${f}`).mtimeMs && !process.argv.includes('--force')) continue;
  console.log(f);
  if (!existsSync(tmp) || process.argv.includes('--reconvert')) execFileSync(FBX2GLTF, ['--binary', '--input', `${SRC}/${f}`, '--output', tmp.replace(/\.glb$/, '')], { stdio: 'ignore' });
  if (isAnim) { // skeleton + keyframes only, resampled
    execFileSync(process.execPath, ['node_modules/@gltf-transform/cli/bin/cli.js', 'optimize', tmp, out,
      '--compress', 'false', '--texture-compress', 'false', '--simplify', 'false', '--join', 'false'], { stdio: 'inherit' });
    continue;
  }
  await mergeSkins(tmp);
  execFileSync(process.execPath, ['node_modules/@gltf-transform/cli/bin/cli.js', 'optimize', tmp, out,
    '--compress', 'quantize', '--texture-compress', 'webp', '--texture-size', '1024', '--simplify', 'false'], { stdio: 'inherit' });
}
