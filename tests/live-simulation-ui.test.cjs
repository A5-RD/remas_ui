const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../simulation.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../simulation.html'), 'utf8');
const start = source.indexOf('  async function runLiveRigPreview()');
const end = source.indexOf('  async function runAvaSimulation()', start);
assert.ok(start >= 0 && end > start);
const responseStart = source.indexOf('  function displayMapTerminology(');
const responseEnd = source.indexOf('  async function postSimulationJson(', responseStart);
assert.ok(responseStart >= 0 && responseEnd > responseStart);
const code = source.slice(responseStart, responseEnd) + source.slice(start, end) + '\nthis.runLiveRigPreview = runLiveRigPreview; this.readApiResponse = readApiResponse;';
const response = (data, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(data) });

function fixture() {
  const requests = [], statuses = [], messages = [];
  const user = { email: 'user@example.com', getIdToken: async () => 'token' };
  const sceneWindow = { postMessage: (message) => messages.push(message) };
  const config = { default: 'frame', presets: [{ id: 'frame', initial_scene: {} }], simulation: {} };
  const session = { token: 1, user, controller: new AbortController() };
  const c = {
    beginSimulationSession: () => session,
    isCurrentSession: () => !session.controller.signal.aborted,
    simulationRunModal: { style: { display: 'flex' } },
    startSimulationProgress: () => { c.progress = true; },
    stopSimulation: () => { c.progress = false; session.controller.abort(); },
    setSimulationStatus: (message, tone) => statuses.push({ message, tone }),
    simulationLiveFps: { value: '12' }, simulationDurationInput: { value: '6' },
    simulationArmatureInput: { value: '' }, simulationMemoryManual: { value: '' },
    simulationMemorySelect: { value: 'avfin10003.json' },
    sceneConfigInput: { files: [], value: '' }, memoryZipInput: { files: [], value: '' },
    apiBase: '', savedMemorySnapshot: null,
    document: { getElementById: () => ({ contentWindow: sceneWindow }) },
    window: { location: { origin: 'http://localhost' } },
    fetch: async (url, options) => { requests.push({ url, options }); return response(config); },
    validateSnapshot: (value) => value, loadUserFiles: async () => {},
    psiFrame: { contentWindow: { postMessage() {} } },
    requestSigmaSceneState: async () => [{ filename: 'reference.glb' }],
    latestSigmaSceneState: [], referencePreviewFilename: 'reference.glb',
    isReferenceScene: () => true, matchesReferencePose: async () => true,
    collectPresetSceneObjects: () => [], isAvatarSceneObject: () => false,
    sceneFilenameStem: (value) => value, applyScenePresetObjectsToSigma: async () => {},
    postSimulationJson: async (url, body) => { requests.push({ url, body }); return response({ version: 1, plan: {} }); },
    sigmaBtn: { click() {} }, setTimeout: () => 1, clearTimeout() {},
  };
  vm.createContext(c);
  vm.runInContext(code, c);
  return { c, requests, statuses, messages, session, config };
}

test('live start hides the dialog immediately and reports progress without a video', async () => {
  const { c, requests, statuses, messages } = fixture();
  const running = c.runLiveRigPreview();
  assert.equal(c.simulationRunModal.style.display, 'none');
  assert.equal(c.progress, true);
  assert.match(statuses[0].message, /Preparing live simulation/);
  await running;
  assert.equal(requests.at(-1).url, '/playback/live-plan');
  assert.equal(requests.at(-1).body.start_memory_filename, 'avfin10003.json');
  assert.equal(messages.at(-1).type, 'live-plan');
  assert.equal(c.simulationRunModal.style.display, 'none');
});

test('a seated Blender pose keeps the matching static reference and does not request a live plan or upload a ZIP', async () => {
  const { c, config, requests, statuses, messages } = fixture();
  config.presets[0].initial_scene.avatar_pose = { bones: {} };
  c.memoryZipInput.files = [{ name: 'maps.zip' }];
  let loads = 0;
  c.applyScenePresetObjectsToSigma = async () => { loads++; };
  await c.runLiveRigPreview();
  assert.equal(loads, 0);
  assert.equal(requests.length, 1);
  assert.equal(messages.length, 0);
  assert.match(statuses.at(-1).message, /static seated reference is shown instead/);
  assert.match(statuses.at(-1).message, /cannot apply this Blender starting pose/);
});

test('a seated pose restores the matching reference before failing without changing unrelated objects', async () => {
  const { c, config, requests, statuses } = fixture();
  config.presets[0].initial_scene.avatar_pose = { bones: {} };
  c.requestSigmaSceneState = async () => [
    { filename: 'ava.glb' }, { filename: 'piano.glb' }, { filename: 'unrelated.glb' },
  ];
  c.isAvatarSceneObject = (name) => name === 'ava.glb';
  c.collectPresetSceneObjects = () => [{ filename: 'piano.blend' }];
  c.sceneFilenameStem = (name) => name.replace(/\.(glb|blend)$/, '');
  let options;
  c.applyScenePresetObjectsToSigma = async (_config, value) => { options = value; };
  await c.runLiveRigPreview();
  assert.equal(options.requireReference, true);
  assert.deepEqual(Array.from(options.replaceFilenames), ['ava.glb', 'piano.glb']);
  assert.equal(requests.length, 1);
  assert.match(statuses.at(-1).message, /static seated reference is shown instead/);
});

