// Replays the dress exactly as Blender's cloth solver moved it.
//
// Every piano Map plays the same piece, so the fabric was simulated once, by
// REMAS src/visualization/bake_live_dress.py, and packed by pack_live_dress.py
// into a small set of shapes and how strongly each applies 12 times a second.
// Offsets are from the skinned dress, in the rig's own space.
const FILES = {
  'ava-symbolic-piano-c675761bb592': './fabric/ava-symbolic-piano-c675761bb592.bin?v=20261221dress',
  'ava-symbolic-piano-c675761bb592-pedal': './fabric/ava-symbolic-piano-c675761bb592-pedal.bin?v=20261222pedal',
  'ava-piano-a9d5d52f2be5': './fabric/ava-piano-a9d5d52f2be5.bin',
  'ava-piano-f8e0cc8e7a53': './fabric/ava-piano-f8e0cc8e7a53.bin',
};
const TYPES = { f4: Float32Array, u4: Uint32Array, u2: Uint16Array, i2: Int16Array, u1: Uint8Array, i1: Int8Array };
const ABOVE_SKIN = 0.005;         // fabric this close behind skin is still drawn on top of it
const FALL_SECONDS = 5;           // by now the dress has settled into its drape
const RESETTLE_SECONDS = 4;       // on a repeat, ease in from how the dress was lying

export function openFabric(buffer) {
  const text = new TextDecoder().decode(new Uint8Array(buffer, 4, new DataView(buffer).getUint32(0, true)));
  const header = JSON.parse(text);
  if (header.version !== 1) throw new Error('This page cannot read the dress motion. Reload the page to update it.');
  const start = 4 + new DataView(buffer).getUint32(0, true);
  const arrays = {};
  for (const [name, { type, offset, length }] of Object.entries(header.arrays)) {
    arrays[name] = new TYPES[type](buffer, start + offset, length);
  }
  return { ...header, ...arrays };
}

const loaded = new Map();
export function loadFabric(id, base = import.meta.url) {
  if (!FILES[id]) return Promise.reject(new Error('No dress motion for this performance.'));
  if (!loaded.has(id)) {
    const loading = fetch(new URL(FILES[id], base)).then((response) => {
      if (!response.ok) throw new Error(`The dress motion could not be loaded (${response.status}).`);
      return response.arrayBuffer();
    }).then(openFabric);
    loading.catch(() => loaded.delete(id));
    loaded.set(id, loading);
  }
  return loaded.get(id);
}

