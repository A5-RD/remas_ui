// Lets Ava's dress and hair flow while a Blender motion plays.
//
// Moves the hair, and the dress only where no recorded Blender cloth is available
// (see sigma-fabric.js). Blender's own solvers are too slow to run live, so this
// simulates the loose parts in the browser instead: particles
// spread over the mesh are pulled toward where the rig puts them, lag behind,
// sag and swing, and are kept outside the body. Where the dress may move comes
// from the cloth anchors authored in the Blender file.
const STEP = 1 / 60;
const LINKS = 4;            // particles that move each vertex
const BONES = 4;

const PARTS = {
  dress: { cell: 0.028, hertz: 1.15, damping: 1.6, sag: 0.34, air: 0.75, reach: 0.09, iterations: 4, stiff: 1 },
  hair: { cell: 0.022, hertz: 0.85, damping: 1.1, sag: 0.02, air: 0.55, reach: 0.08, iterations: 3, stiff: 0 },
};
// Bones the loose parts must stay outside of, as [from, to] joint names.
const BODY = {
  dress: ['L', 'R'].flatMap((s) => [[`DEF-thigh.${s}`, `DEF-shin.${s}`], [`DEF-shin.${s}`, `DEF-foot.${s}`]]),
  hair: [['DEF-spine.004', 'DEF-spine.006'], ['DEF-shoulder.L', 'DEF-upper_arm.L'], ['DEF-shoulder.R', 'DEF-upper_arm.R'],
    ['DEF-upper_arm.L', 'DEF-forearm.L'], ['DEF-upper_arm.R', 'DEF-forearm.R'], ['DEF-spine.002', 'DEF-spine.004']],
};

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

// How loose each rest position is, 0 (moves with the body) to 1 (free).
function dressLooseness(dress) {
  const points = decode(dress.points, Int16Array);
  const held = decode(dress.held, Uint8Array);
  const grid = new Grid(0.05);
  held.forEach((value, i) => {
    const [x, y, z] = [0, 1, 2].map((axis) => points[i * 3 + axis] * dress.point_scale);
    const key = grid.key(x, y, z);
    if (!grid.cells.has(key)) grid.cells.set(key, { sum: 0, count: 0 });
    const cell = grid.cells.get(key);
    cell.sum += 1 - value / 255;
    cell.count += 1;
  });
  let low = Infinity, waist = -Infinity;
  held.forEach((value, i) => {
    const y = points[i * 3 + 1] * dress.point_scale;
    low = Math.min(low, y);
    if (value < 26 && Math.abs(points[i * 3] * dress.point_scale) < 0.2) waist = Math.max(waist, y);
  });
  waist = Math.min(waist, low + 0.55);
  return (x, y, z) => {
    let sum = 0, count = 0;
    grid.near(x, y, z, (cell) => { sum += cell.sum; count += cell.count; });
    const free = count ? sum / count : 0;
    // The skirt loosens toward its hem; sleeves and blouse only ripple.
    const skirt = Math.abs(x) < 0.3 ? smooth((waist - y) / (waist - low)) : 0;
    return free * Math.max(0.12, skirt);
  };
}

