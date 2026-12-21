import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Import as a module without requiring a package-wide module configuration.
const source = await readFile(new URL('../sigma-live.js', import.meta.url), 'utf8');
const REAL = await import('../vendor/three/build/three.module.js').catch(() => import('../vendor/three/three.module.js'));
const asModule = (text) => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`;
const soft = asModule(await readFile(new URL('../sigma-soft.js', import.meta.url), 'utf8'));
const { createSoftParts } = await import(soft);
const fabricModule = asModule(await readFile(new URL('../sigma-fabric.js', import.meta.url), 'utf8'));
const { createFabric, openFabric } = await import(fabricModule);
const { createLivePreview } = await import(asModule(source.replace(/'\.\/sigma-soft\.js[^']*'/, `'${soft}'`)
  .replace(/'\.\/sigma-fabric\.js[^']*'/, `'${fabricModule}'`)));

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); }
  clone() { return new Vector3(this.x, this.y, this.z); }
  copy(v) { Object.assign(this, { x: v.x, y: v.y, z: v.z }); return this; }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
}
class Quaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); }
  clone() { return new Quaternion(this.x, this.y, this.z, this.w); }
  copy(q) { Object.assign(this, { x: q.x, y: q.y, z: q.z, w: q.w }); return this; }
  invert() { this.x *= -1; this.y *= -1; this.z *= -1; return this; }
  setFromAxisAngle(v, angle) { const s = Math.sin(angle / 2); return this.copy(new Quaternion(v.x * s, v.y * s, v.z * s, Math.cos(angle / 2))); }
  setFromEuler(e) {
    const [x, y, z] = [e.x, e.y, e.z].map((v) => v / 2);
    return this.copy(new Quaternion(
      Math.sin(x) * Math.cos(y) * Math.cos(z) + Math.cos(x) * Math.sin(y) * Math.sin(z),
      Math.cos(x) * Math.sin(y) * Math.cos(z) - Math.sin(x) * Math.cos(y) * Math.sin(z),
      Math.cos(x) * Math.cos(y) * Math.sin(z) + Math.sin(x) * Math.sin(y) * Math.cos(z),
      Math.cos(x) * Math.cos(y) * Math.cos(z) - Math.sin(x) * Math.sin(y) * Math.sin(z)));
  }
  multiply(q) {
    const { x, y, z, w } = this;
    return this.copy(new Quaternion(w*q.x + x*q.w + y*q.z - z*q.y, w*q.y - x*q.z + y*q.w + z*q.x,
      w*q.z + x*q.y - y*q.x + z*q.w, w*q.w - x*q.x - y*q.y - z*q.z));
  }
  premultiply(q) { return this.copy(q.clone().multiply(this)); }
}
class Euler { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }
const THREE = { Vector3, Quaternion, Euler };
const bone = (name) => ({ name, isBone: true, position: new Vector3(1, 2, 3), quaternion: new Quaternion() });
const rig = (...bones) => ({ position: new Vector3(), traverse: (visit) => bones.forEach(visit) });
const track = (property, aliases, a, b) => ({ property, aliases, keyframes: [{ frame: 1, value: a }, { frame: 13, value: b }] });
const payload = (tracks) => ({ version: 1, plan: { frame_start: 1, frame_end: 13, fps: 12, bone_motions: tracks } });

function fixture(bones = [bone('hand.L')]) {
  const model = rig(...bones);
  const models = new Map([['avatar.glb', model]]);
  const messages = [];
  return { bones, model, models, messages, preview: createLivePreview(THREE, () => models, (...args) => messages.push(args)) };
}

test('requires confirmation, one rig, supported version and valid tracks', () => {
  const { preview, models } = fixture();
  const p = payload([track('location', ['hand.L'], [0, 0, 0], [1, 2, 3])]);
  assert.throws(() => preview.start(p, 'a', false), /confirmed/);
  assert.throws(() => preview.start({ ...p, version: 2 }, 'a', true), /unsupported/);
  assert.throws(() => preview.start(payload([track('scale', ['hand.L'], [0, 0, 0], [1, 2, 3])]), 'a', true), /unsupported/);
  models.clear();
  assert.throws(() => preview.start(p, 'a', true), /No rigged/);
  models.set('a.glb', rig(bone('hand.L')));
  models.set('b.glb', rig(bone('hand.L')));
  assert.throws(() => preview.start(p, 'a', true), /Multiple/);
});

test('exact ordered aliases, interpolation, axis conversion, freezing and restoration', () => {
  const { preview, bones: [hand], messages } = fixture();
  const p = payload([
    track('location', ['not-present', 'hand.L'], [0, 0, 0], [2, 4, 6]),
    track('rotation_euler', ['hand.L'], [0, 0, 0], [0, 0, Math.PI]),
    track('location', ['missing'], [0, 0, 0], [1, 1, 1]),
  ]);
  const before = performance.now();
  preview.start(p, 'req', true);
  assert.match(messages[0][2], /Missing bones: missing/);
  preview.update(before + 2000);
  assert.deepEqual(hand.position, new Vector3(3, 8, -1));
  assert.ok(Math.abs(Math.abs(hand.quaternion.y) - 1) < 1e-8);
  assert.match(messages.at(-1)[2], /frozen/);
  const frozen = hand.quaternion.clone();
  preview.update(before + 10000);
  assert.deepEqual(hand.quaternion, frozen);
  preview.stop();
  assert.deepEqual(hand.position, new Vector3(1, 2, 3));
  assert.deepEqual(hand.quaternion, new Quaternion());
});

test('removing the animated model restores it and reports the error', () => {
  const { preview, bones: [hand], model, messages } = fixture();
  preview.start(payload([track('location', ['hand.L'], [1, 2, 3], [1, 2, 3])]), 'req', true);
  preview.update(performance.now());
  assert.notDeepEqual(hand.position, new Vector3(1, 2, 3));
  preview.modelRemoved(model);
  assert.deepEqual(hand.position, new Vector3(1, 2, 3));
  assert.equal(messages.at(-1)[1], 'error');
});

test('samples intermediate frames relative to the original position and quaternion', () => {
  const { preview, bones: [hand] } = fixture();
  hand.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 3);
  const rest = hand.quaternion.clone();
  const start = performance.now();
  preview.start(payload([
    track('location', ['hand.L'], [0, 0, 0], [2, 4, 6]),
    track('rotation_euler', ['hand.L'], [0, 0, 0], [0, 0, 0]),
  ]), 'req', true);
  preview.update(start + 500);
  assert.ok(Math.abs(hand.position.x - 2) < 0.01);
  assert.ok(Math.abs(hand.position.y - 5) < 0.01);
  assert.ok(Math.abs(hand.position.z - 1) < 0.01);
  for (const component of ['x', 'y', 'z', 'w']) assert.ok(Math.abs(hand.quaternion[component] - rest[component]) < 1e-8);
  preview.stop();
  assert.deepEqual(hand.quaternion, rest);
});

test('ambiguous and missing bone names are surfaced', () => {
  const duplicate = fixture([bone('same'), bone('same')]);
  assert.throws(() => duplicate.preview.start(payload([track('location', ['same'], [0,0,0], [0,0,0])]), 'x', true), /Ambiguous/);
  const missing = fixture();
  assert.throws(() => missing.preview.start(payload([track('location', ['HAND.L'], [0,0,0], [0,0,0])]), 'x', true), /Missing: HAND.L/);
});

// Real three.js from here on: these check the matrices the renderer will use.
function skinnedModel(names = ['DEF-a.L', 'DEF-b.L']) {
  const model = new REAL.Group();
  model.position.set(5, 0, 0);
  const bones = names.map((name) => {
    const node = new REAL.Bone();
    node.name = name.replace('.', '');
    node.userData.name = name;
    return node;
  });
  bones[0].position.set(0, 1, 0);
  bones.slice(1).forEach((node, i) => { node.position.set(0, 1, 0); node.rotation.z = 0.4; bones[i].add(node); });
  const mesh = new REAL.SkinnedMesh(new REAL.BufferGeometry(), new REAL.MeshBasicMaterial());
  const local = new REAL.Group();
  local.add(bones[0]);
  local.updateMatrixWorld(true);
  const skeleton = new REAL.Skeleton(bones);
  model.add(bones[0], mesh);
  mesh.bind(skeleton, new REAL.Matrix4());
  model.updateMatrixWorld(true);
  return { model, mesh, bones, skeleton };
}
const row = (x, y = 0) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, 0];
const motionPayload = () => ({ version: 1,
  plan: { frame_start: 1, frame_end: 13, fps: 12, bone_motions: [],
    root_motion: { space: 'world_offset_meters', keyframes: [{ frame: 1, value: [0, 0, 0] }, { frame: 13, value: [0, 0, 2] }] } },
  motion: { version: 1, space: 'armature_deform_y_up', bones: ['DEF-b.L', 'DEF-a.L'], frames: [1, 13],
    matrices: [[...row(1), ...row(0)], [...row(3), ...row(0, 4)]] } });

test('Blender motion lands exactly on its deformation through a render update, then holds the starting pose', () => {
  const { model, mesh, bones, skeleton } = skinnedModel();
  model.visible = false;
  const messages = [];
  const preview = createLivePreview(REAL, () => new Map([['ava.glb', model]]), (...args) => messages.push(args));
  const point = (index) => {
    model.updateMatrixWorld(true); // what renderer.render does; it must not undo the motion
    return new REAL.Vector3().applyMatrix4(skeleton.boneInverses[index]).applyMatrix4(bones[index].matrixWorld).toArray()
      .map((value) => Math.round(value * 1e4) / 1e4);
  };
  preview.start(motionPayload(), 'req', true);
  assert.equal(model.visible, true);
  assert.equal(mesh.frustumCulled, false);
  assert.deepEqual(point(1), [6, 0, 0]);
  preview.update(performance.now() + 60000);
  assert.deepEqual(point(1), [8, 2, 0]);
  assert.deepEqual(point(0), [5, 6, 0]);
  assert.match(messages.at(-1)[2], /Motion finished/);
  preview.stop();
  assert.deepEqual(point(1), [6, 0, 0]);
});

test('a repeating motion keeps moving until Stop and returns smoothly to its start', () => {
  const { model, bones, skeleton } = skinnedModel();
  const messages = [];
  const preview = createLivePreview(REAL, () => new Map([['ava.glb', model]]), (...args) => messages.push(args));
  const x = () => new REAL.Vector3().applyMatrix4(skeleton.boneInverses[1]).applyMatrix4(bones[1].matrixWorld).x;
  const payload = { ...motionPayload(), repeat: true };
  payload.plan.root_motion = null;
  const now = performance.now;
  try {
    performance.now = () => 0;
    preview.start(payload, 'req', true);
  } finally { performance.now = now; }
  assert.match(messages.at(-1)[2], /on repeat/);
  assert.equal(messages.at(-1)[3], true, 'the clock runs while playing');
  // One second of motion (x 6 to 8), then half a second easing back.
  for (const [ms, expected] of [[0, 6], [500, 7], [1000, 8], [1250, 7], [1500, 6], [2000, 7], [180500, 7]]) {
    preview.update(ms);
    assert.ok(Math.abs(x() - expected) < 1e-6, `${ms} ms: ${x()}`);
  }
  assert.equal(messages.length, 1);
  preview.stop();
  assert.ok(Math.abs(x() - 6) < 1e-6);
  preview.start({ ...motionPayload(), repeat: true }, 'walk', true);
  preview.update(performance.now() + 60000);
  assert.match(messages.at(-1)[2], /Motion finished/, 'a walk plays once instead of snapping back');
  assert.equal(messages.at(-1)[3], false, 'the clock stops when the motion ends');
});

test('a starting pose is shown without a motion and survives render updates', () => {
  const { model, bones, skeleton } = skinnedModel();
  const preview = createLivePreview(REAL, () => new Map([['ava.glb', model]]), () => {});
  const { motion } = motionPayload();
  assert.equal(preview.isPosed(model), false);
  preview.pose('ava.glb', model, { ...motion, frames: [1], matrices: [motion.matrices[0]] });
  model.updateMatrixWorld(true);
  const point = new REAL.Vector3().applyMatrix4(skeleton.boneInverses[1]).applyMatrix4(bones[1].matrixWorld);
  assert.ok(point.distanceTo(new REAL.Vector3(6, 0, 0)) < 1e-6);
  assert.equal(preview.isPosed(model), true);
  assert.throws(() => preview.pose('ava.glb', skinnedModel(['DEF-a.L']).model, { ...motion, frames: [1], matrices: [motion.matrices[0]] }), /missing DEF-b/);
});

test('Blender motion is refused on incomplete, ambiguous or malformed input', () => {
  const one = skinnedModel().model;
  const start = (models, change = () => {}) => {
    const payload = motionPayload();
    change(payload);
    return () => createLivePreview(REAL, () => new Map(models), () => {}).start(payload, 'req', true);
  };
  assert.throws(start([]), /No model in Sigma matches/);
  assert.throws(start([['ava.glb', skinnedModel(['DEF-a.L']).model]]), /missing DEF-b\.L/);
  assert.throws(start([['a.glb', one], ['b.glb', skinnedModel().model]]), /Multiple models/);
  assert.throws(start([['a.glb', one]], (p) => p.motion.matrices[0].pop()), /Invalid/);
  assert.throws(start([['a.glb', one]], (p) => { p.motion.frames = [1, 12]; }), /Invalid/);
  assert.throws(start([['a.glb', one]], (p) => { p.motion.space = 'other'; }), /Invalid/);
});

const packed = (rows) => Buffer.from(Int16Array.from(rows.flatMap((r) => r.map((v, i) => v - (i ? r[i - 1] : 0)))).buffer).toString('base64');
const performancePayload = () => ({ version: 1, repeat: true,
  plan: { frame_start: 1, frame_end: 72, fps: 12, bone_motions: [], root_motion: null },
  motion: { version: 2, space: 'armature_deform_y_up', bones: ['DEF-b.L', 'DEF-a.L'], fps: 24, samples: 49, scale: 0.001,
    first: [...row(1), ...row(0)], moving: [3], steps: packed([Array.from({ length: 49 }, (_, i) => 1000 + i * 10)]),
    keys: [{ node: 'Key.060', midi: 60 }], key_scale: 1e-5, key_steps: packed([Array.from({ length: 49 }, (_, i) => (i === 24 ? -1500 : 0))]),
    sound: { id: 'piece', start_seconds: 0.5, duration_seconds: 1.5 } } });

function pianoModel() {
  const piano = new REAL.Group();
  piano.rotation.z = Math.PI / 2;
  piano.scale.setScalar(2);
  const key = new REAL.Object3D();
  key.name = 'Key060';
  key.userData.name = 'Key.060';
  key.position.set(1, 2, 3);
  piano.add(key);
  return { piano, key };
}

test('a piano performance waits for its sound, follows it, presses keys straight down and restores them', async () => {
  const { model } = skinnedModel();
  const { piano, key } = pianoModel();
  const messages = [], played = [];
  let heard = null, stops = 0, load;
  const sound = { ready: () => new Promise((resolve) => { load = resolve; }), play: (...args) => played.push(args),
    position: () => heard, stop: () => { stops += 1; } };
  const preview = createLivePreview(REAL, () => new Map([['ava.glb', model], ['piano.glb', piano]]), (...args) => messages.push(args), sound);
  const height = () => key.getWorldPosition(new REAL.Vector3()).y;
  piano.updateMatrixWorld(true);
  const rest = height();
  preview.start(performancePayload(), 'req', true);
  assert.match(messages.at(-1)[2], /playing the piano.*repeats/);
  preview.update(performance.now() + 1000);
  assert.equal(height(), rest, 'nothing moves before the sound is ready');
  await new Promise((resolve) => setTimeout(resolve));
  load('buffer');
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(played, [['buffer', 0.5, 1.5]]);
  heard = 0.5;        // one second into the motion, wherever the page clock is
  preview.update(performance.now() + 40);
  assert.ok(Math.abs(height() - rest + 0.015) < 1e-6, `${height() - rest}`);
  heard = null;
  preview.update(performance.now() + 60000);
  assert.equal(played.length, 2, 'the sound restarts with each repeat');
  preview.stop();
  assert.deepEqual(key.position.toArray(), [1, 2, 3]);
  assert.equal(stops, 1);
});

test('a performance still plays, and says so, when sound is unavailable', async () => {
  const { model } = skinnedModel();
  const { piano } = pianoModel();
  const messages = [];
  const sound = { ready: () => Promise.reject(new Error('blocked')), play: assert.fail, position: () => null, stop() {} };
  const preview = createLivePreview(REAL, () => new Map([['ava.glb', model], ['piano.glb', piano]]), (...args) => messages.push(args), sound);
  preview.start(performancePayload(), 'req', true);
  await new Promise((resolve) => setTimeout(resolve));
  assert.match(messages.at(-1)[2], /without sound.*blocked/);
  preview.stop();
  assert.throws(() => createLivePreview(REAL, () => new Map([['ava.glb', model]]), () => {}).start(performancePayload(), 'r', true), /does not have the keys/);
  const broken = performancePayload();
  broken.motion.samples = 50;
  assert.throws(() => preview.start(broken, 'r', true), /Invalid or unsupported/);
});

test('loose parts lag, sag and settle within reach while held parts stay put', () => {
  // A strip hanging from a bone at the waist; the anchors hold its top edge.
  const geometry = new REAL.PlaneGeometry(0.2, 0.6, 8, 24).translate(0, 0.7, 0);
  const count = geometry.attributes.position.count;
  geometry.setAttribute('skinIndex', new REAL.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
  geometry.setAttribute('skinWeight', new REAL.Float32BufferAttribute(Array.from({ length: count }, () => [1, 0, 0, 0]).flat(), 4));
  const rig = new REAL.Group(), bone = new REAL.Bone();
  const material = new REAL.MeshStandardMaterial();
  const mesh = new REAL.SkinnedMesh(geometry, material);
  mesh.name = 'BeltedShirtDress_1';
  rig.add(bone, mesh);
  mesh.bind(new REAL.Skeleton([bone]));
  const spots = [], held = [];
  for (let i = 0; i < count; i++) {
    const y = geometry.attributes.position.getY(i);
    spots.push(geometry.attributes.position.getX(i), y, 0);
    held.push(y > 0.9 ? 255 : 0);
  }
  const base64 = (array) => Buffer.from(array.buffer).toString('base64');
  const soft = createSoftParts(REAL, rig, [mesh], { dress: { object: 'BeltedShirtDress', point_scale: 1e-4,
    points: base64(Int16Array.from(spots, (v) => Math.round(v * 1e4))), held: base64(Uint8Array.from(held)) } });
  assert.equal(soft.parts.length, 1);
  assert.notEqual(mesh.material, material);
  const [part] = soft.parts;
  const far = () => Array.from({ length: part.count }, (_, i) => Math.hypot(...[0, 1, 2].map((c) => part.place[i * 3 + c] - part.goal[i * 3 + c])));
  let most = 0;
  for (let frame = 0; frame < 600; frame++) {
    bone.position.x = 0.1 * Math.sin(frame / 10);
    rig.updateMatrixWorld(true);
    soft.update(1 / 60);
    far().forEach((distance, i) => {
      assert.ok(distance <= part.settings.reach * part.loose[i] + 1e-6 || part.loose[i] < 0.01, 'stays within reach');
      if (part.loose[i] < 0.01) assert.ok(distance < 1e-6, 'held cloth follows the body');
      most = Math.max(most, distance);
    });
  }
  assert.ok(most > 0.02, `the hem visibly moves (${most})`);
  soft.dispose();
  assert.equal(mesh.material, material);
  assert.equal(geometry.attributes.softLink, undefined);
});

// Four points of cloth, the first fastened, whose only shape lifts them one unit up.
function clothFile() {
  const arrays = {
    rest: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1), source: Uint32Array.of(0, 1, 2, 3),
    shapeScale: Float32Array.of(1 / 100), amounts: Float32Array.of(0, 1, 2, 3, 4),
    link: Uint16Array.from([0, 1, 2, 3].flatMap((i) => [i, 0, 0, 0])), faces: Uint16Array.of(0, 3, 2, 1),
    mean: new Int16Array(12), linkWeight: Uint8Array.from([0, 1, 2, 3].flatMap(() => [255, 0, 0, 0])),
    free: Uint8Array.of(0, 255, 255, 255), shapes: Int8Array.of(0, 0, 0, 0, 100, 0, 0, 100, 0, 0, 100, 0),
  };
  const types = { Float32Array: 'f4', Uint32Array: 'u4', Uint16Array: 'u2', Int16Array: 'i2', Uint8Array: 'u1', Int8Array: 'i1' };
  const header = { version: 1, fps: 2, frames: 5, points: 4, rank: 1, meanScale: 1, parts: [{ material: 'skirt', vertices: 4 }], arrays: {} };
  const body = [];
  let size = 0;
  for (const [name, array] of Object.entries(arrays)) {
    header.arrays[name] = { type: types[array.constructor.name], offset: size, length: array.length };
    const padded = Buffer.alloc(Math.ceil(array.byteLength / 4) * 4);
    Buffer.from(array.buffer).copy(padded);
    body.push(padded);
    size += padded.length;
  }
  let text = JSON.stringify(header);
  text = text.padEnd(Math.ceil(text.length / 4) * 4);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(text.length);
  const file = Buffer.concat([length, Buffer.from(text), ...body]);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
}

function clothMesh(rig) {
  const geometry = new REAL.BufferGeometry();
  geometry.setAttribute('position', new REAL.Float32BufferAttribute([0, 0.5, 0, 1, 0.5, 0, 1, 0.5, 1, 0, 0.5, 1], 3));
  geometry.setAttribute('skinIndex', new REAL.Uint16BufferAttribute(new Uint16Array(16), 4));
  geometry.setAttribute('skinWeight', new REAL.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const bone = new REAL.Bone();
  const mesh = new REAL.SkinnedMesh(geometry, new REAL.MeshStandardMaterial({ name: 'skirt' }));
  rig.add(bone, mesh);
  mesh.bind(new REAL.Skeleton([bone]));
  rig.updateMatrixWorld(true);
  return mesh;
}

test('the simulated dress follows its recording, stays fastened, eases on a repeat and is restored', () => {
  const rig = new REAL.Group();
  const mesh = clothMesh(rig);
  const { material } = mesh, { position } = mesh.geometry.attributes;
  const fabric = createFabric(REAL, rig, [mesh], openFabric(clothFile()));
  // Fastened points keep the garment's shape; free ones start where the simulation did.
  assert.deepEqual([...mesh.geometry.attributes.position.array], [0, 0.5, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]);
  const height = (point) => fabric.texels[point * 4 + 1];
  fabric.update(0.75);      // between two recorded moments
  assert.equal(height(0), 0);
  assert.ok(Math.abs(height(1) - 1.5) < 1e-5, `${height(1)}`);
  fabric.update(2);
  assert.ok(Math.abs(height(1) - 4) < 1e-5);
  fabric.update(2.25);      // past the end it turns back instead of freezing
  assert.ok(Math.abs(height(1) - 3.5) < 0.1, `${height(1)}`);
  fabric.update(2);
  assert.ok([...fabric.texels].every(Number.isFinite));
  fabric.update(0);         // the piece starts again: no jump
  assert.ok(Math.abs(height(1) - 4) < 1e-5, `${height(1)}`);
  assert.ok(fabric.keys.size < 10, 'only nearby moments are kept');
  fabric.dispose();
  assert.equal(mesh.material, material);
  assert.equal(mesh.geometry.attributes.position, position);
  assert.deepEqual(Object.keys(mesh.geometry.attributes).sort(), ['position', 'skinIndex', 'skinWeight']);
  mesh.material.name = 'another dress';
  assert.equal(createFabric(REAL, rig, [mesh], openFabric(clothFile())), null);
});

test('a performance waits for the dress and plays without it if it cannot load', async () => {
  for (const load of [() => Promise.resolve(openFabric(clothFile())), () => Promise.reject(new Error('offline'))]) {
    const { model } = skinnedModel();
    const { piano } = pianoModel();
    const warn = console.warn;
    console.warn = () => {};
    const played = [];
    const sound = { ready: () => Promise.resolve('buffer'), play: (...args) => played.push(args), position: () => 0, stop() {} };
    const preview = createLivePreview(REAL, () => new Map([['ava.glb', model], ['piano.glb', piano]]), () => {}, sound, load);
    preview.start(performancePayload(), 'req', true);
    assert.equal(played.length, 0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    console.warn = warn;
    assert.equal(played.length, 1);
    preview.update(performance.now() + 100);
    preview.stop();
  }
});
