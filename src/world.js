// Turns public/data/sector62.json into meshes, 2D collision queries and a road graph.
// Noida is flat, so physics is 2D: buildings are polygons, trees/poles/pillars are circles.
import earcut from 'earcut';
import {
  Mesh, VertexData, StandardMaterial, Color3, MeshBuilder, Matrix, Quaternion, Vector3, DynamicTexture, Texture, FresnelParameters,
} from '@babylonjs/core';

const CELL = 25; // collision grid cell size (m)
const key = (cx, cz) => (cx + 1000) * 4000 + (cz + 1000);
// facade styles: texture + real-world size (m) of one texture tile. Photo textures: ambientCG (CC0).
const STYLES = [
  { tex: 'plaster', w: 7.2, h: 6.8 },  // 0: drawn below: painted Indian concrete block (2 bays x 2 floors)
  { tex: 'glass1', w: 12, h: 14 },     // 1: blue glass curtain wall
  { tex: 'glass2', w: 14, h: 14 },     // 2: green glass curtain wall
  { tex: 'ribbon', w: 18, h: 28.8 },   // 3: ribbon-window office
  { tex: 'office1', w: 20, h: 24 },    // 4: modern office, stone piers
  { tex: 'office2', w: 16, h: 24 },    // 5
  { tex: 'brick', w: 18, h: 20 },      // 6
];
const GLASS_STYLES = new Set([1, 2]);
function pickStyle(b, r) {
  if (b.s === 'g') return [1, 1, 2, 4, 5, 3][Math.floor(r() * 6)];
  if (b.h > 18) { const x = r(); return x < .3 ? 3 : x < .4 ? 6 : 0; }
  return 0;
}
// Noida paint colours for plastered buildings (the texture is white, these tint it)
const WALLS = [[1, .97, .9], [.98, .94, .84], [.95, .78, .64], [.9, .9, .88], [.98, .88, .84], [.93, .93, .97], [.98, .9, .7], [.86, .9, .84]];
const WHITE = [1, 1, 1], MAJOR = [.5, .5, .52], MINOR = [.62, .62, .63], WATER = [.30, .55, .75], DASH = [.92, .90, .80], CONC = [.75, .74, .71];

export function rng(a) {
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---- geometry helpers: plain arrays, turned into one mesh per batch ----
const geo = () => ({ pos: [], col: [], idx: [], uv: [] });
function quad(g, a, b, c, d, color, uv = [0, 0, 0, 0, 0, 0, 0, 0]) {
  const n = g.pos.length / 3;
  g.pos.push(...a, ...b, ...c, ...d); g.uv.push(...uv);
  for (let i = 0; i < 4; i++) g.col.push(color[0], color[1], color[2], 1);
  g.idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
}
function poly(g, ring, y, color, u = 0, v = 0) {
  const n = g.pos.length / 3, flat = [];
  for (const [x, z] of ring) { g.pos.push(x, y, z); g.col.push(color[0], color[1], color[2], 1); g.uv.push(u, v); flat.push(x, z); }
  for (const i of earcut(flat)) g.idx.push(n + i);
}
function disc(g, x, z, r, y, color) {
  const ring = [];
  for (let i = 0; i < 8; i++) ring.push([x + Math.cos(i * Math.PI / 4) * r, z + Math.sin(i * Math.PI / 4) * r]);
  poly(g, ring, y, color);
}
function ribbon(g, pts, w, y, color) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[i + 1], len = Math.hypot(x2 - x1, z2 - z1) || 1;
    const nx = -(z2 - z1) / len * w / 2, nz = (x2 - x1) / len * w / 2;
    quad(g, [x1 + nx, y, z1 + nz], [x2 + nx, y, z2 + nz], [x2 - nx, y, z2 - nz], [x1 - nx, y, z1 - nz], color);
  }
  for (const [x, z] of pts) disc(g, x, z, w / 2, y, color); // round joints
}
// axis-aligned-in-local-space box between two points (for viaduct decks, stations)
function beam(g, x1, z1, x2, z2, w, y0, y1, color) {
  const len = Math.hypot(x2 - x1, z2 - z1) || 1, nx = -(z2 - z1) / len * w / 2, nz = (x2 - x1) / len * w / 2;
  const A = [x1 + nx, z1 + nz], B = [x2 + nx, z2 + nz], C = [x2 - nx, z2 - nz], D = [x1 - nx, z1 - nz];
  const side = (p, q, c) => quad(g, [p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], c);
  side(A, B, color); side(C, D, color); side(B, C, color); side(D, A, color);
  poly(g, [A, B, C, D], y1, color); poly(g, [A, B, C, D], y0, color.map(v => v * .7));
}
// world-space UVs (ground layers, roofs): texture repeats every `size` metres
function worldUV(g, size) {
  for (let i = 0, j = 0; i < g.pos.length; i += 3, j += 2) { g.uv[j] = g.pos[i] / size; g.uv[j + 1] = g.pos[i + 2] / size; }
  return g;
}
function toMesh(name, g, mat, scene) {
  const m = new Mesh(name, scene), vd = new VertexData(), normals = [];
  VertexData.ComputeNormals(g.pos, g.idx, normals);
  Object.assign(vd, { positions: g.pos, indices: g.idx, colors: g.col, normals, uvs: g.uv });
  vd.applyToMesh(m);
  m.material = mat; m.isPickable = false; m.freezeWorldMatrix();
  return m;
}

