const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '../simulation.js'), 'utf8');
const start = source.indexOf('  function sanitizeInitialSceneTransform(');
const end = source.indexOf('  function resolvePresetObjectFilename(', start);
assert.ok(start >= 0 && end > start);
const context = vm.createContext({ crypto: webcrypto, TextEncoder, Uint8Array });
vm.runInContext(source.slice(start, end) + '\nthis.isReferenceScene = isReferenceScene; this.merge = mergeSceneObjectsForSimulation; this.matchesReferencePose = matchesReferencePose;', context);
const identity = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
const piano = { position: [1.85, 1.2, 0], rotation: [0, 0, -1.57], scale: [1.2, 1.2, 1.2] };
const blend = 'Grand_Piano_Full_rigged_rev_02_audio_static.blend';
const glb = blend.replace('.blend', '.glb');
const scene = {
  avatar: { position: [-0.231956616, 1.178969979, -0.429554999], rotation: [0, 0, 1.535679817], scale: [1, 1, 1] },
  objects: { [blend]: piano, [glb]: piano },
  environment: {
    [`${blend}::Bench`]: { position: [0.015523076057434082, -1.4031533002853394, -1.5971106392953516e-7], rotation: [0, 0, -3.4481383026641055e-11], scale: [0.42202237248420715, 0.3349383771419525, 0.3349383771419525] },
    [`${blend}::Keys_White_Rigged.028`]: { position: [0.0102614164352417, -1.099737524986267, 0.6585258841514587], rotation: [0, 0, 0], scale: [0.008293287828564644, 0.006610400974750519, 0.006610400974750519] },
  },
};

test('reference proxy is restricted to the reference transforms and objects', () => {
  assert.ok(context.isReferenceScene(scene));
  assert.ok(!context.isReferenceScene({ ...scene, avatar: { ...identity, scale: [2, 2, 2] } }));
  assert.ok(!context.isReferenceScene({ ...scene, objects: { ...scene.objects, 'chair.glb': identity } }));
  assert.ok(!context.isReferenceScene({ ...scene, objects: { ...scene.objects, [glb]: { ...piano, position: [9, 0, 0] } } }));
  const bench = `${blend}::Bench`;
  assert.ok(!context.isReferenceScene({ ...scene, environment: { ...scene.environment, [bench]: identity } }));
  assert.ok(!context.isReferenceScene({ ...scene, environment: { ...scene.environment, 'another-part': identity } }));
});

test('backend receives one piano blend with preset transform and no preview avatar', () => {
  const config = { default: 'frame', presets: { frame: { initial_scene: scene } } };
  const result = context.merge(config, [{ filename: 'ava_piano_reference_frame1.glb' }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].filename, blend);
  assert.deepEqual(Array.from(result[0].scale), [1.2, 1.2, 1.2]);
});

test('baked preview matches the preset posture and rejects posture edits', async () => {
  const presetPath = path.join(__dirname, '../../REMAS/src/visualization/object_presets.json');
  const pose = JSON.parse(fs.readFileSync(presetPath, 'utf8')).presets.frame.initial_scene.avatar_pose;
  assert.equal(await context.matchesReferencePose(pose), true);
  pose.bones['hand_ik.L'].location[0] += 0.125;
  assert.equal(await context.matchesReferencePose(pose), false);
});

test('required reference loading never falls back to an unposed avatar', async () => {
  const start = source.indexOf('  async function applyScenePresetObjectsToSigma(');
  const end = source.indexOf('  async function resolveStoragePathUrl(', start);
  assert.ok(start >= 0 && end > start);
  let loadOptions, removeMessages = 0;
  const c = vm.createContext({
    auth: { currentUser: { email: 'user@example.com' } },
    normalizeUserKey: (value) => value,
    ensureObjectCatalogLoadedForPreset: async () => {},
    isReferenceScene: () => true, matchesReferencePose: async () => true,
    availableObjectFilenames: ['ava_piano_reference_frame1.glb'],
    referencePreviewFilename: 'ava_piano_reference_frame1.glb', referencePreviewLoading: false,
    ref: (_storage, value) => value, storage: {}, getDownloadURL: async () => 'reference-url',
    sigmaBtn: { click() {} }, simulationSession: {},
    loadObjectInSigma: async (_url, _filename, options) => { loadOptions = options; },
    document: { getElementById: () => ({ contentWindow: { postMessage() { removeMessages++; } } }) },
    console: { warn() {} },
  });
  vm.runInContext(source.slice(start, end) + '\nthis.apply = applyScenePresetObjectsToSigma;', c);
  const config = { default: 'frame', presets: [{ id: 'frame', initial_scene: { avatar_pose: {} } }] };
  await c.apply(config, { requireReference: true, replaceFilenames: ['ava.glb'] });
  assert.equal(loadOptions.replaceScene, false);
  assert.deepEqual(Array.from(loadOptions.replaceFilenames), ['ava.glb']);
  assert.equal(loadOptions.onlyIfEmpty, false);
  c.loadObjectInSigma = async () => { throw new Error('failed download'); };
  await assert.rejects(c.apply(config, { requireReference: true, replaceFilenames: ['ava.glb'] }), /failed download/);
  c.availableObjectFilenames.length = 0;
  await assert.rejects(c.apply(config, { requireReference: true }), /reference asset is not available/);
  assert.equal(removeMessages, 0);
});