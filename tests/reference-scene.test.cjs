const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../simulation.js'), 'utf8');
const start = source.indexOf('  function sanitizeInitialSceneTransform(');
const end = source.indexOf('  function resolvePresetObjectFilename(', start);
assert.ok(start >= 0 && end > start);
const context = vm.createContext({});
vm.runInContext(source.slice(start, end) + '\nthis.isReferenceScene = isReferenceScene; this.merge = mergeSceneObjectsForSimulation;', context);
const identity = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
const piano = { position: [1.85, 1.2, 0], rotation: [0, 0, -1.57], scale: [1.2, 1.2, 1.2] };
const blend = 'Grand_Piano_Full_rigged_rev_02_audio_static.blend';
const glb = blend.replace('.blend', '.glb');
const scene = { avatar: identity, objects: { [blend]: piano, [glb]: piano } };

test('reference proxy is restricted to the reference transforms and objects', () => {
  assert.ok(context.isReferenceScene(scene));
  assert.ok(!context.isReferenceScene({ ...scene, avatar: { ...identity, scale: [2, 2, 2] } }));
  assert.ok(!context.isReferenceScene({ ...scene, objects: { ...scene.objects, 'chair.glb': identity } }));
});

test('backend receives one piano blend with preset transform and no preview avatar', () => {
  const config = { default: 'frame', presets: { frame: { initial_scene: scene } } };
  const result = context.merge(config, [{ filename: 'ava_piano_reference_frame1.glb' }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].filename, blend);
  assert.deepEqual(Array.from(result[0].scale), [1.2, 1.2, 1.2]);
});