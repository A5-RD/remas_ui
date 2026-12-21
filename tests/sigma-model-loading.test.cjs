const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../sigma.html'), 'utf8');
const start = source.indexOf('    function loadModelFromURL(');
const end = source.indexOf('    // Tell parent we are ready', start);
assert.ok(start >= 0 && end > start);

function harness() {
  const messages = [];
  const c = {
    loadedModels: new Map(), activeModelLoads: new Map(),
    loadingOverlay: { style: {}, textContent: '' }, dropHint: { style: {} },
    modelListEl: { textContent: '', children: [] },
    scene: { add() {}, remove() { throw new Error('existing scene was removed'); } },
    livePreview: { modelRemoved() {} }, setStatus() {}, addModelTag() {}, publishSceneState() {},
    normalizeTransform: () => null, centerAndScale() {}, applyReferenceCamera() {},
    console: { error() {} },
    window: { location: { origin: 'http://localhost' }, parent: { postMessage: (m) => messages.push(m) } },
    gltfLoader: { load(_url, done, progress, error) { c.done = done; c.progress = progress; c.error = error; } },
    objLoader: { load() {} },
  };
  vm.createContext(c);
  vm.runInContext(source.slice(start, end) + '\nthis.load = loadModelFromURL;', c);
  return { c, messages };
}

test('loading reports byte progress and processing', () => {
  const { c, messages } = harness();
  c.load('/preview', 'preview.glb', null, 1);
  c.progress({ lengthComputable: true, loaded: 1, total: 2 });
  assert.match(c.loadingOverlay.textContent, /50% downloaded/);
  assert.equal(messages.at(-1).type, 'sigma-model-progress');
  c.progress({ lengthComputable: true, loaded: 2, total: 2 });
  assert.match(c.loadingOverlay.textContent, /processing/);
});

test('automatic preview cannot replace a scene changed during loading', () => {
  const { c, messages } = harness();
  c.load('/preview', 'preview.glb', { onlyIfEmpty: true, replaceScene: true }, 2);
  c.loadedModels.set('user.glb', {});
  c.done({ scene: { userData: {} } });
  assert.equal(c.loadedModels.has('user.glb'), true);
  assert.equal(messages.at(-1).type, 'sigma-model-error');
  assert.match(messages.at(-1).detail, /existing models were preserved/);
});

test('seated preview replaces only the specified unchanged models', () => {
  const { c, messages } = harness();
  const standing = {};
  const chair = {};
  const removed = [];
  c.scene.remove = object => removed.push(object);
  c.loadedModels.set('standing.glb', standing);
  c.loadedModels.set('chair.glb', chair);
  c.load('/preview', 'preview.glb', { replaceFilenames: ['standing.glb'], fitView: false }, 5);
  c.done({ scene: { userData: {} } });
  assert.deepEqual(removed, [standing]);
  assert.equal(c.loadedModels.has('standing.glb'), false);
  assert.equal(c.loadedModels.get('chair.glb'), chair);
  assert.equal(c.loadedModels.has('preview.glb'), true);
  assert.equal(messages.at(-1).type, 'sigma-model-loaded');
});

test('a replaced-in-flight model is not removed by a stale preview', () => {
  const { c } = harness();
  const newer = {};
  c.loadedModels.set('standing.glb', {});
  c.load('/preview', 'preview.glb', { replaceFilenames: ['standing.glb'], fitView: false }, 6);
  c.loadedModels.set('standing.glb', newer);
  c.done({ scene: { userData: {} } });
  assert.equal(c.loadedModels.get('standing.glb'), newer);
});

test('cancelled requests cannot add a late model', () => {
  const { c, messages } = harness();
  c.load('/preview', 'preview.glb', null, 3);
  c.activeModelLoads.get(3).cancelled = true;
  c.done({ scene: { userData: {} } });
  assert.equal(c.loadedModels.size, 0);
  assert.equal(messages.length, 0);
});

test('unsupported models report a terminal error', () => {
  const { c, messages } = harness();
  c.load('/model', 'model.unsupported', null, 4);
  assert.equal(messages.at(-1).type, 'sigma-model-error');
  assert.match(messages.at(-1).detail, /not supported/);
});

test('a starting pose is applied before the model joins the scene, and a failure adds nothing', () => {
  const { c, messages } = harness();
  const order = [];
  c.scene.add = () => order.push('add');
  c.livePreview.pose = () => order.push('pose');
  c.load('/ava', 'ava.glb', { startPose: {}, fitView: false }, 7);
  c.done({ scene: { userData: {} } });
  assert.deepEqual(order, ['pose', 'add']);
  c.livePreview.pose = () => { throw new Error('missing bones'); };
  c.loadedModels.clear();
  c.load('/ava', 'ava.glb', { startPose: {}, fitView: false }, 8);
  c.done({ scene: { userData: {} } });
  assert.equal(c.loadedModels.size, 0);
  assert.equal(messages.at(-1).type, 'sigma-model-error');
  assert.match(messages.at(-1).detail, /missing bones/);
});