// ---- painted-plaster Indian facade, drawn once: 2 bays x 2 floors, windows with grills, sunshades, AC units, rain stains ----
function plasterTexture(scene) {
  const S = 512, t = new DynamicTexture('plasterTex', { width: S, height: S }, scene, true), g = t.getContext();
  const r = rng(5);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 6000; i++) { // plaster grain
    g.fillStyle = `rgba(${r() < .5 ? '0,0,0' : '255,255,255'},${r() * .05})`;
    g.fillRect(r() * S, r() * S, 2 + r() * 6, 2 + r() * 6);
  }
  for (let fl = 0; fl < 2; fl++) for (let bay = 0; bay < 2; bay++) {
    const x0 = bay * 256, y0 = (1 - fl) * 256; // canvas y grows downward; bottom half = lower floor of the tile
    const wx = x0 + 70, wy = y0 + 70, ww = 116, wh = 108;
    const st = g.createLinearGradient(0, wy + wh, 0, wy + wh + 90); // rain stains under the sill
    st.addColorStop(0, 'rgba(60,55,45,.22)'); st.addColorStop(1, 'rgba(60,55,45,0)');
    g.fillStyle = st; g.fillRect(wx + 6, wy + wh, 14, 90); g.fillRect(wx + ww - 20, wy + wh, 14, 90);
    g.fillStyle = '#f2f2ef'; g.fillRect(wx - 6, wy - 6, ww + 12, wh + 12); // frame
    const gl = g.createLinearGradient(wx, wy, wx + ww, wy + wh); // glass with a bit of sky
    gl.addColorStop(0, '#5b7184'); gl.addColorStop(.5, '#2c3946'); gl.addColorStop(1, '#46596a');
    g.fillStyle = gl; g.fillRect(wx, wy, ww, wh);
    g.fillStyle = '#e8e8e4'; g.fillRect(wx + ww / 2 - 3, wy, 6, wh);
    g.fillStyle = '#1d1d1d'; // iron grill
    for (let k = 1; k < 7; k++) g.fillRect(wx + k * ww / 7 - 1, wy, 3, wh);
    g.fillRect(wx, wy + wh * .5, ww, 3);
    g.fillStyle = '#d9d6ce'; g.fillRect(wx - 22, wy - 30, ww + 44, 14); // chajja (sunshade slab)
    const sh = g.createLinearGradient(0, wy - 16, 0, wy + 26);
    sh.addColorStop(0, 'rgba(0,0,0,.35)'); sh.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = sh; g.fillRect(wx - 8, wy - 16, ww + 16, 42);
    g.fillStyle = '#cfcbc2'; g.fillRect(wx - 12, wy + wh + 6, ww + 24, 8); // sill
    if ((fl + bay) % 2 === 0) { // split-AC outdoor unit
      g.fillStyle = '#e9e9e6'; g.fillRect(wx + ww - 60, wy + wh + 22, 64, 42);
      g.fillStyle = '#9a9a96'; g.beginPath(); g.arc(wx + ww - 36, wy + wh + 43, 15, 0, 7); g.fill();
    }
  }
  g.fillStyle = 'rgba(0,0,0,.12)'; g.fillRect(0, 252, S, 6); g.fillRect(0, 508, S, 4); // floor slab lines
  t.update(); t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE; t.anisotropicFilteringLevel = 8;
  return t;
}

