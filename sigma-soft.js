// Lets Ava's dress and hair move while a Blender motion plays.
//
// Blender's own cloth solver is too slow to run live, so the browser moves the loose
// parts itself, from particles spread over the mesh, as fine on the skirt as Blender's
// cloth of the dress (about 1.4 cm apart). The skirt is cloth: its threads
// keep the lengths the dress was sewn with, it hangs under gravity, a gentle air moves
// it, it rests on her lap and the seat, and where it gathers it folds. Where the dress
// is held comes from the cloth anchors authored in the Blender file. The blouse and
// the hair only lag and ripple around where the rig puts them.
const STEP = 1 / 60;
const LINKS = 4;            // particles that move each vertex
const BONES = 4;
const GRAVITY = 9.81;

const PARTS = {
  dress: {
    cell: 0.022, fine: 0.014, hertz: 1.15, damping: 1.6, sag: 0.34, air: 0.75, reach: 0.09, iterations: 4, stiff: 1,
    skin: 0.004,            // The blouse and sleeves never nearer the skin they cover than this.
    // How the skirt behaves as cloth.
    cloth: {
      // Many small steps keep the threads taut, so the skirt hangs like cotton, not rubber.
      substeps: 6, iterations: 1,
      drag: 3,              // how quickly the air stills it, per second
      air: 0.35,            // sideways pull of the air, as a share of gravity
      // Share, seconds and phase of the slow waves of the air across and along her. The
      // quicker gusts are weak: Blender's cloth hardly followed them.
      waves: [[[0.6, 3.7, 0.0], [0.15, 2.3, 1.1]], [[0.6, 4.9, 2.0], [0.15, 2.9, 0.4]]],
      rise: 3,              // seconds the air takes to rise at the start
      compress: 1,          // threads keep their length both ways, so gathered cloth folds
      bend: 0.01,           // and folds easily
      slack: 1.03,          // how far cloth may stretch from where it is held
      lap: 0.05,            // light hold where it lies on her thighs, so it does not slide off
      friction: 0.8,        // of her skin and the seat
      clearance: 0.012,     // and never nearer her skin than the dress sits on it, up to this,
      least: 0.005,         // and its lowest vertex never nearer than this.
      rest: 0.009,          // Where the rig holds it away from her, as over her lap, it falls and lies this near.
      reach: 0.6,           // never further than this from where the rig puts it
      settle: 2.5,          // seconds it hangs before the motion starts
    },
  },
  hair: { cell: 0.022, hertz: 0.85, damping: 1.1, sag: 0.02, air: 0.55, reach: 0.08, iterations: 3, stiff: 0 },
};
// Bones the hair must stay outside of, as [from, to] joint names. The dress rests on
// her skin itself.
const BODY = {
  hair: [['DEF-spine.004', 'DEF-spine.006'], ['DEF-shoulder.L', 'DEF-upper_arm.L'], ['DEF-shoulder.R', 'DEF-upper_arm.R'],
    ['DEF-upper_arm.L', 'DEF-forearm.L'], ['DEF-upper_arm.R', 'DEF-forearm.R'], ['DEF-spine.002', 'DEF-spine.004']],
};
// Her thighs, from hip to knee, which the skirt lies on and the seat is under.
const THIGHS = ['L', 'R'].map((s) => [`DEF-thigh.${s}`, `DEF-shin.${s}`]);

// Which part of her a bone moves: her trunk and head (0), an arm (1, 2) or a leg (3, 4). The
// blouse and sleeves rest on the skin of the part they cover only: where her arm passes into
// her chest, a sleeve kept off her chest would go into her arm.
function limbOf(name) {
  const right = /\.R(\.\d+)?$/.test(name) ? 1 : 0;
  if (/shoulder|upper_arm|forearm|hand|palm|thumb|f_index|f_middle|f_ring|f_pinky/.test(name)) return 1 + right;
  if (/thigh|shin|foot|toe/.test(name)) return 3 + right;
  return 0;
}

// Math.hypot is several times slower.
const len3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

function decode(text, Type) {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  return new Type(bytes.buffer);
}

class Grid {
  constructor(size) { this.size = size; this.cells = new Map(); }
  key(x, y, z) {
    const s = this.size;
    return `${Math.floor(x / s)},${Math.floor(y / s)},${Math.floor(z / s)}`;
  }
  near(x, y, z, visit) {
    const s = this.size;
    const cx = Math.floor(x / s), cy = Math.floor(y / s), cz = Math.floor(z / s);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const found = this.cells.get(`${cx + i},${cy + j},${cz + k}`);
      if (found !== undefined) visit(found);
    }
  }
}

// How loose each rest position of the dress is. `ripple` is 0 (moves with the body)
// to 1 for cloth that only lags behind the rig; `cloth` is how free the skirt's cloth
// is to hang, 0 where the anchors hold it and below the waist only.
function dressLooseness(dress) {
  const points = decode(dress.points, Int16Array);
  const held = decode(dress.held, Uint8Array);
  const grid = new Grid(0.05), fine = new Grid(0.02), wide = new Grid(0.05);
  const add = (cells, key, value) => {
    if (!cells.has(key)) cells.set(key, { sum: 0, count: 0 });
    const cell = cells.get(key);
    cell.sum += value;
    cell.count += 1;
  };
  held.forEach((value, i) => {
    const [x, y, z] = [0, 1, 2].map((axis) => points[i * 3 + axis] * dress.point_scale);
    add(grid.cells, grid.key(x, y, z), 1 - value / 255);
    add(fine.cells, fine.key(x, y, z), value / 255);
    add(wide.cells, wide.key(x, y, z), value / 255);
  });
  let low = Infinity, waist = -Infinity;
  held.forEach((value, i) => {
    const y = points[i * 3 + 1] * dress.point_scale;
    low = Math.min(low, y);
    if (value < 26 && Math.abs(points[i * 3] * dress.point_scale) < 0.2) waist = Math.max(waist, y);
  });
  waist = Math.min(waist, low + 0.55);
  const average = (cells, x, y, z) => {
    let sum = 0, count = 0;
    cells.near(x, y, z, (cell) => { sum += cell.sum; count += cell.count; });
    return count ? sum / count : null;
  };
  const how = (x, y, z) => {
    const free = average(grid, x, y, z) ?? 0;
    // The skirt loosens toward its hem; sleeves and blouse only ripple.
    const skirt = Math.abs(x) < 0.3 ? smooth((waist - y) / (waist - low)) : 0;
    // The nearest anchors say how firmly it is held; where they are sparse, the
    // anchors around it.
    const hold = average(fine, x, y, z) ?? average(wide, x, y, z) ?? 1;
    const cloth = Math.abs(x) < 0.3 && y < waist ? 1 - smooth((hold - 0.3) / 0.5) : 0;
    return { ripple: free * Math.max(0.12, skirt), cloth: cloth < 0.05 ? 0 : cloth };
  };
  // The skirt is cloth as fine as Blender's; the belt below the waist rests on her skin.
  how.skirt = (x, y) => Math.abs(x) < 0.3 && y < waist;
  how.lower = (x, y) => y < waist + 0.03;
  return how;
}

function hairLooseness(joints) {
  const head = joints.get('DEF-spine.006');
  return (x, y, z) => {
    if (!head) return { ripple: 0, cloth: 0 };
    // Hair hugs the skull and frees up with distance and below the ears.
    const away = len3(x - head.x, y - (head.y + 0.09), z - head.z);
    return { ripple: smooth((away - 0.10) / 0.05) * Math.max(smooth((away - 0.12) / 0.10), smooth((head.y + 0.12 - y) / 0.17)), cloth: 0 };
  };
}