// `meshes` are the rig's skinned meshes. Returns null if this is another dress.
export function createFabric(THREE, rig, meshes, fabric) {
  const { parts, points: count, rank, frames, fps, link, linkWeight, source, rest, free, faces, mean, meanScale,
    shapes, shapeScale, amounts } = fabric;
  const dress = parts.map((part) => meshes.find((mesh) => mesh.geometry.attributes.position.count === part.vertices &&
    mesh.material?.name === part.material));
  if (dress.some((mesh) => !mesh)) return null;
  const starts = [];
  parts.reduce((sum, part) => { starts.push(sum); return sum + part.vertices; }, 0);

  // Where each simulated point takes its bones from.
  const { skeleton } = dress[0];
  const boneIndex = new Uint16Array(count * 4), boneWeight = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    let part = parts.length - 1;
    while (source[i] < starts[part]) part -= 1;
    const { skinIndex, skinWeight } = dress[part].geometry.attributes;
    for (let k = 0; k < 4; k++) {
      boneIndex[i * 4 + k] = skinIndex.getComponent(source[i] - starts[part], k);
      boneWeight[i * 4 + k] = skinWeight.getComponent(source[i] - starts[part], k);
    }
  }

  const width = 256, half = Math.ceil(count / width);
  const texels = new Float32Array(width * half * 2 * 4);      // offsets, then normals
  const texture = new THREE.DataTexture(texels, width, half * 2, THREE.RGBAFormat, THREE.FloatType);
  const toMesh = dress.map(() => ({ value: new THREE.Matrix3() }));
  const restore = [];
  dress.forEach((mesh, m) => {
    const n = parts[m].vertices, from = starts[m] * 4;
    mesh.geometry.setAttribute('fabricLink', new THREE.BufferAttribute(Float32Array.from(link.subarray(from, from + n * 4)), 4));
    mesh.geometry.setAttribute('fabricWeight', new THREE.BufferAttribute(linkWeight.slice(from, from + n * 4), 4, true));
    // The GLB's own points were already nudged off the skin once. Where the cloth
    // is free, start from the points the simulation knew instead.
    const position = mesh.geometry.attributes.position;
    const plain = new Float32Array(n * 3), loose = new Float32Array(n), glb = new THREE.Vector3(), point = new THREE.Vector3();
    const fromBind = mesh.bindMatrix.clone().invert();
    for (let i = 0; i < n; i++) {
      point.set(0, 0, 0);
      let total = 0, share = 0;
      for (let k = 0; k < 4; k++) {
        const w = linkWeight[from + i * 4 + k], p = link[from + i * 4 + k] * 3;
        point.x += w * rest[p]; point.y += w * rest[p + 1]; point.z += w * rest[p + 2];
        total += w;
        share += w * free[link[from + i * 4 + k]] / 255;
      }
      loose[i] = share / total;
      glb.fromBufferAttribute(position, i);
      point.divideScalar(total).applyMatrix4(fromBind).lerp(glb, 1 - loose[i]).toArray(plain, i * 3);
    }
    mesh.geometry.setAttribute('position', new THREE.BufferAttribute(plain, 3));
    mesh.geometry.setAttribute('fabricFree', new THREE.BufferAttribute(loose, 1));
    const original = mesh.material;
    const soft = original.clone();
    soft.onBeforeCompile = (shader) => {
      shader.uniforms.fabricPoints = { value: texture };
      shader.uniforms.fabricToMesh = toMesh[m];
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
attribute vec4 fabricLink;
attribute vec4 fabricWeight;
attribute float fabricFree;
uniform sampler2D fabricPoints;
uniform mat3 fabricToMesh;
vec3 fabricAt(int row) {
  vec3 sum = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    int i = int(fabricLink[k]);
    sum += fabricWeight[k] * texelFetch(fabricPoints, ivec2(i % ${width}, i / ${width} + row), 0).xyz;
  }
  return sum;
}`)
        .replace('#include <skinnormal_vertex>', `#include <skinnormal_vertex>
objectNormal = normalize(mix(normalize(objectNormal), normalize(fabricToMesh * fabricAt(${half})), fabricFree));`)
        .replace('#include <skinning_vertex>', `#include <skinning_vertex>
transformed += fabricToMesh * fabricAt(0);`)
        .replace('#include <project_vertex>', `#include <project_vertex>
vec4 fabricFront = projectionMatrix * vec4(mvPosition.xyz * (1.0 - ${ABOVE_SKIN} / max(length(mvPosition.xyz), 0.05)), 1.0);
gl_Position.z = fabricFront.z / fabricFront.w * gl_Position.w;`);
    };
    soft.customProgramCacheKey = () => 'remas-fabric';
    mesh.material = soft;
    restore.push(() => {
      soft.dispose();
      mesh.material = original;
      mesh.geometry.setAttribute('position', position);
      mesh.geometry.deleteAttribute('fabricLink');
      mesh.geometry.deleteAttribute('fabricWeight');
      mesh.geometry.deleteAttribute('fabricFree');
    });
  });

  const scratch = new THREE.Matrix4(), toRig = new THREE.Matrix4();
  const matrices = new Float32Array(skeleton.bones.length * 16);
  const skinned = new Float32Array(count * 3);
  const keys = new Map();         // the few solved moments around the current one

  function solve(frame) {
    const offset = new Float32Array(count * 3), normal = new Float32Array(count * 3);
    const row = amounts.subarray(frame * rank, (frame + 1) * rank);
    for (let i = 0; i < offset.length; i++) offset[i] = mean[i] * meanScale;
    for (let r = 0; r < rank; r++) {
      const amount = row[r] * shapeScale[r];
      if (!amount) continue;
      const shape = shapes.subarray(r * count * 3, (r + 1) * count * 3);
      for (let i = 0; i < offset.length; i++) offset[i] += shape[i] * amount;
    }
    // Folds show through the light on them, so work out which way they face.
    for (let f = 0; f < faces.length; f += 4) {
      const a = faces[f] * 3, b = faces[f + 1] * 3, c = faces[f + 2] * 3, d = faces[f + 3] * 3;
      const px = skinned[c] + offset[c] - skinned[a] - offset[a], py = skinned[c + 1] + offset[c + 1] - skinned[a + 1] - offset[a + 1],
        pz = skinned[c + 2] + offset[c + 2] - skinned[a + 2] - offset[a + 2];
      const e = d === c ? a : d;
      const qx = skinned[e] + offset[e] - skinned[b] - offset[b], qy = skinned[e + 1] + offset[e + 1] - skinned[b + 1] - offset[b + 1],
        qz = skinned[e + 2] + offset[e + 2] - skinned[b + 2] - offset[b + 2];
      const x = py * qz - pz * qy, y = pz * qx - px * qz, z = px * qy - py * qx;
      for (const p of [a, b, c, d]) { normal[p] += x; normal[p + 1] += y; normal[p + 2] += z; }
    }
    for (let i = 0; i < normal.length; i += 3) {
      const size = Math.hypot(normal[i], normal[i + 1], normal[i + 2]) || 1;
      normal[i] /= size; normal[i + 1] /= size; normal[i + 2] /= size;
    }
    return { offset, normal };
  }

  function readPose() {
    toRig.copy(rig.matrixWorld).invert();
    skeleton.bones.forEach((bone, i) => {
      scratch.multiplyMatrices(bone.matrixWorld, skeleton.boneInverses[i]).premultiply(toRig);
      matrices.set(scratch.elements, i * 16);
    });
    for (let i = 0; i < count; i++) {
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
      let sx = 0, sy = 0, sz = 0;
      for (let k = 0; k < 4; k++) {
        const w = boneWeight[i * 4 + k];
        if (!w) continue;
        const m = boneIndex[i * 4 + k] * 16;
        sx += w * (matrices[m] * x + matrices[m + 4] * y + matrices[m + 8] * z + matrices[m + 12]);
        sy += w * (matrices[m + 1] * x + matrices[m + 5] * y + matrices[m + 9] * z + matrices[m + 13]);
        sz += w * (matrices[m + 2] * x + matrices[m + 6] * y + matrices[m + 10] * z + matrices[m + 14]);
      }
      skinned[i * 3] = sx; skinned[i * 3 + 1] = sy; skinned[i * 3 + 2] = sz;
    }
  }

  let lying = null, lastSeconds = 0;
  return {
    texels, count, keys,
    // `seconds` into the performance; going back means it has started again.
    update(seconds) {
      if (seconds < lastSeconds - 1) lying = texels.slice();
      lastSeconds = seconds;
      let at = Math.max(0, seconds * fps);
      if (at > frames - 1) {
        // Past the end of the recording, sway back and forth through it.
        const span = Math.max(1, frames - 1 - FALL_SECONDS * fps);
        const beyond = (at - (frames - 1)) % (2 * span);
        at = Math.max(0, frames - 1 - (beyond < span ? beyond : 2 * span - beyond));
      }
      const from = Math.min(frames - 2, Math.floor(at)), t = at - from;
      const wanted = [from - 1, from, from + 1, from + 2].map((i) => Math.min(frames - 1, Math.max(0, i)));
      for (const key of keys.keys()) if (key < wanted[0] || key > wanted[3] + 1) keys.delete(key);
      const missing = [...new Set(wanted)].filter((key) => !keys.has(key));
      // Solve the next moment early, so the work is spread between frames.
      if (!missing.length && t > 0.5 && wanted[3] + 1 < frames && !keys.has(wanted[3] + 1)) missing.push(wanted[3] + 1);
      if (missing.length) readPose();
      for (const key of missing) keys.set(key, solve(key));
      const k = wanted.map((key) => keys.get(key));
      const t2 = t * t, t3 = t2 * t;
      const w = [-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1, -1.5 * t3 + 2 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2];
      const settle = lying ? Math.min(1, seconds / RESETTLE_SECONDS) : 1;
      const now = settle * settle * (3 - 2 * settle);
      const second = width * half * 4;
      for (let i = 0, p = 0; i < count; i++, p += 3) {
        for (let c = 0; c < 3; c++) {
          let o = w[0] * k[0].offset[p + c] + w[1] * k[1].offset[p + c] + w[2] * k[2].offset[p + c] + w[3] * k[3].offset[p + c];
          let n = k[1].normal[p + c] * (1 - t) + k[2].normal[p + c] * t;
          if (now < 1) {
            o = lying[i * 4 + c] * (1 - now) + o * now;
            n = lying[second + i * 4 + c] * (1 - now) + n * now;
          }
          texels[i * 4 + c] = o;
          texels[second + i * 4 + c] = n;
        }
      }
      if (now >= 1) lying = null;
      texture.needsUpdate = true;
      dress.forEach((mesh, m) => {
        toMesh[m].value.setFromMatrix4(scratch.copy(mesh.matrixWorld).invert().multiply(rig.matrixWorld));
      });
    },
    dispose() { for (const undo of restore.splice(0)) undo(); texture.dispose(); keys.clear(); },
  };
}