// sky reflection for glass (equirectangular gradient: sky above, hazy city below the horizon)
function skyReflection(scene) {
  const t = new DynamicTexture('skyRefl', { width: 256, height: 128 }, scene, true), g = t.getContext();
  const gr = g.createLinearGradient(0, 0, 0, 128);
  gr.addColorStop(0, '#6f9cc9'); gr.addColorStop(.48, '#cfdbe4'); gr.addColorStop(.52, '#8a8578'); gr.addColorStop(1, '#4a463e');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 128);
  const r = rng(3);
  g.fillStyle = '#9aa1a6';
  for (let x = 0; x < 256; x += 6 + r() * 10) { const h = 4 + r() * 18; g.fillRect(x, 64 - h, 5 + r() * 8, h); } // skyline
  t.update(); t.coordinatesMode = Texture.EQUIRECTANGULAR_MODE;
  return t;
}

function addBuilding(gs, roofG, b, r) {
  const si = pickStyle(b, r), st = STYLES[si], h = b.h, p = b.p;
  const tint = si === 0 ? WALLS[Math.floor(r() * WALLS.length)] : [1, 1, 1].map(() => .86 + r() * .14);
  let s = r() * 10; // running perimeter distance so bays line up around corners
  for (let i = 0; i < p.length; i++) {
    const [x1, z1] = p[i], [x2, z2] = p[(i + 1) % p.length], len = Math.hypot(x2 - x1, z2 - z1);
    const u0 = s / st.w, u1 = (s + len) / st.w, v1 = h / st.h;
    quad(gs[si], [x1, 0, z1], [x2, 0, z2], [x2, h, z2], [x1, h, z1], tint, [u0, 0, u1, 0, u1, v1, u0, v1]);
    s += len;
  }
  poly(roofG, p, h, [.82, .8, .76].map(v => v * (.85 + r() * .15)));
}

export function pointInPoly(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, zi] = p[i], [xj, zj] = p[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
const bbox = p => p.reduce((b, [x, z]) => [Math.min(b[0], x), Math.min(b[1], z), Math.max(b[2], x), Math.max(b[3], z)], [1e9, 1e9, -1e9, -1e9]);
const centroid = p => [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];

function thin(mesh, mats) {
  const buf = new Float32Array(mats.length * 16);
  mats.forEach((m, i) => m.copyToArray(buf, i * 16));
  mesh.thinInstanceSetBuffer('matrix', buf, 16, true);
  mesh.isPickable = false;
  return mesh;
}
const flatMat = (scene, name, hex) => { const m = new StandardMaterial(name, scene); m.diffuseColor = Color3.FromHexString(hex); m.specularColor = Color3.Black(); return m; };
const TRAFFIC_KINDS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'residential', 'unclassified']);