function hairLooseness(joints) {
  const head = joints.get('DEF-spine.006');
  return (x, y, z) => {
    if (!head) return 0;
    // Hair hugs the skull and frees up with distance and below the ears.
    const away = Math.hypot(x - head.x, y - (head.y + 0.09), z - head.z);
    return smooth((away - 0.10) / 0.05) * Math.max(smooth((away - 0.12) / 0.10), smooth((head.y + 0.12 - y) / 0.17));
  };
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

  function build(kind, members) {
    const settings = PARTS[kind];
    const looseness = kind === 'dress' ? dressLooseness(motion.dress) : hairLooseness(joints);
    const grid = new Grid(settings.cell);
    const seeds = [];
    const point = new THREE.Vector3();
    const owners = [];
    for (const mesh of members) {
      const position = mesh.geometry.attributes.position;
      const { skinIndex, skinWeight } = mesh.geometry.attributes;
      const own = new Int32Array(position.count);
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix);
        const key = grid.key(point.x, point.y, point.z);
        let index = grid.cells.get(key);
        if (index === undefined) {
          index = seeds.length;
          grid.cells.set(key, index);
          seeds.push({ x: 0, y: 0, z: 0, count: 0, bones: new Map() });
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
    const rest = new Float32Array(count * 3), loose = new Float32Array(count);
    const boneIndex = new Uint16Array(count * BONES), boneWeight = new Float32Array(count * BONES);
    seeds.forEach((seed, i) => {
      rest.set([seed.x / seed.count, seed.y / seed.count, seed.z / seed.count], i * 3);
      loose[i] = looseness(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]);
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
    // Each vertex follows its nearest particles.
    const width = 128, height = Math.ceil(count / width);
    const texels = new Float32Array(width * height * 4);
    const texture = new THREE.DataTexture(texels, width, height, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;
    for (const mesh of members) {
      const position = mesh.geometry.attributes.position;
      const links = new Float32Array(position.count * LINKS), weights = new Float32Array(position.count * LINKS);
      const near = [];
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix);
        near.length = 0;
        grid.near(point.x, point.y, point.z, (p) => {
          const d = Math.hypot(rest[p * 3] - point.x, rest[p * 3 + 1] - point.y, rest[p * 3 + 2] - point.z);
          const w = Math.max(0, 1 - d / (settings.cell * 1.6)) ** 2;
          if (w > 0) near.push([p, w]);
        });
        near.sort((a, b) => b[1] - a[1]);
        const total = near.slice(0, LINKS).reduce((sum, [, w]) => sum + w, 0) || 1;
        for (let k = 0; k < LINKS && k < near.length; k++) {
          links[i * LINKS + k] = near[k][0];
          weights[i * LINKS + k] = near[k][1] / total;
        }
      }
      mesh.geometry.setAttribute('softLink', new THREE.BufferAttribute(links, LINKS));
      mesh.geometry.setAttribute('softWeight', new THREE.BufferAttribute(weights, LINKS));
      const toMesh = { value: new THREE.Matrix3() };
      const original = mesh.material;
      const soften = (material) => {
        const soft = material.clone();
        soft.onBeforeCompile = (shader) => {
          shader.uniforms.softOffsets = { value: texture };
          shader.uniforms.softToMesh = toMesh;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>
attribute vec4 softLink;
attribute vec4 softWeight;
uniform sampler2D softOffsets;
uniform mat3 softToMesh;
vec3 softAt(float i) {
  return texelFetch(softOffsets, ivec2(int(mod(i, ${width}.0)), int(floor(i / ${width}.0))), 0).xyz;
}`)
            .replace('#include <skinning_vertex>', `#include <skinning_vertex>
transformed += softToMesh * (softWeight.x * softAt(softLink.x) + softWeight.y * softAt(softLink.y)
  + softWeight.z * softAt(softLink.z) + softWeight.w * softAt(softLink.w));`);
        };
        soft.customProgramCacheKey = () => 'remas-soft-parts';
        return soft;
      };
      mesh.material = Array.isArray(original) ? original.map(soften) : soften(original);
      restore.push(() => {
        for (const material of [mesh.material].flat()) material.dispose();
        mesh.material = original;
        mesh.geometry.deleteAttribute('softLink');
        mesh.geometry.deleteAttribute('softWeight');
      });
      members.toMesh = (members.toMesh || []).concat({ mesh, toMesh });
    }
    restore.push(() => texture.dispose());
    const body = BODY[kind].map((names) => names.map((name) => skeleton.bones.findIndex(
      (bone) => (bone.userData?.name || bone.name) === name))).filter((pair) => pair.every((i) => i >= 0));
    const links = new Uint16Array(count);
    for (const i of edges) links[i] += 1;
    parts.push({
      kind, links, shared: new Float32Array(count * 3), settings, count, rest, loose, boneIndex, boneWeight, edges: Uint32Array.from(edges), texels, texture,
      uniforms: members.toMesh, body, goal: new Float32Array(count * 3), before: new Float32Array(count * 3),
      place: new Float32Array(count * 3), speed: new Float32Array(count * 3), started: false,
    });
  }
  for (const kind of ['dress', 'hair']) if (groups[kind].length) build(kind, groups[kind]);

  const scratch = new THREE.Matrix4();
  let matrices = null;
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

  // Distance vector from a body segment's axis to a point.
  function fromAxis(a, b, x, y, z, out) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy + (z - a.z) * dz) / (dx * dx + dy * dy + dz * dz || 1)));
    out.x = x - a.x - dx * t; out.y = y - a.y - dy * t; out.z = z - a.z - dz * t;
    return Math.hypot(out.x, out.y, out.z);
  }

  // Fabric does not crease sharply: neighbours share how far they have moved, so
  // cloth sagging past a knee leaves no spikes beside the cloth resting on it.
  function shareBend(part) {
    const { count, edges, loose, goal, place, shared, links } = part;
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
        if (loose[i] < 0.01 || !links[i]) continue;
        for (let c = i * 3; c < i * 3 + 3; c++) place[c] += 0.5 * (goal[c] + shared[c] / links[i] - place[c]);
      }
    }
  }

  const wanted = { x: 0, y: 0, z: 0 }, actual = { x: 0, y: 0, z: 0 };
  function advance(part, h, segments, blend) {
    const { settings, count, loose, goal, before, place, speed, edges } = part;
    const drag = Math.exp(-settings.damping * h);
    for (let i = 0; i < count; i++) {
      const free = loose[i];
      const j = i * 3;
      const gx = before[j] + (goal[j] - before[j]) * blend, gy = before[j + 1] + (goal[j + 1] - before[j + 1]) * blend,
        gz = before[j + 2] + (goal[j + 2] - before[j + 2]) * blend;
      if (free < 0.01) { place[j] = gx; place[j + 1] = gy; place[j + 2] = gz; speed[j] = speed[j + 1] = speed[j + 2] = 0; continue; }
      const omega = 2 * Math.PI * settings.hertz / Math.max(free, 0.12) ** 0.6;
      const pull = omega * omega * h;
      // Slow drifting air, different from place to place.
      const px = goal[j] * 5, pz = goal[j + 2] * 5;
      const gust = 0.6 + 0.4 * Math.sin(clock * 0.37 + px * 0.3);
      const air = settings.air * free * gust;
      speed[j] = (speed[j] + (gx - place[j]) * pull + air * Math.sin(clock * 1.9 + pz + px * 0.4) * h) * drag;
      speed[j + 1] = (speed[j + 1] + (gy - place[j + 1]) * pull + (0.35 * air * Math.sin(clock * 2.7 + px) - 9.81 * settings.sag * free) * h) * drag;
      speed[j + 2] = (speed[j + 2] + (gz - place[j + 2]) * pull + air * Math.sin(clock * 1.5 + px - pz * 0.5) * h) * drag;
      place[j] += speed[j] * h; place[j + 1] += speed[j + 1] * h; place[j + 2] += speed[j + 2] * h;
    }
    // Keep threads near the length the pose gives them.
    for (let round = 0; round < settings.iterations; round++) {
      for (let e = 0; e < edges.length; e += 2) {
        const a = edges[e] * 3, b = edges[e + 1] * 3;
        const fa = loose[edges[e]], fb = loose[edges[e + 1]];
        const length = Math.hypot(goal[a] - goal[b], goal[a + 1] - goal[b + 1], goal[a + 2] - goal[b + 2]);
        const x = place[a] - place[b], y = place[a + 1] - place[b + 1], z = place[a + 2] - place[b + 2];
        const now = Math.hypot(x, y, z) || 1e-6;
        const move = 0.6 * (now - length) / now / (fa + fb + 1e-6);
        place[a] -= x * move * fa; place[a + 1] -= y * move * fa; place[a + 2] -= z * move * fa;
        place[b] += x * move * fb; place[b + 1] += y * move * fb; place[b + 2] += z * move * fb;
      }
    }
    shareBend(part);
    for (let i = 0; i < count; i++) {
      const free = loose[i];
      if (free < 0.01) continue;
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
      const far = Math.hypot(x, y, z);
      if (far > reach) {
        const k = reach / far;
        place[j] = goal[j] + x * k; place[j + 1] = goal[j + 1] + y * k; place[j + 2] = goal[j + 2] + z * k;
        speed[j] *= 0.9; speed[j + 1] *= 0.9; speed[j + 2] *= 0.9;
      }
    }
  }

  let spare = 0;
  return {
    parts,
    update(seconds) {
      if (!parts.length) return;
      readBones();
      spare = Math.min(0.1, spare + Math.max(0, seconds));
      const steps = Math.floor(spare / STEP);
      spare -= steps * STEP;
      for (const part of parts) {
        aim(part);
        if (!part.started) {
          part.place.set(part.goal);
          part.before.set(part.goal);
          part.started = true;
        }
        const segments = part.body.map((pair) => pair.map((joint) => new THREE.Vector3().setFromMatrixPosition(skeleton.bones[joint].matrixWorld)));
        for (let s = 1; s <= steps; s++) {
          if (part === parts[0]) clock += STEP;
          advance(part, STEP, segments, s / steps);
        }
        if (steps) part.before.set(part.goal);
        for (let i = 0; i < part.count; i++) {
          part.texels[i * 4] = part.place[i * 3] - part.goal[i * 3];
          part.texels[i * 4 + 1] = part.place[i * 3 + 1] - part.goal[i * 3 + 1];
          part.texels[i * 4 + 2] = part.place[i * 3 + 2] - part.goal[i * 3 + 2];
        }
        part.texture.needsUpdate = true;
        for (const { mesh, toMesh } of part.uniforms) {
          mesh.updateWorldMatrix(true, false);
          toMesh.value.setFromMatrix4(scratch.copy(mesh.matrixWorld).invert());
        }
      }
    },
    dispose() { for (const undo of restore.splice(0)) undo(); parts.length = 0; },
  };
}