test('a missing or nonmatching static reference preserves the existing scene and reports the limitation', async () => {
  for (const failure of ['load', 'mismatch']) {
    const { c, config, requests, statuses } = fixture();
    config.presets[0].initial_scene.avatar_pose = { bones: {} };
    c.requestSigmaSceneState = async () => [{ filename: 'ava.glb' }];
    if (failure === 'mismatch') c.matchesReferencePose = async () => false;
    c.console = { warn() {} };
    let loads = 0;
    c.applyScenePresetObjectsToSigma = async () => { loads++; throw new Error('missing asset'); };
    await c.runLiveRigPreview();
    assert.equal(loads, failure === 'load' ? 1 : 0);
    assert.equal(requests.length, 1);
    assert.match(statuses.at(-1).message, /existing scene was preserved/);
  }
});

test('validation and backend failures stay visible after the dialog is dismissed', async () => {
  for (const failure of ['validation', 'missing']) {
    const { c, statuses } = fixture();
    if (failure === 'validation') c.simulationLiveFps.value = '2';
    else c.postSimulationJson = async () => response({ detail: 'Memory avfin10003.json not found' }, 404);
    await c.runLiveRigPreview();
    assert.equal(c.simulationRunModal.style.display, 'none');
    assert.equal(statuses.at(-1).tone, 'error');
    assert.match(statuses.at(-1).message, failure === 'validation' ? /FPS/ : /Map avfin10003.json not found/);
    assert.equal(c.progress, false);
  }
});

test('selected memory ZIP is uploaded before its configured starting memory is planned', async () => {
  const { c, requests, config } = fixture();
  c.memoryZipInput.files = [{ name: 'memories.zip' }];
  config.simulation.start_memory_filename = 'other10001.json';
  const snapshot = { memory_snapshot_id: 'a'.repeat(64), filenames: ['other10001.json'] };
  c.fetch = async (url, options) => {
    requests.push({ url, options });
    return response(url.endsWith('memory-snapshots') ? snapshot : config);
  };
  await c.runLiveRigPreview();
  assert.equal(requests[1].url, '/api/blender/memory-snapshots');
  assert.equal(requests[1].options.method, 'POST');
  assert.equal(requests.at(-1).body.start_memory_filename, 'other10001.json');
});

test('sidebar status is accessible and updated by the status function', () => {
  assert.match(html, /id="right-panel-sim-status"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(source, /rightPanelSimText\.textContent = message/);
});

test('simulation labels and validation consistently use Map terminology', async () => {
  assert.match(html, /Starting Maps ZIP/);
  assert.match(html, /Starting Map<\/span>/);
  assert.match(html, /enter a Map filename/);
  assert.doesNotMatch(html.replace(/<[^>]*>/g, ' '), /\bmemor(?:y|ies)\b/i);
  const { c, statuses } = fixture();
  c.simulationMemorySelect.value = '';
  await c.runLiveRigPreview();
  assert.match(statuses.at(-1).message, /Choose a valid starting Map/);
});

test('server error prose is translated while API keys, paths, filenames and successful responses remain unchanged', async () => {
  const { c } = fixture();
  const cases = [
    [{ detail: 'Memory avfin10003.json not found' }, 'Map avfin10003.json not found'],
    [{ message: 'No memories found; memory is missing.' }, 'No maps found; map is missing.'],
    [{ error: 'MEMORIES and MEMORY are missing' }, 'MAPS and MAP are missing'],
    [{ detail: 'Memory missing in users/test/memories/ and memory.json; start_memory_filename' }, 'Map missing in users/test/memories/ and memory.json; start_memory_filename'],
    [{ detail: [{ loc: ['body', 'memory'], msg: 'Memory required', type: 'memory' }] }, '[{"loc":["body","memory"],"msg":"Map required","type":"memory"}]'],
  ];
  for (const [body, expected] of cases) {
    await assert.rejects(c.readApiResponse(response(body, 404), 'Live planning'), error => {
      assert.equal(error.message, `Live planning failed (404): ${expected}`);
      return true;
    });
  }
  await assert.rejects(c.readApiResponse({ ok: false, status: 400, text: async () => 'Memories unavailable.' }, 'Upload'), /Maps unavailable\./);
  const payload = { memory_snapshot_id: 'memory', start_memory_filename: 'avfin10003.json' };
  assert.equal(JSON.stringify(await c.readApiResponse(response(payload), 'Upload')), JSON.stringify(payload));
});

test('ZIP mismatch reports a starting Map without changing the configured key', async () => {
  const { c, config, statuses } = fixture();
  c.memoryZipInput.files = [{ name: 'archive.zip' }];
  config.simulation.start_memory_filename = 'other10001.json';
  c.fetch = async (url) => response(url.endsWith('memory-snapshots')
    ? { memory_snapshot_id: 'a'.repeat(64), filenames: ['avfin10003.json'] }
    : config);
  await c.runLiveRigPreview();
  assert.match(statuses.at(-1).message, /Starting Map other10001\.json is not in the ZIP/);
});