// Distance vector from a body segment's axis to a point, and how far along it is.
function fromAxis(a, b, x, y, z, out) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy + (z - a.z) * dz) / (dx * dx + dy * dy + dz * dz || 1)));
  out.x = x - a.x - dx * t; out.y = y - a.y - dy * t; out.z = z - a.z - dz * t; out.t = t;
  return len3(out.x, out.y, out.z);
}

// The rotation that best carries a particle's neighbourhood from where the rig puts it
// to where it is (after Müller et al., 2016), warm-started from the last one.
function bestTurn(a, q, at) {
  let x = q[at], y = q[at + 1], z = q[at + 2], w = q[at + 3];
  for (let round = 0; round < 2; round++) {
    const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - w * z), r02 = 2 * (x * z + w * y);
    const r10 = 2 * (x * y + w * z), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - w * x);
    const r20 = 2 * (x * z - w * y), r21 = 2 * (y * z + w * x), r22 = 1 - 2 * (x * x + y * y);
    // Sum over columns of R × A, over the sum of their dot products.
    const ox = (r10 * a[6] - r20 * a[3]) + (r11 * a[7] - r21 * a[4]) + (r12 * a[8] - r22 * a[5]);
    const oy = (r20 * a[0] - r00 * a[6]) + (r21 * a[1] - r01 * a[7]) + (r22 * a[2] - r02 * a[8]);
    const oz = (r00 * a[3] - r10 * a[0]) + (r01 * a[4] - r11 * a[1]) + (r02 * a[5] - r12 * a[2]);
    const dot = Math.abs(r00 * a[0] + r10 * a[3] + r20 * a[6] + r01 * a[1] + r11 * a[4] + r21 * a[7]
      + r02 * a[2] + r12 * a[5] + r22 * a[8]) + 1e-12;
    const ax = ox / dot, ay = oy / dot, az = oz / dot;
    const angle = len3(ax, ay, az);
    if (angle < 1e-7) break;
    const s = Math.sin(angle / 2) / angle, c = Math.cos(angle / 2);
    const px = ax * s, py = ay * s, pz = az * s;
    [x, y, z, w] = [c * x + w * px + py * z - pz * y, c * y + w * py + pz * x - px * z,
      c * z + w * pz + px * y - py * x, c * w - px * x - py * y - pz * z];
    const n = Math.hypot(x, y, z, w) || 1;
    x /= n; y /= n; z /= n; w /= n;
  }
  q[at] = x; q[at + 1] = y; q[at + 2] = z; q[at + 3] = w;
}

