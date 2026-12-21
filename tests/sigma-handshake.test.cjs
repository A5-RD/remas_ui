const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../simulation.js'), 'utf8');
const slice = (from, to) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
};

// Sigma is an iframe that may finish loading before or after simulation.js.
function fixture() {
  const sent = [], timers = new Map(), listeners = [];
  let timerId = 0;
  const contentWindow = { postMessage: (message) => sent.push(message) };
  const iframe = { contentWindow, addEventListener() {} };
  const setTimer = (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; };
  const c = vm.createContext({
    console: { info() {}, warn() {}, error() {} }, isLocal: false, simulationSession: null,
    referencePreviewFilename: 'reference.glb', safeResultUrl: (url) => url, setSimulationStatus() {},
    pendingSigmaLoadResolvers: new Map(), pendingSigmaSceneResolvers: new Map(), updateSimulationSceneSummary() {},
    document: { getElementById: (id) => (id === 'sigma-iframe' ? iframe : null) },
    window: { location: { origin: 'https://site' }, setTimeout: setTimer, clearTimeout: (id) => timers.delete(id),
      addEventListener: (_type, fn) => listeners.push(fn) },
  });
  vm.runInContext(`let latestSigmaSceneState;
    ${slice('  const pendingSigmaModels = [];', '  // currently selected object list item')}
    ${slice("  window.addEventListener('message', (event) => {\n    if (isLocal && event.source === document.getElementById('psi-iframe')", '  function findConvertedOutput(')}
    this.load = loadObjectInSigma;`, c);
  const reply = (data) => listeners.forEach((fn) => fn({ source: contentWindow, origin: 'https://site', data }));
  return { c, sent, timers, reply, loads: () => sent.filter((message) => message.type === 'load-model') };
}

test('a model loads even when Sigma announced it was ready before this script started', async () => {
  const { c, sent, reply, loads } = fixture();
  assert.equal(sent[0].type, 'get-scene-state', 'startup asks whether Sigma is already running');
  const loading = c.load('url', 'Grand_Piano.glb');
  assert.equal(loads().length, 0);
  reply({ type: 'sigma-scene-state', requestId: null, sceneObjects: [] });
  assert.equal(loads().length, 1);
  reply({ type: 'sigma-model-loaded', requestId: loads()[0].requestId });
  await loading;
});

test('a slow download that is still progressing is not timed out, but silence is', async () => {
  const { c, timers, reply, loads } = fixture();
  reply({ type: 'sigma-ready' });
  const loading = c.load('url', 'Grand_Piano.glb');
  const first = [...timers.keys()];
  reply({ type: 'sigma-model-progress', requestId: loads()[0].requestId, message: '10%' });
  assert.equal(timers.size, 1);
  assert.notDeepEqual([...timers.keys()], first, 'progress restarts the limit');
  [...timers.values()][0].fn();
  await assert.rejects(loading, /Timed out loading Grand_Piano\.glb.*no progress/);
});

test('a Sigma that never responds is reported as such', async () => {
  const { c, timers } = fixture();
  const loading = c.load('url', 'Grand_Piano.glb');
  [...timers.values()][0].fn();
  await assert.rejects(loading, /never became ready/);
});
