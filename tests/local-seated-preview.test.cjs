const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../simulation.js'), 'utf8');
const start = source.indexOf('  let localSeatedPreviewStarted = false;');
const end = source.indexOf('  function sanitizeInitialSceneTransform(', start);
assert.ok(start >= 0 && end > start);

function harness(states = [[], []]) {
  const user = { uid: 'local' };
  const config = { default: 'frame', presets: [{ id: 'frame', initial_scene: {} }] };
  const c = {
    isLocal: true, auth: { currentUser: user }, simulationSession: null,
    requestSigmaSceneState: async () => states.shift() || [],
    fetchApi: async () => config, readApiResponse: async (value) => value,
    isReferenceScene: () => true,
    applyScenePresetObjectsToSigma: async (_config, options) => { c.loads++; c.referenceOnly = options.referenceOnly; },
    setSimulationStatus: (message) => { c.status = message; },
    console: { warn() {} }, loads: 0,
  };
  vm.createContext(c);
  vm.runInContext(source.slice(start, end) + '\nthis.initialize = initializeLocalSeatedPreview;', c);
  return c;
}

test('opening empty local Sigma loads the reference only once', async () => {
  const c = harness();
  await Promise.all([c.initialize(), c.initialize()]);
  assert.equal(c.loads, 1);
  assert.equal(c.referenceOnly, true);
});

test('existing or newly loaded models are not replaced', async () => {
  for (const states of [[[{}]], [[], [{}]]]) {
    const c = harness(states);
    await c.initialize();
    assert.equal(c.loads, 0);
  }
});

test('unmatched presets and unavailable assets do not load a standing fallback', async () => {
  const c = harness();
  c.isReferenceScene = () => false;
  await c.initialize();
  assert.equal(c.loads, 0);
  assert.match(c.status, /do not match/);
  const missing = harness();
  missing.applyScenePresetObjectsToSigma = async () => { throw new Error('missing asset'); };
  await missing.initialize();
  assert.match(missing.status, /missing asset/);
});