export function createSoftParts(THREE, rig, meshes, motion) {
  const parts = [];
  const restore = [];
  const skeleton = meshes[0].skeleton;
  const joints = new Map();
  skeleton.bones.forEach((bone, i) => {
    joints.set(bone.userData?.name || bone.name,
      new THREE.Vector3().setFromMatrixPosition(skeleton.boneInverses[i].clone().invert()));
  });
  const boneNamed = (name) => skeleton.bones.findIndex((bone) => (bone.userData?.name || bone.name) === name);
  const limbs = Uint8Array.from(skeleton.bones, (bone) => limbOf(bone.userData?.name || bone.name));
  const nameOf = (mesh) => {
    const names = [];
    for (let node = mesh; node && node !== rig; node = node.parent) names.push(node.userData?.name || node.name || '');
    return names.join('/');
  };
  const groups = {
    dress: motion.dress ? meshes.filter((mesh) => nameOf(mesh).replace(/[^a-z]/gi, '').toLowerCase().includes(
      motion.dress.object.replace(/[^a-z]/gi, '').toLowerCase())) : [],
    hair: meshes.filter((mesh) => /hair_?mesh/i.test(nameOf(mesh))),
  };
  const others = meshes.filter((mesh) => !groups.dress.includes(mesh) && !groups.hair.includes(mesh));

  // Her skin as points, each with the way it faces, for the dress to rest on. Thin
  // parts keep their two sides apart by sorting points by the way they face.
  function sampleSkin(spacing) {
    const cells = new Map();
    const point = new THREE.Vector3(), normal = new THREE.Vector3(), turn = new THREE.Matrix3();
    for (const [piece, mesh] of others.entries()) {
      const { position, normal: normals, skinIndex, skinWeight } = mesh.geometry.attributes;
      if (!normals || !skinIndex || !skinWeight) continue;
      const joint = mesh.skeleton.bones.map((bone) => skeleton.bones.indexOf(bone));
      turn.getNormalMatrix(mesh.bindMatrix);
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix);
        normal.fromBufferAttribute(normals, i).applyMatrix3(turn).normalize();
        const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
        const facing = ax >= ay && ax >= az ? (normal.x > 0 ? 0 : 1) : ay >= az ? (normal.y > 0 ? 2 : 3) : (normal.z > 0 ? 4 : 5);
        const key = `${piece},${Math.floor(point.x / spacing)},${Math.floor(point.y / spacing)},${Math.floor(point.z / spacing)},${facing}`;
        let cell = cells.get(key);
        if (!cell) cells.set(key, cell = { piece, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, count: 0, bones: new Map() });
        cell.x += point.x; cell.y += point.y; cell.z += point.z;
        cell.nx += normal.x; cell.ny += normal.y; cell.nz += normal.z; cell.count += 1;
        for (let k = 0; k < 4; k++) {
          const weight = skinWeight.getComponent(i, k), bone = joint[skinIndex.getComponent(i, k)];
          if (weight > 0 && bone >= 0) cell.bones.set(bone, (cell.bones.get(bone) || 0) + weight);
        }
      }
    }
    const list = [...cells.values()].filter((cell) => cell.bones.size);
    const count = list.length;
    const rest = new Float32Array(count * 3), facing = new Float32Array(count * 3);
    const boneIndex = new Uint16Array(count * BONES), boneWeight = new Float32Array(count * BONES);
    const pieces = Uint16Array.from(list, (cell) => cell.piece);
    list.forEach((cell, i) => {
      rest.set([cell.x / cell.count, cell.y / cell.count, cell.z / cell.count], i * 3);
      const size = len3(cell.nx, cell.ny, cell.nz) || 1;
      facing.set([cell.nx / size, cell.ny / size, cell.nz / size], i * 3);
      const best = [...cell.bones].sort((a, b) => b[1] - a[1]).slice(0, BONES);
      const total = best.reduce((sum, [, weight]) => sum + weight, 0) || 1;
      best.forEach(([bone, weight], k) => { boneIndex[i * BONES + k] = bone; boneWeight[i * BONES + k] = weight / total; });
    });
    // Smooth the way the skin faces over its neighbours, so cloth slides over it evenly.
    const near = new Grid(spacing * 2), smoothed = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const key = near.key(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]);
      if (!near.cells.has(key)) near.cells.set(key, []);
      near.cells.get(key).push(i);
    }
    for (let i = 0; i < count; i++) {
      let x = 0, y = 0, z = 0;
      near.near(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2], (list) => {
        for (const j of list) {
          const d = len3(rest[j * 3] - rest[i * 3], rest[j * 3 + 1] - rest[i * 3 + 1], rest[j * 3 + 2] - rest[i * 3 + 2]);
          const same = facing[j * 3] * facing[i * 3] + facing[j * 3 + 1] * facing[i * 3 + 1] + facing[j * 3 + 2] * facing[i * 3 + 2];
          if (d > spacing * 2 || same < 0.5 || pieces[j] !== pieces[i]) continue;
          const w = 1 - d / (spacing * 2);
          x += facing[j * 3] * w; y += facing[j * 3 + 1] * w; z += facing[j * 3 + 2] * w;
        }
      });
      const size = len3(x, y, z) || 1;
      smoothed.set([x / size, y / size, z / size], i * 3);
    }
    facing.set(smoothed);
    const table = 1 << 14;
    const limb = Uint8Array.from({ length: count }, (_, i) => limbs[boneIndex[i * BONES]]);
    return { count, rest, facing, pieces, boneIndex, boneWeight, limb, table, size: 0.03,
      place: new Float32Array(count * 3), normal: new Float32Array(count * 3), before: new Float32Array(count * 3),
      starts: new Uint32Array(table + 1), order: new Uint32Array(count), hashes: new Uint32Array(count) };
  }
  let skin = null;
  let matrices = null;
  const found = [-1, -1];

  // How far each particle's lowest vertex lies below it, toward her skin, at rest:
  // the dress's lining and its folded belt are thicker than one surface.
  function depthBelow(members, owners, rest, count) {
    matrices = new Float32Array(skeleton.bones.length * 16);
    for (let b = 0; b < skeleton.bones.length; b++) matrices.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], b * 16);
    poseSkin();
    const below = new Float32Array(count), centre = new Float32Array(count).fill(NaN);
    for (let i = 0; i < count; i++) {
      const [near] = nearestSkin(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]);
      if (near >= 0) centre[i] = heightOver(near, rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]);
    }
    const point = new THREE.Vector3();
    members.forEach((mesh, m) => {
      const position = mesh.geometry.attributes.position;
      for (let v = 0; v < position.count; v++) {
        const i = owners[m][v];
        if (Number.isNaN(centre[i])) continue;
        point.fromBufferAttribute(position, v).applyMatrix4(mesh.bindMatrix);
        const [near] = nearestSkin(point.x, point.y, point.z);
        if (near < 0) continue;
        below[i] = Math.max(below[i], Math.min(0.03, centre[i] - heightOver(near, point.x, point.y, point.z)));
      }
    });
    matrices = null;
    return below;
  }

  function build(kind, members) {
    const settings = PARTS[kind];
    const looseness = kind === 'dress' ? dressLooseness(motion.dress) : hairLooseness(joints);
    const grid = new Grid(settings.cell), fine = new Grid(settings.fine || settings.cell);
    const seeds = [];
    const point = new THREE.Vector3();
    const owners = [];
    for (const mesh of members) {
      const position = mesh.geometry.attributes.position;
      const { skinIndex, skinWeight } = mesh.geometry.attributes;
      const own = new Int32Array(position.count);
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix);
        const key = looseness.skirt?.(point.x, point.y) ? `f${fine.key(point.x, point.y, point.z)}` : grid.key(point.x, point.y, point.z);
        let index = grid.cells.get(key);
        if (index === undefined) {
          index = seeds.length;
          grid.cells.set(key, index);
          seeds.push({ x: 0, y: 0, z: 0, count: 0, bones: new Map(), size: key[0] === 'f' ? fine.size : grid.size });
        }
        const seed = seeds[index];
        seed.x += point.x; seed.y += point.y; seed.z += point.z; seed.count += 1;
        for (let k = 0; k < 4; k++) {
          const weight = skinWeight.getComponent(i, k);
          if (weight > 0) {
            const joint = skinIndex.getComponent(i, k);
            seed.bones.set(joint, (seed.bones.get(joint) || 0) + weight);
          }
        }
        own[i] = index;
      }
      owners.push(own);
    }
    const count = seeds.length;
    const rest = new Float32Array(count * 3), loose = new Float32Array(count), cloth = new Float32Array(count), lower = new Uint8Array(count);
    const size = Float32Array.from(seeds, (seed) => seed.size);
    const boneIndex = new Uint16Array(count * BONES), boneWeight = new Float32Array(count * BONES);
    seeds.forEach((seed, i) => {
      rest.set([seed.x / seed.count, seed.y / seed.count, seed.z / seed.count], i * 3);
      const how = looseness(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]);
      cloth[i] = how.cloth;
      lower[i] = looseness.lower ? looseness.lower(rest[i * 3], rest[i * 3 + 1]) : 0;
      loose[i] = how.cloth || how.ripple;
      const best = [...seed.bones].sort((a, b) => b[1] - a[1]).slice(0, BONES);
      const total = best.reduce((sum, [, weight]) => sum + weight, 0) || 1;
      best.forEach(([joint, weight], k) => { boneIndex[i * BONES + k] = joint; boneWeight[i * BONES + k] = weight / total; });
    });
    // Threads between neighbouring particles, from the mesh's own triangles.
    const seen = new Set();
    const edges = [];
    members.forEach((mesh, m) => {
      const own = owners[m];
      const index = mesh.geometry.index;
      const total = index ? index.count : own.length;
      const at = (i) => own[index ? index.getX(i) : i];
      for (let i = 0; i + 2 < total; i += 3) {
        const corner = [at(i), at(i + 1), at(i + 2)];
        for (let k = 0; k < 3; k++) {
          const a = Math.min(corner[k], corner[(k + 1) % 3]), b = Math.max(corner[k], corner[(k + 1) % 3]);
          if (a === b || (loose[a] < 0.01 && loose[b] < 0.01)) continue;
          const key = a * count + b;
          if (!seen.has(key)) { seen.add(key); edges.push(a, b); }
        }
      }
    });
    const links = new Uint16Array(count);
    for (const i of edges) links[i] += 1;
    // Held particles the cloth hangs from, which move smoothly through each step.
    const hangers = new Set();
    for (let e = 0; e < edges.length; e += 2) {
      const [a, b] = [edges[e], edges[e + 1]];
      if (cloth[a] && !cloth[b] && loose[b] < 0.01) hangers.add(b);
      if (cloth[b] && !cloth[a] && loose[a] < 0.01) hangers.add(a);
    }
    // Each particle's neighbours, to tell how its patch of cloth has turned.
    const first = new Uint32Array(count + 1);
    for (let i = 0; i < count; i++) first[i + 1] = first[i] + links[i];
    const neighbours = new Uint32Array(edges.length), filled = first.slice(0, count);
    for (let e = 0; e < edges.length; e += 2) {
      neighbours[filled[edges[e]]++] = edges[e + 1];
      neighbours[filled[edges[e + 1]]++] = edges[e];
    }
    const lengthOf = (a, b) => len3(rest[a * 3] - rest[b * 3], rest[a * 3 + 1] - rest[b * 3 + 1], rest[a * 3 + 2] - rest[b * 3 + 2]);
    // The cloth's own threads, with the length they were sewn with, and the
    // longer reach across a particle that keeps the cloth from creasing sharply.
    const threads = [], bends = [];
    if (cloth.some((c) => c > 0)) {
      for (let e = 0; e < edges.length; e += 2) {
        const a = edges[e], b = edges[e + 1];
        if (cloth[a] || cloth[b]) threads.push(a, b);
      }
      const across = new Set();
      for (let b = 0; b < count; b++) {
        for (let i = first[b]; i < first[b + 1]; i++) for (let j = i + 1; j < first[b + 1]; j++) {
          const a = neighbours[i], c = neighbours[j];
          if (!cloth[a] && !cloth[c]) continue;
          const ux = rest[a * 3] - rest[b * 3], uy = rest[a * 3 + 1] - rest[b * 3 + 1], uz = rest[a * 3 + 2] - rest[b * 3 + 2];
          const vx = rest[c * 3] - rest[b * 3], vy = rest[c * 3 + 1] - rest[b * 3 + 1], vz = rest[c * 3 + 2] - rest[b * 3 + 2];
          // Only pairs nearly opposite each other bend the cloth.
          if ((ux * vx + uy * vy + uz * vz) > -0.7 * len3(ux, uy, uz) * len3(vx, vy, vz)) continue;
          const key = Math.min(a, c) * count + Math.max(a, c);
          if (!across.has(key)) { across.add(key); bends.push(a, c); }
        }
      }
    }
    const threadLength = Float32Array.from({ length: threads.length / 2 }, (_, e) => lengthOf(threads[e * 2], threads[e * 2 + 1]));
    // Cloth cannot hang further from where it is held than the length of cloth
    // between: each particle is tethered to its nearest held particle by that length.
    const tether = new Int32Array(count).fill(-1), tetherLength = new Float32Array(count).fill(Infinity);
    if (threads.length) {
      const queue = [];
      const push = (i, d, from) => {
        if (d >= tetherLength[i]) return;
        tetherLength[i] = d; tether[i] = from;
        queue.push([d, i]);
        for (let k = queue.length - 1; k > 0;) {
          const up = (k - 1) >> 1;
          if (queue[up][0] <= queue[k][0]) break;
          [queue[up], queue[k]] = [queue[k], queue[up]]; k = up;
        }
      };
      const pop = () => {
        const top = queue[0], end = queue.pop();
        if (queue.length) {
          queue[0] = end;
          for (let k = 0; ;) {
            const l = 2 * k + 1, r = l + 1;
            let least = k;
            if (l < queue.length && queue[l][0] < queue[least][0]) least = l;
            if (r < queue.length && queue[r][0] < queue[least][0]) least = r;
            if (least === k) break;
            [queue[least], queue[k]] = [queue[k], queue[least]]; k = least;
          }
        }
        return top;
      };
      for (let i = 0; i < count; i++) if (!cloth[i] && links[i]) push(i, 0, i);
      while (queue.length) {
        const [d, i] = pop();
        if (d > tetherLength[i]) continue;
        for (let n = first[i]; n < first[i + 1]; n++) {
          const j = neighbours[n];
          if (cloth[j]) push(j, d + lengthOf(i, j), tether[i]);
        }
      }
      for (let i = 0; i < count; i++) if (!cloth[i]) { tether[i] = -1; tetherLength[i] = Infinity; }
    }
    const bendLength = Float32Array.from({ length: bends.length / 2 }, (_, e) => lengthOf(bends[e * 2], bends[e * 2 + 1]));
    // Each vertex follows its nearest particles.
    // How far each particle is from where the rig puts it, then where the rig puts it.
    const width = 128, height = Math.ceil(count / width);
    const texels = new Float32Array(width * height * 2 * 4);
    const texture = new THREE.DataTexture(texels, width, height * 2, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;
    const turning = threads.length > 0;
    const turns = new Float32Array(width * height * 4);
    for (let i = 3; i < turns.length; i += 4) turns[i] = 1;
    const turnTexture = new THREE.DataTexture(turns, width, height, THREE.RGBAFormat, THREE.FloatType);
    turnTexture.needsUpdate = true;
    members.forEach((mesh, m) => {
      const own = owners[m];
      const position = mesh.geometry.attributes.position;
      const softLinks = new Float32Array(position.count * LINKS), weights = new Float32Array(position.count * LINKS);
      const aside = new Float32Array(position.count * 3), free = new Float32Array(position.count);
      const unbind = mesh.bindMatrix.clone().invert();
      const near = [], centre = new THREE.Vector3();
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix);
        near.length = 0;
        // Only its own particle and those joined to it through the cloth, so a vertex
        // never follows another piece that merely lay close by.
        const reach = (p) => {
          const d = len3(rest[p * 3] - point.x, rest[p * 3 + 1] - point.y, rest[p * 3 + 2] - point.z);
          const w = Math.max(0, 1 - d / (size[own[i]] * 1.6)) ** 2;
          if (w > 0 || p === own[i]) near.push([p, Math.max(w, 1e-4)]);
        };
        reach(own[i]);
        for (let n = first[own[i]]; n < first[own[i] + 1]; n++) reach(neighbours[n]);
        near.sort((a, b) => b[1] - a[1]);
        const total = near.slice(0, LINKS).reduce((sum, [, w]) => sum + w, 0) || 1;
        centre.set(0, 0, 0);
        for (let k = 0; k < LINKS && k < near.length; k++) {
          softLinks[i * LINKS + k] = near[k][0];
          weights[i * LINKS + k] = near[k][1] / total;
          centre.x += rest[near[k][0] * 3] * near[k][1] / total;
          centre.y += rest[near[k][0] * 3 + 1] * near[k][1] / total;
          centre.z += rest[near[k][0] * 3 + 2] * near[k][1] / total;
          if (cloth[near[k][0]] > 0) free[i] += near[k][1] / total;
        }
        // Where the vertex sits beside its particles, so it turns with them: the
        // dress's two layers stay apart where the cloth swings round.
        if (near.length) centre.applyMatrix4(unbind);
        else centre.fromBufferAttribute(position, i);
        aside[i * 3] = position.getX(i) - centre.x;
        aside[i * 3 + 1] = position.getY(i) - centre.y;
        aside[i * 3 + 2] = position.getZ(i) - centre.z;
      }
      mesh.geometry.setAttribute('softLink', new THREE.BufferAttribute(softLinks, LINKS));
      mesh.geometry.setAttribute('softWeight', new THREE.BufferAttribute(weights, LINKS));
      if (turning) {
        mesh.geometry.setAttribute('softAside', new THREE.BufferAttribute(aside, 3));
        mesh.geometry.setAttribute('softFree', new THREE.BufferAttribute(free, 1));
      }
      const toMesh = { value: new THREE.Matrix3() }, toWorld = { value: new THREE.Matrix3() }, fromWorld = { value: new THREE.Matrix4() };
      const original = mesh.material;
      const sample = `ivec2(int(mod(i, ${width}.0)), int(floor(i / ${width}.0)))`;
      const soften = (material) => {
        const soft = material.clone();
        soft.onBeforeCompile = (shader) => {
          shader.uniforms.softOffsets = { value: texture };
          shader.uniforms.softTurns = { value: turnTexture };
          shader.uniforms.softToMesh = toMesh;
          shader.uniforms.softToWorld = toWorld;
          shader.uniforms.softFromWorld = fromWorld;
          const offset = `softToMesh * (softWeight.x * softAt(softLink.x) + softWeight.y * softAt(softLink.y)
  + softWeight.z * softAt(softLink.z) + softWeight.w * softAt(softLink.w))`;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>
attribute vec4 softLink;
attribute vec4 softWeight;
uniform sampler2D softOffsets;
uniform mat3 softToMesh;
vec3 softAt(float i) {
  return texelFetch(softOffsets, ${sample}, 0).xyz;
}${turning ? `
attribute vec3 softAside;
uniform sampler2D softTurns;
uniform mat3 softToWorld;
uniform mat4 softFromWorld;
attribute float softFree;
vec3 softGoalAt(float i) {
  return texelFetch(softOffsets, ivec2(int(mod(i, ${width}.0)), int(floor(i / ${width}.0)) + ${height}), 0).xyz;
}
vec4 softTurnOf(float i, vec4 near) {
  vec4 q = texelFetch(softTurns, ${sample}, 0);
  return dot(q, near) < 0.0 ? -q : q;
}
// How the cloth around this vertex has turned, in the mesh's own frame.
vec4 softTurn() {
  vec4 q = texelFetch(softTurns, ivec2(int(mod(softLink.x, ${width}.0)), int(floor(softLink.x / ${width}.0))), 0);
  vec4 sum = softWeight.x * q + softWeight.y * softTurnOf(softLink.y, q)
    + softWeight.z * softTurnOf(softLink.z, q) + softWeight.w * softTurnOf(softLink.w, q);
  return sum / max(length(sum), 1e-6);
}
vec3 softRotate(vec4 q, vec3 v) {
  vec3 w = softToWorld * v;
  return softToMesh * (w + 2.0 * cross(q.xyz, cross(q.xyz, w) + q.w * w));
}` : ''}`)
            .replace('#include <skinnormal_vertex>', turning ? `#include <skinnormal_vertex>
objectNormal = softRotate(softTurn(), objectNormal);` : '#include <skinnormal_vertex>')
            .replace('#include <skinning_vertex>', turning ? `#include <skinning_vertex>
{
  mat3 softSkin = mat3(bindMatrixInverse) * mat3(skinWeight.x * boneMatX + skinWeight.y * boneMatY
    + skinWeight.z * boneMatZ + skinWeight.w * boneMatW) * mat3(bindMatrix);
  vec3 softBeside = softSkin * softAside;
  vec3 softMoved = ${offset};
  vec3 softTurned = softRotate(softTurn(), softBeside);
  vec3 softGoal = (softFromWorld * vec4(softWeight.x * softGoalAt(softLink.x) + softWeight.y * softGoalAt(softLink.y)
    + softWeight.z * softGoalAt(softLink.z) + softWeight.w * softGoalAt(softLink.w), 1.0)).xyz;
  // Held dress keeps its own skinning; free cloth goes where its particles are.
  transformed = mix(transformed + softMoved + softTurned - softBeside, softGoal + softMoved + softTurned, softFree);
}` : `#include <skinning_vertex>
transformed += ${offset};`);
        };
        soft.customProgramCacheKey = () => `remas-soft-parts-${turning ? 'cloth' : 'ripple'}`;
        return soft;
      };
      mesh.material = Array.isArray(original) ? original.map(soften) : soften(original);
      restore.push(() => {
        for (const material of [mesh.material].flat()) material.dispose();
        mesh.material = original;
        for (const name of ['softLink', 'softWeight', 'softAside', 'softFree']) mesh.geometry.deleteAttribute(name);
      });
      members.toMesh = (members.toMesh || []).concat({ mesh, toMesh, toWorld, fromWorld });
    });
    restore.push(() => { texture.dispose(); turnTexture.dispose(); });
    const body = (BODY[kind] || []).filter((pair) => pair.every((name) => boneNamed(name) >= 0)).map((pair) => pair.map(boneNamed));
    const thighs = THIGHS.filter((pair) => pair.every((name) => boneNamed(name) >= 0)).map((pair) => pair.map(boneNamed));
    parts.push({
      kind, links, shared: new Float32Array(count * 3), settings, count, rows: height, rest, loose, cloth, lower, boneIndex, boneWeight,
      limb: Uint8Array.from({ length: count }, (_, i) => limbs[boneIndex[i * BONES]]),
      edges: Uint32Array.from(edges), texels, texture, turns, turnTexture, turning, first, neighbours,
      threads: Uint32Array.from(threads), threadLength, hangers: Uint32Array.from(hangers), bends: Uint32Array.from(bends), bendLength, tether, tetherLength,
      uniforms: members.toMesh, body, thighs,
      below: turning ? depthBelow(members, owners, rest, count) : null,
      touching: new Int32Array(count * 2).fill(-1), clearance: new Float32Array(count * 2),
      goal: new Float32Array(count * 3), before: new Float32Array(count * 3),
      place: new Float32Array(count * 3), speed: new Float32Array(count * 3), last: new Float32Array(count * 3),
      lying: new Float32Array(count), phase: 0, started: false,
    });
  }
  if (groups.dress.length) skin = sampleSkin(0.015);
  for (const kind of ['dress', 'hair']) if (groups[kind].length) build(kind, groups[kind]);
  if (!parts.some((part) => part.turning)) skin = null;

  const scratch = new THREE.Matrix4();
  let clock = 0;

  function readBones() {
    matrices ||= new Float32Array(skeleton.bones.length * 16);
    skeleton.bones.forEach((bone, i) => {
      scratch.multiplyMatrices(bone.matrixWorld, skeleton.boneInverses[i]);
      matrices.set(scratch.elements, i * 16);
    });
  }

  function aim(part) {
    const { count, rest, goal, boneIndex, boneWeight } = part;
    for (let i = 0; i < count; i++) {
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
      let gx = 0, gy = 0, gz = 0;
      for (let k = 0; k < BONES; k++) {
        const w = boneWeight[i * BONES + k];
        if (!w) continue;
        const m = boneIndex[i * BONES + k] * 16;
        gx += w * (matrices[m] * x + matrices[m + 4] * y + matrices[m + 8] * z + matrices[m + 12]);
        gy += w * (matrices[m + 1] * x + matrices[m + 5] * y + matrices[m + 9] * z + matrices[m + 13]);
        gz += w * (matrices[m + 2] * x + matrices[m + 6] * y + matrices[m + 10] * z + matrices[m + 14]);
      }
      goal[i * 3] = gx; goal[i * 3 + 1] = gy; goal[i * 3 + 2] = gz;
    }
  }

  // Fabric does not crease sharply: neighbours share how far they have moved, so
  // cloth sagging past a knee leaves no spikes beside the cloth resting on it.
  function shareBend(part) {
    const { count, edges, loose, cloth, goal, place, shared, links } = part;
    for (let round = 0; round < part.settings.stiff; round++) {
      shared.fill(0);
      for (let e = 0; e < edges.length; e += 2) {
        const a = edges[e] * 3, b = edges[e + 1] * 3;
        for (let c = 0; c < 3; c++) {
          shared[a + c] += place[b + c] - goal[b + c];
          shared[b + c] += place[a + c] - goal[a + c];
        }
      }
      for (let i = 0; i < count; i++) {
        if (loose[i] < 0.01 || !links[i] || cloth[i]) continue;
        for (let c = i * 3; c < i * 3 + 3; c++) place[c] += 0.5 * (goal[c] + shared[c] / links[i] - place[c]);
      }
    }
  }

  // Cloth that only lags and ripples around where the rig puts it.
  const wanted = { x: 0, y: 0, z: 0 }, actual = { x: 0, y: 0, z: 0 };
  function advance(part, h, segments, blend) {
    const { settings, count, loose, cloth, goal, before, place, speed, edges } = part;
    const drag = Math.exp(-settings.damping * h);
    for (let i = 0; i < count; i++) {
      if (cloth[i]) continue;
      const free = loose[i];
      const j = i * 3;
      const gx = before[j] + (goal[j] - before[j]) * blend, gy = before[j + 1] + (goal[j + 1] - before[j + 1]) * blend,
        gz = before[j + 2] + (goal[j + 2] - before[j + 2]) * blend;
      if (free < 0.01) {
        place[j] = gx; place[j + 1] = gy; place[j + 2] = gz; speed[j] = speed[j + 1] = speed[j + 2] = 0;
        // Even where it is held, the dress lies on her skin, never in it.
        if (part.turning) restOnSkin(part, i);
        continue;
      }
      const omega = 2 * Math.PI * settings.hertz / Math.max(free, 0.12) ** 0.6;
      const pull = omega * omega * h;
      // Slow drifting air, different from place to place.
      const px = goal[j] * 5, pz = goal[j + 2] * 5;
      const gust = 0.6 + 0.4 * Math.sin(clock * 0.37 + px * 0.3);
      const air = settings.air * free * gust;
      speed[j] = (speed[j] + (gx - place[j]) * pull + air * Math.sin(clock * 1.9 + pz + px * 0.4) * h) * drag;
      speed[j + 1] = (speed[j + 1] + (gy - place[j + 1]) * pull + (0.35 * air * Math.sin(clock * 2.7 + px) - GRAVITY * settings.sag * free) * h) * drag;
      speed[j + 2] = (speed[j + 2] + (gz - place[j + 2]) * pull + air * Math.sin(clock * 1.5 + px - pz * 0.5) * h) * drag;
      place[j] += speed[j] * h; place[j + 1] += speed[j + 1] * h; place[j + 2] += speed[j + 2] * h;
    }
    // Keep threads near the length the pose gives them.
    for (let round = 0; round < settings.iterations; round++) {
      for (let e = 0; e < edges.length; e += 2) {
        if (cloth[edges[e]] || cloth[edges[e + 1]]) continue;
        const a = edges[e] * 3, b = edges[e + 1] * 3;
        const fa = loose[edges[e]], fb = loose[edges[e + 1]];
        const length = len3(goal[a] - goal[b], goal[a + 1] - goal[b + 1], goal[a + 2] - goal[b + 2]);
        const x = place[a] - place[b], y = place[a + 1] - place[b + 1], z = place[a + 2] - place[b + 2];
        const now = len3(x, y, z) || 1e-6;
        const move = 0.6 * (now - length) / now / (fa + fb + 1e-6);
        place[a] -= x * move * fa; place[a + 1] -= y * move * fa; place[a + 2] -= z * move * fa;
        place[b] += x * move * fb; place[b + 1] += y * move * fb; place[b + 2] += z * move * fb;
      }
    }
    shareBend(part);
    for (let i = 0; i < count; i++) {
      const free = loose[i];
      if (free < 0.01 || cloth[i]) continue;
      const j = i * 3;
      // Never further into the body than the pose itself.
      for (const [a, b] of segments) {
        const posed = fromAxis(a, b, goal[j], goal[j + 1], goal[j + 2], wanted);
        if (posed > 0.2) continue;
        const now = fromAxis(a, b, place[j], place[j + 1], place[j + 2], actual);
        const keep = Math.min(posed, part.kind === 'hair' ? 0.14 : 0.11);
        if (now < keep) {
          const push = (keep - now) / (now || 1e-6);
          place[j] += actual.x * push; place[j + 1] += actual.y * push; place[j + 2] += actual.z * push;
        }
      }
      const reach = settings.reach * free;
      const x = place[j] - goal[j], y = place[j + 1] - goal[j + 1], z = place[j + 2] - goal[j + 2];
      const far = len3(x, y, z);
      if (far > reach) {
        const k = reach / far;
        place[j] = goal[j] + x * k; place[j + 1] = goal[j + 1] + y * k; place[j + 2] = goal[j + 2] + z * k;
        speed[j] *= 0.9; speed[j + 1] *= 0.9; speed[j + 2] *= 0.9;
      }
      if (part.turning) restOnSkin(part, i);
    }
  }

  // Pose her skin points and sort them into a spatial hash.
  function poseSkin() {
    const { count, rest, facing, boneIndex, boneWeight, place, normal, starts, order, hashes, table, size } = skin;
    skin.before.set(place);
    starts.fill(0);
    for (let i = 0; i < count; i++) {
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
      const u = facing[i * 3], v = facing[i * 3 + 1], w = facing[i * 3 + 2];
      let px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0;
      for (let k = 0; k < BONES; k++) {
        const weight = boneWeight[i * BONES + k];
        if (!weight) continue;
        const m = boneIndex[i * BONES + k] * 16;
        px += weight * (matrices[m] * x + matrices[m + 4] * y + matrices[m + 8] * z + matrices[m + 12]);
        py += weight * (matrices[m + 1] * x + matrices[m + 5] * y + matrices[m + 9] * z + matrices[m + 13]);
        pz += weight * (matrices[m + 2] * x + matrices[m + 6] * y + matrices[m + 10] * z + matrices[m + 14]);
        nx += weight * (matrices[m] * u + matrices[m + 4] * v + matrices[m + 8] * w);
        ny += weight * (matrices[m + 1] * u + matrices[m + 5] * v + matrices[m + 9] * w);
        nz += weight * (matrices[m + 2] * u + matrices[m + 6] * v + matrices[m + 10] * w);
      }
      const length = len3(nx, ny, nz) || 1;
      place[i * 3] = px; place[i * 3 + 1] = py; place[i * 3 + 2] = pz;
      normal[i * 3] = nx / length; normal[i * 3 + 1] = ny / length; normal[i * 3 + 2] = nz / length;
      hashes[i] = hashAt(Math.floor(px / size), Math.floor(py / size), Math.floor(pz / size), table);
      starts[hashes[i] + 1] += 1;
    }
    for (let h = 0; h < table; h++) starts[h + 1] += starts[h];
    const fill = starts.slice(0, table);
    for (let i = 0; i < count; i++) order[fill[hashes[i]]++] = i;
  }
  function hashAt(x, y, z, table) { return (((x * 92837111) ^ (y * 689287499) ^ (z * 283923481)) >>> 0) & (table - 1); }

  // The skin point nearest a place, within a few centimetres, and the nearest
  // facing another way (where her thigh meets her belly or the other thigh), or -1.
  // Given a part of her (limbOf), only her skin there.
  function nearestSkin(x, y, z, part = -1) {
    const { place, normal, starts, order, table, size, limb } = skin;
    const cx = Math.floor(x / size), cy = Math.floor(y / size), cz = Math.floor(z / size);
    const reach = (1.5 * size) ** 2;
    found[0] = found[1] = -1;
    for (let round = 0; round < 2; round++) {
      const first = found[0] * 3;
      let best = -1, least = reach;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        const h = hashAt(cx + a, cy + b, cz + c, table);
        for (let k = starts[h]; k < starts[h + 1]; k++) {
          const i = order[k], p = i * 3;
          if (part >= 0 && limb[i] !== part) continue;
          if (round && normal[p] * normal[first] + normal[p + 1] * normal[first + 1] + normal[p + 2] * normal[first + 2] > 0.3) continue;
          const dx = place[p] - x, dy = place[p + 1] - y, dz = place[p + 2] - z, d = dx * dx + dy * dy + dz * dz;
          if (d < least) { least = d; best = i; }
        }
      }
      found[round] = best;
      if (best < 0) break;
    }
    return found;
  }
  function heightOver(s, x, y, z) {
    const p = s * 3, n = skin.normal, at = skin.place;
    return (x - at[p]) * n[p] + (y - at[p + 1]) * n[p + 1] + (z - at[p + 2]) * n[p + 2];
  }

  // Which skin each particle is over, and how far off it the dress keeps: as far
  // as it sits in the pose, but always outside her.
  function feelSkin(part, from, every) {
    const { count, goal, place, touching, clearance, below } = part;
    const { clearance: highest, least: lowest, rest } = part.settings.cloth;
    for (let i = from; i < count; i += every) {
      const j = i * 3;
      if (!part.lower[i]) {
        // The blouse and sleeves lie on the skin of the part of her they cover: as far off it
        // as the rig puts them, never nearer than `skin`, the vertex deepest under each included.
        const [near] = nearestSkin(place[j], place[j + 1], place[j + 2], part.limb[i]);
        touching[i * 2] = near; touching[i * 2 + 1] = -1;
        if (near >= 0) {
          clearance[i * 2] = Math.min(0.03, Math.max(part.settings.skin + below[i], heightOver(near, goal[j], goal[j + 1], goal[j + 2])));
        }
        continue;
      }
      const [near, other] = nearestSkin(place[j], place[j + 1], place[j + 2]);
      // A second skin only where the two meet in a crease, opening outward, never
      // further round a knee, where its flat side would cut through the air.
      let also = other;
      if (near >= 0 && other >= 0) {
        const a = near * 3, b = other * 3, at = skin.place;
        const mx = (at[a] + at[b]) / 2, my = (at[a + 1] + at[b + 1]) / 2, mz = (at[a + 2] + at[b + 2]) / 2;
        if (heightOver(near, mx, my, mz) <= 0 || heightOver(other, mx, my, mz) <= 0) also = -1;
      }
      touching[i * 2] = near; touching[i * 2 + 1] = also;
      if (near < 0) continue;
      // As far off her skin as the pose puts it, within limits, and its lowest
      // vertex always above her.
      const least = lowest + below[i], most = Math.max(highest, least);
      for (let k = 0; k < 2; k++) {
        const s = touching[i * 2 + k];
        if (s < 0) continue;
        // Where the rig puts it far from this skin, as over her lap, where the rig tents the
        // skirt above her thighs, or past her knee, the pose says nothing about how close it
        // lies: it falls onto her and lies there as fabric does.
        const p = s * 3, at = skin.place;
        const away = len3(goal[j] - at[p], goal[j + 1] - at[p + 1], goal[j + 2] - at[p + 2]);
        const posed = away > 0.03 ? Math.max(least, rest) : heightOver(s, goal[j], goal[j + 1], goal[j + 2]);
        clearance[i * 2 + k] = Math.min(most, Math.max(least, posed));
      }
    }
  }

  // Lift a particle out of her skin; the skin point it rests on, or -1.
  function restOnSkin(part, i) {
    const { place, touching, clearance } = part;
    const j = i * 3, n = skin.normal;
    let touched = -1;
    for (let k = 0; k < 2; k++) {
      const s = touching[i * 2 + k];
      if (s < 0) continue;
      const lift = clearance[i * 2 + k] - heightOver(s, place[j], place[j + 1], place[j + 2]);
      // Lying on her, within a couple of millimetres, counts as touching.
      if (lift > -0.002 && touched < 0) touched = s;
      if (lift <= 0) continue;
      const p = s * 3;
      place[j] += n[p] * lift; place[j + 1] += n[p + 1] * lift; place[j + 2] += n[p + 2] * lift;
    }
    return touched;
  }

  // Where the skirt lies on her thighs and where the seat is under her, from the pose.
  const offAxis = { x: 0, y: 0, z: 0, t: 0 };
  function feelLap(part, ends) {
    const { count, cloth, goal, lying, edges, links, shared } = part;
    for (let i = 0; i < count; i++) {
      lying[i] = 0;
      if (!cloth[i]) continue;
      for (const [a, b] of ends) {
        const d = fromAxis(a, b, goal[i * 3], goal[i * 3 + 1], goal[i * 3 + 2], offAxis);
        if (d < 0.13 && offAxis.y > 0.5 * d) lying[i] = 1;
      }
    }
    for (let round = 0; round < 4; round++) {
      shared.fill(0);
      for (let e = 0; e < edges.length; e += 2) {
        shared[edges[e]] += lying[edges[e + 1]];
        shared[edges[e + 1]] += lying[edges[e]];
      }
      for (let i = 0; i < count; i++) if (links[i]) lying[i] = 0.5 * lying[i] + 0.5 * shared[i] / links[i];
    }
  }

  function findSeat(part, ends) {
    if (ends.length < 2) return null;
    const [[hipL, kneeL], [hipR, kneeR]] = ends;
    const length = (hipL.distanceTo(kneeL) + hipR.distanceTo(kneeR)) / 2;
    // Only while she sits, with her thighs out in front of her.
    if (Math.abs(kneeL.y + kneeR.y - hipL.y - hipR.y) / 2 > 0.6 * length) return null;
    const hip = hipL.clone().add(hipR).multiplyScalar(0.5);
    const ahead = kneeL.clone().add(kneeR).multiplyScalar(0.5).sub(hip).setY(0).normalize();
    const half = Math.hypot(hipL.x - hipR.x, hipL.z - hipR.z) / 2 + 0.14;
    const { count, cloth, goal } = part;
    const back = -0.25, front = 0.45 * length;
    const under = [];
    for (let i = 0; i < count; i++) {
      const x = goal[i * 3] - hip.x, z = goal[i * 3 + 2] - hip.z;
      const u = x * ahead.x + z * ahead.z, v = z * ahead.x - x * ahead.z;
      if (cloth[i] && u > back && u < front && Math.abs(v) < half && goal[i * 3 + 1] < hip.y) under.push(goal[i * 3 + 1]);
    }
    if (under.length < 8) return null;
    under.sort((a, b) => a - b);
    const height = under[Math.floor(under.length * 0.03)] - 0.012;
    // A solid seat: cloth inside it leaves by the nearest face.
    return (p, j) => {
      const x = p[j] - hip.x, z = p[j + 2] - hip.z;
      const u = x * ahead.x + z * ahead.z, v = z * ahead.x - x * ahead.z;
      const up = height - p[j + 1], behind = u - back, before = front - u, beside = half - Math.abs(v);
      if (up <= 0 || behind <= 0 || before <= 0 || beside <= 0) return false;
      const least = Math.min(up, behind, before, beside);
      if (least === up) p[j + 1] = height;
      else if (least === behind) { p[j] -= ahead.x * behind; p[j + 2] -= ahead.z * behind; }
      else if (least === before) { p[j] += ahead.x * before; p[j + 2] += ahead.z * before; }
      else { const side = Math.sign(v) || 1; p[j] -= ahead.z * side * beside; p[j + 2] += ahead.x * side * beside; }
      return true;
    };
  }

  // The skirt as cloth.
  function drape(part, h, from, to, seat, airOn) {
    const { count, cloth, goal, before, place, last, threads, threadLength, bends, bendLength, tether, tetherLength, lying } = part;
    const c = part.settings.cloth;
    const scale = rigScale;
    const still = Math.exp(-c.drag * h);
    // Holds and friction were measured for two steps a frame: as strong a frame whatever the steps.
    const share = (amount) => 1 - (1 - amount) ** (2 * h / STEP);
    const friction = share(c.friction);
    const rise = airOn ? Math.min(1, clock / c.rise) * c.air * GRAVITY : 0;
    const wave = (waves) => waves.reduce((sum, [share, period, phase]) => sum + share * Math.sin(2 * Math.PI * clock / period + phase), 0);
    // Blender's x and y become the page's x and -z.
    const ax = rise * wave(c.waves[0]), az = -rise * wave(c.waves[1]);
    for (let i = 0; i < count; i++) {
      if (!cloth[i]) continue;
      const j = i * 3;
      for (let k = 0; k < 3; k++) {
        const now = place[j + k];
        place[j + k] += (now - last[j + k]) * still + (k === 0 ? ax : k === 1 ? -GRAVITY : az) * h * h;
        last[j + k] = now;
      }
      // Held a little where the anchors or her lap hold it.
      const hold = share(Math.max(0.5 * (1 - cloth[i]) ** 2, c.lap * lying[i]));
      if (hold > 0) {
        for (let k = 0; k < 3; k++) {
          const g = before[j + k] + (goal[j + k] - before[j + k]) * to;
          place[j + k] += (g - place[j + k]) * hold;
        }
      }
    }
    // What the cloth hangs from goes where the body is at this moment of the step, so a
    // quick move does not yank the first row of cloth below it.
    for (const i of part.hangers) {
      const j = i * 3;
      for (let k = 0; k < 3; k++) place[j + k] = before[j + k] + (goal[j + k] - before[j + k]) * to;
      if (part.lower[i]) restOnSkin(part, i);
    }
    for (let round = 0; round < c.iterations; round++) {
      for (let e = 0; e < threads.length; e += 2) {
        const a = threads[e], b = threads[e + 1];
        const wa = cloth[a], wb = cloth[b];
        const pa = a * 3, pb = b * 3;
        const x = place[pa] - place[pb], y = place[pa + 1] - place[pb + 1], z = place[pa + 2] - place[pb + 2];
        const now = len3(x, y, z) || 1e-9;
        const gap = now - threadLength[e >> 1] * scale;
        const move = (gap > 0 ? 1 : c.compress) * gap / now / (wa + wb);
        place[pa] -= x * move * wa; place[pa + 1] -= y * move * wa; place[pa + 2] -= z * move * wa;
        place[pb] += x * move * wb; place[pb + 1] += y * move * wb; place[pb + 2] += z * move * wb;
      }
      for (let e = 0; e < bends.length; e += 2) {
        const a = bends[e], b = bends[e + 1];
        const wa = cloth[a], wb = cloth[b];
        const pa = a * 3, pb = b * 3;
        const x = place[pa] - place[pb], y = place[pa + 1] - place[pb + 1], z = place[pa + 2] - place[pb + 2];
        const now = len3(x, y, z) || 1e-9;
        const gap = now - bendLength[e >> 1] * scale;
        if (gap >= 0) continue;
        const move = c.bend * gap / now / (wa + wb);
        place[pa] -= x * move * wa; place[pa + 1] -= y * move * wa; place[pa + 2] -= z * move * wa;
        place[pb] += x * move * wb; place[pb + 1] += y * move * wb; place[pb + 2] += z * move * wb;
      }
      for (let i = 0; i < count; i++) {
        const a = tether[i];
        if (a < 0) continue;
        const pi = i * 3, pa = a * 3;
        const x = place[pi] - place[pa], y = place[pi + 1] - place[pa + 1], z = place[pi + 2] - place[pa + 2];
        const now = len3(x, y, z), most = tetherLength[i] * scale * c.slack;
        if (now > most) {
          const k = most / now;
          place[pi] = place[pa] + x * k; place[pi + 1] = place[pa + 1] + y * k; place[pi + 2] = place[pa + 2] + z * k;
        }
      }
    }
    const lean = to - from;
    for (let i = 0; i < count; i++) {
      if (!cloth[i]) continue;
      const j = i * 3;
      // On the seat, and on her, never in her.
      const onSeat = seat ? seat(place, j) : false;
      const under = restOnSkin(part, i);
      if (onSeat || under >= 0) {
        // Her skin and the seat hold the cloth back: it moves with what it lies on.
        for (let k = 0; k < 3; k++) {
          const moved = under >= 0 ? (skin.place[under * 3 + k] - skin.before[under * 3 + k]) * lean : 0;
          last[j + k] += ((place[j + k] - last[j + k]) - moved) * friction;
        }
      }
      const x = place[j] - goal[j], y = place[j + 1] - goal[j + 1], z = place[j + 2] - goal[j + 2];
      const far = len3(x, y, z);
      if (far > c.reach) {
        const k = c.reach / far;
        place[j] = goal[j] + x * k; place[j + 1] = goal[j + 1] + y * k; place[j + 2] = goal[j + 2] + z * k;
        last[j] = place[j]; last[j + 1] = place[j + 1]; last[j + 2] = place[j + 2];
      }
    }
  }

  // How each particle's patch of cloth has turned from where the rig puts it.
  const patch = new Float64Array(9);
  function measureTurns(part) {
    const { count, cloth, goal, place, first, neighbours, turns } = part;
    for (let i = 0; i < count; i++) {
      const at = i * 4;
      if (!cloth[i]) { turns[at] = turns[at + 1] = turns[at + 2] = 0; turns[at + 3] = 1; continue; }
      patch.fill(0);
      const j = i * 3;
      for (let n = first[i]; n < first[i + 1]; n++) {
        const k = neighbours[n] * 3;
        const px = place[k] - place[j], py = place[k + 1] - place[j + 1], pz = place[k + 2] - place[j + 2];
        const gx = goal[k] - goal[j], gy = goal[k + 1] - goal[j + 1], gz = goal[k + 2] - goal[j + 2];
        patch[0] += px * gx; patch[1] += px * gy; patch[2] += px * gz;
        patch[3] += py * gx; patch[4] += py * gy; patch[5] += py * gz;
        patch[6] += pz * gx; patch[7] += pz * gy; patch[8] += pz * gz;
      }
      bestTurn(patch, turns, at);
    }
  }

  let rigScale = 1;
  const rigSize = new THREE.Vector3();
  let spare = 0;
  function settle(part, segments, ends) {
    const c = part.settings.cloth;
    // The seat stays where it was when she sat down, as she moves on it.
    const seat = part.seat = findSeat(part, ends);
    feelLap(part, ends);
    part.place.set(part.goal);
    part.last.set(part.goal);
    for (let s = 0; s < c.settle / STEP; s++) {
      if (s % 4 === 0) feelSkin(part, 0, 1);
      advance(part, STEP, segments, 1);
      for (let k = 1; k <= c.substeps; k++) drape(part, STEP / c.substeps, 1, 1, seat, false);
    }
    part.last.set(part.place);
  }

  return {
    parts,
    update(seconds) {
      if (!parts.length) return;
      readBones();
      rigScale = rigSize.setFromMatrixScale(rig.matrixWorld).x;
      // A slow page lets the cloth fall behind rather than stall the page further.
      spare = Math.min(2 * STEP + 1e-6, spare + Math.max(0, seconds));
      const steps = Math.floor(spare / STEP);
      spare -= steps * STEP;
      for (const part of parts) {
        aim(part);
        const where = (joint) => new THREE.Vector3().setFromMatrixPosition(skeleton.bones[joint].matrixWorld);
        const segments = part.body.map((pair) => pair.map(where));
        const ends = part.thighs.map((pair) => pair.map(where));
        if (part.turning) poseSkin();
        // A motion that starts over puts her somewhere else: hang the cloth afresh.
        let jump = 0;
        for (let i = 0; i < part.count * 3; i += 3) {
          jump = Math.max(jump, Math.abs(part.goal[i] - part.before[i]) + Math.abs(part.goal[i + 1] - part.before[i + 1])
            + Math.abs(part.goal[i + 2] - part.before[i + 2]));
        }
        if (!part.started || jump > 0.3) {
          part.place.set(part.goal);
          part.before.set(part.goal);
          part.speed.fill(0);
          if (part.turning) settle(part, segments, ends);
          part.started = true;
        }
        const seat = part.seat;
        if (part.turning && steps) {
          feelLap(part, ends);
          // A third of the cloth looks again for the skin under it each frame.
          feelSkin(part, part.phase = (part.phase + 1) % 3, 3);
        }
        const c = part.settings.cloth;
        for (let s = 1; s <= steps; s++) {
          if (part === parts[0]) clock += STEP;
          advance(part, STEP, segments, s / steps);
          if (part.turning) {
            for (let k = 1; k <= c.substeps; k++) {
              drape(part, STEP / c.substeps, (s - 1 + (k - 1) / c.substeps) / steps, (s - 1 + k / c.substeps) / steps, seat, true);
            }
          }
        }
        if (steps) part.before.set(part.goal);
        if (part.turning) measureTurns(part);
        for (let i = 0; i < part.count; i++) {
          part.texels[i * 4] = part.place[i * 3] - part.goal[i * 3];
          part.texels[i * 4 + 1] = part.place[i * 3 + 1] - part.goal[i * 3 + 1];
          part.texels[i * 4 + 2] = part.place[i * 3 + 2] - part.goal[i * 3 + 2];
          const at = (part.rows * 128 + i) * 4;
          part.texels[at] = part.goal[i * 3]; part.texels[at + 1] = part.goal[i * 3 + 1]; part.texels[at + 2] = part.goal[i * 3 + 2];
        }
        part.texture.needsUpdate = true;
        part.turnTexture.needsUpdate = true;
        for (const { mesh, toMesh, toWorld, fromWorld } of part.uniforms) {
          mesh.updateWorldMatrix(true, false);
          toWorld.value.setFromMatrix4(mesh.matrixWorld);
          fromWorld.value.copy(mesh.matrixWorld).invert();
          toMesh.value.setFromMatrix4(scratch.copy(mesh.matrixWorld).invert());
        }
      }
    },
    dispose() { for (const undo of restore.splice(0)) undo(); parts.length = 0; },
  };
}