export async function buildWorld(scene) {
  const data = await (await fetch('data/sector62.json')).json();
  const H = data.half;

  // ---- spatial grid for collisions ----
  const grid = new Map();
  const insert = (minx, minz, maxx, maxz, list, item) => {
    for (let cx = Math.floor(minx / CELL); cx <= Math.floor(maxx / CELL); cx++)
      for (let cz = Math.floor(minz / CELL); cz <= Math.floor(maxz / CELL); cz++) {
        const k = key(cx, cz);
        if (!grid.has(k)) grid.set(k, { edges: [], circles: [], blds: [] });
        grid.get(k)[list].push(item);
      }
  };
  const addCircle = (x, z, r) => insert(x - r, z - r, x + r, z + r, 'circles', { x, z, r });
  const cellAt = (x, z) => grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));

  const mat = new StandardMaterial('world', scene);
  mat.specularColor = Color3.Black(); mat.backFaceCulling = false; mat.twoSidedLighting = true;
  const texMat = (name, file, spec = 0) => {
    const m = new StandardMaterial(name, scene);
    m.diffuseTexture = file instanceof Texture ? file : new Texture('tex/' + file + '.jpg', scene);
    m.diffuseTexture.anisotropicFilteringLevel = 8;
    m.specularColor = new Color3(spec, spec, spec); m.backFaceCulling = false; m.twoSidedLighting = true;
    return m;
  };
  const refl = skyReflection(scene);
  const styleMats = STYLES.map((st, i) => {
    const m = texMat('facade' + i, i === 0 ? plasterTexture(scene) : st.tex, GLASS_STYLES.has(i) ? .45 : i ? .12 : 0);
    if (GLASS_STYLES.has(i) || i === 3) { // glassy facades reflect the sky
      m.reflectionTexture = refl; m.specularPower = 64;
      m.reflectionFresnelParameters = new FresnelParameters();
      m.reflectionFresnelParameters.bias = .3; m.reflectionFresnelParameters.power = 2;
      m.reflectionFresnelParameters.leftColor = Color3.White(); m.reflectionFresnelParameters.rightColor = Color3.Black();
    }
    return m;
  });
  const roofMat = texMat('roof', 'plaster'), roadMat = texMat('road', 'asphalt'), paverMat = texMat('pavers', 'pavers'), grassMat = texMat('grassm', 'grass');

  const ground = MeshBuilder.CreateGround('ground', { width: H * 2 + 1000, height: H * 2 + 1000 }, scene);
  ground.material = texMat('gm', 'ground');
  ground.material.diffuseTexture.uScale = ground.material.diffuseTexture.vScale = (H * 2 + 1000) / 12;
  ground.material.diffuseColor = new Color3(.95, .88, .72); // dusty
  ground.isPickable = false; ground.freezeWorldMatrix();
  const casters = [];

  // ---- flat layers: parks, water, footpaths, roads, lane dashes (separate textured batches) ----
  const grassG = geo(), waterG = geo(), walkG = geo(), roadG = geo(), dashG = geo();
  for (const p of data.green) poly(grassG, p, 0.02, WHITE);
  for (const p of data.water) poly(waterG, p, 0.025, WATER);
  for (const r of data.roads) if (r.w >= 6.5) ribbon(walkG, r.p, r.w + 4, 0.03, [.92, .9, .88]); // paver footpaths both sides
  for (const r of data.paths) ribbon(walkG, r.p, r.w, 0.035, [.85, .82, .78]);
  for (const r of data.roads) ribbon(roadG, r.p, r.w, r.w >= 9 ? 0.07 : 0.05, r.w >= 9 ? MAJOR : MINOR);
  for (const r of data.roads) {
    if (r.w < 9) continue;
    for (let i = 0; i + 1 < r.p.length; i++) {
      const [x1, z1] = r.p[i], [x2, z2] = r.p[i + 1], len = Math.hypot(x2 - x1, z2 - z1) || 1;
      const ux = (x2 - x1) / len, uz = (z2 - z1) / len, nx = -uz * .12, nz = ux * .12;
      for (let t = 2; t + 3 < len; t += 8) {
        const ax = x1 + ux * t, az = z1 + uz * t, bx = ax + ux * 3, bz = az + uz * 3;
        quad(dashG, [ax + nx, .08, az + nz], [bx + nx, .08, bz + nz], [bx - nx, .08, bz - nz], [ax - nx, .08, az - nz], DASH);
      }
    }
  }
  toMesh('grass', worldUV(grassG, 6), grassMat, scene);
  toMesh('water', waterG, mat, scene);
  toMesh('walk', worldUV(walkG, 2.5), paverMat, scene);
  toMesh('roads', worldUV(roadG, 7), roadMat, scene);
  toMesh('dashes', dashG, mat, scene);

  // road mask (2 m raster) so trees/props know where the tarmac is
  const RS = 2, RN = Math.ceil(H * 2 / RS), mask = new Uint8Array(RN * RN);
  const stamp = (x, z, rad) => {
    const r = Math.ceil(rad / RS), cx = Math.floor((x + H) / RS), cz = Math.floor((z + H) / RS);
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++)
      if (i >= 0 && j >= 0 && i < RN && j < RN) mask[j * RN + i] = 1;
  };
  const roadPts = [];
  for (const r of [...data.roads, ...data.paths]) {
    for (let i = 0; i + 1 < r.p.length; i++) {
      const [x1, z1] = r.p[i], [x2, z2] = r.p[i + 1], len = Math.hypot(x2 - x1, z2 - z1) || 1;
      for (let t = 0; t < len; t += 1.5) stamp(x1 + (x2 - x1) * t / len, z1 + (z2 - z1) * t / len, r.w / 2 + .5);
      if (r.k) for (let t = 0; t < len; t += 4)
        roadPts.push({ x: x1 + (x2 - x1) * t / len, z: z1 + (z2 - z1) * t / len, dx: (x2 - x1) / len, dz: (z2 - z1) / len, w: r.w });
    }
  }
  const onRoad = (x, z) => {
    const i = Math.floor((x + H) / RS), j = Math.floor((z + H) / RS);
    return i >= 0 && j >= 0 && i < RN && j < RN && mask[j * RN + i] === 1;
  };

  // ---- buildings: merged per 300 m chunk (frustum culling), concrete + glass batches ----
  const chunks = new Map();
  const tanks = [], mumties = [], tr = rng(99);
  data.buildings.forEach((b, i) => {
    const bb = bbox(b.p), ck = key(Math.floor(bb[0] / 300), Math.floor(bb[1] / 300));
    if (!chunks.has(ck)) chunks.set(ck, { walls: STYLES.map(geo), roof: geo() });
    const c = chunks.get(ck);
    addBuilding(c.walls, c.roof, b, rng(i + 1));
    insert(bb[0], bb[1], bb[2], bb[3], 'blds', { p: b.p, h: b.h, bb, i });
    for (let e = 0; e < b.p.length; e++) {
      const [x1, z1] = b.p[e], [x2, z2] = b.p[(e + 1) % b.p.length];
      insert(Math.min(x1, x2), Math.min(z1, z2), Math.max(x1, x2), Math.max(z1, z2), 'edges', { x1, z1, x2, z2 });
    }
    // rooftop clutter: black water tanks + stair rooms, the classic NCR skyline
    const [cx, cz] = centroid(b.p), area = (bb[2] - bb[0]) * (bb[3] - bb[1]);
    if (b.s !== 'g' && area > 40 && pointInPoly(cx, cz, b.p)) {
      if (tr() < .75) tanks.push(Matrix.Compose(new Vector3(1, 1, 1).scaleInPlace(.8 + tr() * .5), Quaternion.Identity(), new Vector3(cx + (tr() - .5) * 2, b.h, cz + (tr() - .5) * 2)));
      if (b.h > 9 && area > 120 && tr() < .7) mumties.push(Matrix.Compose(new Vector3(3 + tr() * 2, 2.6, 3 + tr() * 2), Quaternion.RotationYawPitchRoll(Math.atan2(b.p[1][0] - b.p[0][0], b.p[1][1] - b.p[0][1]), 0, 0), new Vector3(cx + 2.5, b.h + 1.3, cz)));
    }
  });
  for (const [k, c] of chunks) {
    c.walls.forEach((g, si) => g.idx.length && casters.push(toMesh(`bld${k}_${si}`, g, styleMats[si], scene)));
    casters.push(toMesh('roof' + k, worldUV(c.roof, 6), roofMat, scene));
  }
  const tank = MeshBuilder.CreateCylinder('tank', { diameter: 1.4, height: 1.5, tessellation: 8 }, scene);
  tank.position.y = .75; tank.bakeCurrentTransformIntoVertices(); tank.material = flatMat(scene, 'tankm', '#1c1c1c');
  casters.push(thin(tank, tanks));
  const mumty = MeshBuilder.CreateBox('mumty', { size: 1 }, scene);
  mumty.material = flatMat(scene, 'mumtym', '#d8d2c4');
  casters.push(thin(mumty, mumties));

  function buildingAt(x, z) {
    const c = cellAt(x, z);
    if (c) for (const b of c.blds)
      if (x >= b.bb[0] && x <= b.bb[2] && z >= b.bb[1] && z <= b.bb[3] && pointInPoly(x, z, b.p)) return b.h;
    return 0;
  }

  // push a circle out of walls/poles; returns resolved position
  function collide(x, z, r) {
    let hit = false;
    x = Math.max(-H, Math.min(H, x)); z = Math.max(-H, Math.min(H, z));
    for (let it = 0; it < 2; it++) {
      for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++)
        for (let cz = Math.floor((z - r) / CELL); cz <= Math.floor((z + r) / CELL); cz++) {
          const c = grid.get(key(cx, cz));
          if (!c) continue;
          for (const e of c.edges) {
            const ex = e.x2 - e.x1, ez = e.z2 - e.z1, l2 = ex * ex + ez * ez || 1;
            const t = Math.max(0, Math.min(1, ((x - e.x1) * ex + (z - e.z1) * ez) / l2));
            const dx = x - (e.x1 + ex * t), dz = z - (e.z1 + ez * t), d = Math.hypot(dx, dz);
            if (d < r && d > 1e-6) { x += dx / d * (r - d); z += dz / d * (r - d); hit = true; }
          }
          for (const t of c.circles) {
            const dx = x - t.x, dz = z - t.z, d = Math.hypot(dx, dz), m = r + t.r;
            if (d < m && d > 1e-6) { x += dx / d * (m - d); z += dz / d * (m - d); hit = true; }
          }
        }
    }
    return { x, z, hit };
  }

  // ---- elevated Blue Line metro: deck + piers + stations ----
  const metro = geo(), piers = [], DECK = 12;
  for (const line of data.metro) {
    for (let i = 0; i + 1 < line.length; i++) {
      const [x1, z1] = line[i], [x2, z2] = line[i + 1], len = Math.hypot(x2 - x1, z2 - z1);
      beam(metro, x1, z1, x2, z2, 6, DECK - 1.6, DECK, CONC);
      beam(metro, x1, z1, x2, z2, .3, DECK, DECK + 1, CONC.map(v => v * .95)); // parapet-ish rail divider
      for (let t = 0; t < len; t += 28) {
        const px = x1 + (x2 - x1) * t / len, pz = z1 + (z2 - z1) * t / len;
        if (piers.some(([qx, qz]) => Math.hypot(qx - px, qz - pz) < 14)) continue;
        piers.push([px, pz, Math.atan2(x2 - x1, z2 - z1)]);
        addCircle(px, pz, 1.1);
      }
    }
  }
  const signs = [];
  for (const st of data.stations) {
    // align the station box with the nearest viaduct segment
    let best = null, bd = Infinity;
    for (const line of data.metro) for (let i = 0; i + 1 < line.length; i++) {
      const d = Math.hypot(line[i][0] - st.c[0], line[i][1] - st.c[1]);
      if (d < bd) { bd = d; best = [line[i], line[i + 1]]; }
    }
    if (!best) continue;
    const dx = best[1][0] - best[0][0], dz = best[1][1] - best[0][1], l = Math.hypot(dx, dz) || 1, ux = dx / l, uz = dz / l;
    const [sx, sz] = st.c, L = 70;
    beam(metro, sx - ux * L, sz - uz * L, sx + ux * L, sz + uz * L, 22, DECK - 3, DECK + 4.5, [.82, .82, .8]);
    beam(metro, sx - ux * (L + 2), sz - uz * (L + 2), sx + ux * (L + 2), sz + uz * (L + 2), 24, DECK + 4.5, DECK + 5.3, [.35, .45, .7]); // blue roof
    for (const o of [-50, -25, 0, 25, 50]) for (const s of [-8, 8]) {
      const px = sx + ux * o - uz * s, pz = sz + uz * o + ux * s;
      piers.push([px, pz, Math.atan2(ux, uz)]); addCircle(px, pz, 1.1);
    }
    signs.push({ text: st.n.replace('Noida ', '') + ' Metro', x: sx - uz * 12.05, z: sz + ux * 12.05, nx: -uz, nz: ux, y: DECK + 1.5, w: 16 });
    signs.push({ text: st.n.replace('Noida ', '') + ' Metro', x: sx + uz * 12.05, z: sz - ux * 12.05, nx: uz, nz: -ux, y: DECK + 1.5, w: 16 });
  }
  casters.push(toMesh('metro', metro, mat, scene));
  const pier = MeshBuilder.CreateBox('pier', { width: 1.8, depth: 2.2, height: DECK - 1.6 }, scene);
  pier.position.y = (DECK - 1.6) / 2; pier.bakeCurrentTransformIntoVertices(); pier.material = flatMat(scene, 'pierm', '#bdbab3');
  casters.push(thin(pier, piers.map(([x, z, a]) => Matrix.Compose(Vector3.One(), Quaternion.RotationYawPitchRoll(a, 0, 0), new Vector3(x, 0, z)))));

  // ---- trees: in parks + lining the roads ----
  const trees = [];
  const freeSpot = (x, z, r) => Math.abs(x) < H && Math.abs(z) < H && !onRoad(x, z) && !buildingAt(x, z) && !collide(x, z, r).hit;
  const tryTree = (x, z) => { if (freeSpot(x, z, 1.2)) { trees.push([x, z, .8 + tr() * .6]); addCircle(x, z, .4); } };
  for (const p of data.green) {
    const bb = bbox(p), n = Math.min(150, (bb[2] - bb[0]) * (bb[3] - bb[1]) / 180);
    for (let i = 0; i < n; i++) {
      const x = bb[0] + tr() * (bb[2] - bb[0]), z = bb[1] + tr() * (bb[3] - bb[1]);
      if (pointInPoly(x, z, p)) tryTree(x, z);
    }
  }
  const lamps = [];
  for (const r of data.roads) {
    if (r.w < 6.5) continue;
    const step = r.w >= 9 ? 14 : 24, off = r.w / 2 + 3;
    for (let i = 0; i + 1 < r.p.length; i++) {
      const [x1, z1] = r.p[i], [x2, z2] = r.p[i + 1], len = Math.hypot(x2 - x1, z2 - z1) || 1;
      const ux = (x2 - x1) / len, uz = (z2 - z1) / len;
      for (let t = step / 2; t < len; t += step) for (const s of [1, -1])
        tryTree(x1 + ux * t - uz * off * s, z1 + uz * t + ux * off * s);
      if (r.w >= 9) for (let t = 10; t < len; t += 36) for (const s of [1, -1]) { // streetlights on the big roads
        const lx = x1 + ux * t - uz * (r.w / 2 + .7) * s, lz = z1 + uz * t + ux * (r.w / 2 + .7) * s;
        if (freeSpot(lx, lz, .3)) { lamps.push(Matrix.Compose(Vector3.One(), Quaternion.RotationYawPitchRoll(Math.atan2(uz * s, -ux * s), 0, 0), new Vector3(lx, 0, lz))); addCircle(lx, lz, .15); }
      }
    }
  }
  const trunk = MeshBuilder.CreateCylinder('trunk', { height: 2.4, diameterTop: .25, diameterBottom: .4, tessellation: 5 }, scene);
  trunk.position.y = 1.2; trunk.bakeCurrentTransformIntoVertices(); trunk.material = flatMat(scene, 'tm', '#6b4a2f');
  const crown = MeshBuilder.CreateIcoSphere('crown', { radius: 1.8, subdivisions: 1, flat: true }, scene);
  crown.scaling.y = 1.15; crown.position.y = 3.6; crown.bakeCurrentTransformIntoVertices(); crown.material = flatMat(scene, 'cm', '#3f7a34');
  const treeMats = trees.map(([x, z, s]) => Matrix.Compose(new Vector3(s, s, s), Quaternion.RotationYawPitchRoll(tr() * 6.3, 0, 0), new Vector3(x, 0, z)));
  casters.push(thin(trunk, treeMats), thin(crown, treeMats));
  const pole = Mesh.MergeMeshes([
    Object.assign(MeshBuilder.CreateCylinder('p', { height: 8, diameter: .18, tessellation: 6 }, scene), { position: new Vector3(0, 4, 0) }),
    Object.assign(MeshBuilder.CreateBox('a', { width: .1, height: .1, depth: 2 }, scene), { position: new Vector3(0, 7.9, 1) }),
    Object.assign(MeshBuilder.CreateBox('l', { width: .35, height: .12, depth: .7 }, scene), { position: new Vector3(0, 7.85, 1.9) }),
  ], true);
  pole.material = flatMat(scene, 'polem', '#8a8f94');
  casters.push(thin(pole, lamps));

  // ---- name boards on landmark/named buildings + metro stations (one texture atlas) ----
  for (const b of data.buildings) {
    if (!b.n || (b.h < 10 && !b.lm) || signs.length >= 120) continue;
    const [cx, cz] = centroid(b.p);
    let best = 0, e = null;
    for (let i = 0; i < b.p.length; i++) {
      const [x1, z1] = b.p[i], [x2, z2] = b.p[(i + 1) % b.p.length], len = Math.hypot(x2 - x1, z2 - z1);
      if (len > best) { best = len; e = [x1, z1, x2, z2, len]; }
    }
    const [x1, z1, x2, z2, len] = e;
    let nx = (z2 - z1) / len, nz = -(x2 - x1) / len;
    const mx = (x1 + x2) / 2, mz = (z1 + z2) / 2;
    if (nx * (mx - cx) + nz * (mz - cz) < 0) { nx = -nx; nz = -nz; }
    const w = Math.min(len * .85, 3 + b.n.length * .9, 24);
    signs.push({ text: b.n, x: mx + nx * .1, z: mz + nz * .1, nx, nz, y: b.h - w / 8 - .6, w });
  }
  if (signs.length) {
    const atlas = new DynamicTexture('signs', { width: 2048, height: 2048 }, scene, true), ctx = atlas.getContext();
    const sg = geo();
    signs.forEach((s, i) => {
      const col = i % 4, row = Math.floor(i / 4), px = col * 512, py = row * 64;
      ctx.fillStyle = '#12233d'; ctx.fillRect(px, py, 512, 64);
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      let size = 44; do { ctx.font = `bold ${size}px Segoe UI, sans-serif`; size -= 2; } while (ctx.measureText(s.text).width > 490 && size > 12);
      ctx.fillText(s.text, px + 256, py + 33);
      const rx = -s.nz, rz = s.nx, hw = s.w / 2, hgt = s.w / 8; // viewer's right when facing the wall
      const u0 = col / 4, u1 = (col + 1) / 4, vTop = 1 - row / 32, vBot = 1 - (row + 1) / 32;
      quad(sg, [s.x - rx * hw, s.y, s.z - rz * hw], [s.x + rx * hw, s.y, s.z + rz * hw], [s.x + rx * hw, s.y + hgt, s.z + rz * hw], [s.x - rx * hw, s.y + hgt, s.z - rz * hw],
        [1, 1, 1], [u0, vBot, u1, vBot, u1, vTop, u0, vTop]);
    });
    atlas.update();
    const sm = new StandardMaterial('signm', scene);
    sm.emissiveTexture = atlas; sm.diffuseColor = Color3.Black(); sm.disableLighting = true; sm.backFaceCulling = false;
    toMesh('signs', sg, sm, scene);
  }

  // ---- road graph for traffic + pedestrians ----
  const nodes = new Map();
  let pruned = 0;
  const node = ([x, z]) => {
    const k = x + ',' + z;
    if (!nodes.has(k)) nodes.set(k, { x, z, out: [], walk: [] });
    return nodes.get(k);
  };
  for (const r of data.roads) {
    const drive = TRAFFIC_KINDS.has(r.k);
    for (let i = 0; i + 1 < r.p.length; i++) {
      const a = node(r.p[i]), b = node(r.p[i + 1]);
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < .01) continue;
      let blocked = false; // a building footprint sits on this stretch (covered driveways etc.): AI must not route through it
      for (let t = 0; t <= len && !blocked; t += 2) blocked = collide(a.x + (b.x - a.x) * t / len, a.z + (b.z - a.z) * t / len, 1.0).hit;
      if (blocked) { pruned++; continue; }
      const mk = (f, t) => ({ a: f, b: t, len, dx: (t.x - f.x) / len, dz: (t.z - f.z) / len, w: r.w, oneway: !!r.o });
      const ab = mk(a, b), ba = mk(b, a);
      if (drive) { a.out.push(ab); if (!r.o) b.out.push(ba); }
      a.walk.push(ab); b.walk.push(ba);
    }
  }
  // mark the biggest connected road network; AI only targets nodes on it (skips sealed-off campus lanes)
  let best = null;
  for (const n of nodes.values()) {
    if (n.comp) continue;
    const comp = { size: 0 }, stack = [n];
    n.comp = comp;
    while (stack.length) { const m = stack.pop(); comp.size++; for (const e of m.walk) if (!e.b.comp) { e.b.comp = comp; stack.push(e.b); } }
    if (!best || comp.size > best.size) best = comp;
  }
  for (const n of nodes.values()) n.main = n.comp === best;
  const driveEdges = [...nodes.values()].flatMap(n => n.out);
  console.log(`road graph: ${nodes.size} nodes, ${driveEdges.length} drive edges, ${pruned} blocked segments skipped`);
  const walkEdges = [...nodes.values()].flatMap(n => n.walk).filter(e => e.w >= 6.5);

  function nearestRoad(x, z, minW = 0, maxW = 99) {
    let best = null, bd = Infinity;
    for (const p of roadPts) {
      if (p.w < minW || p.w > maxW) continue;
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }
  // a named place -> nearest drivable road point beside it
  function place(name) {
    const p = data.places.find(q => q.n.toLowerCase().includes(name.toLowerCase()));
    if (!p) console.warn('place not found:', name);
    const r = p ? nearestRoad(p.c[0], p.c[1], 4.5) : roadPts[Math.floor(Math.random() * roadPts.length)];
    return { x: r.x, z: r.z, name: p ? p.n : name };
  }

  return { casters, data, collide, buildingAt, onRoad, nearestRoad, place, roadPts, driveEdges, walkEdges, nodes: [...nodes.values()] };
}
