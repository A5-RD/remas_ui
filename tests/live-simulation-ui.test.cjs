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
const guard = source.indexOf('  function requireSuppliedSceneConfig(');
const code = source.slice(guard, source.indexOf('  function sanitizeInitialSceneTransform(', guard)) + source.slice(responseStart, responseEnd) + source.slice(start, end) + '\nthis.runLiveRigPreview = runLiveRigPreview; this.readApiResponse = readApiResponse;';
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

function posedFixture() {
  const f = fixture();
  const { c, config } = f;
  f.loads = [];
  f.order = [];
  config.presets[0].initial_scene = {
    avatar_pose: { bones: {} }, avatar: 'avatar-transform',
    objects: { 'Piano.blend': 'piano-transform', 'Piano.glb': 'piano-transform' },
    environment: { 'Piano.blend::Bench': 'bench-transform', light: 'ignored' },
  };
  Object.assign(c, {
    console: { warn() {} }, storage: {}, ref: (_storage, name) => name, getDownloadURL: async (name) => `url:${name}`,
    availableObjectFilenames: ['Ava.blend', 'Ava.glb', 'Piano.blend', 'Piano.glb'],
    ensureObjectCatalogLoadedForPreset: async () => {}, normalizeUserKey: (value) => value,
    resolvePresetAvatarFilename: () => 'Ava.glb', findConvertedOutput: () => null,
    resolvePresetObjectFilename: () => 'Piano.glb', sanitizeInitialSceneTransform: (value) => value,
    sceneFilenameStem: (name) => name.toLowerCase().replace(/\.(glb|blend)$/, ''),
    isAvatarSceneObject: (name) => /ava/i.test(name),
    auth: { currentUser: { email: 'user@example.com' } },
    fetchApi: async (url) => { f.order.push(url); return response({ motion: { start: true } }); },
    requestSigmaSceneState: async () => f.scene || [{ filename: 'old_ava.glb' }, { filename: 'reference.glb' }, { filename: 'unrelated.glb' }],
    loadObjectInSigma: async (url, filename, options) => { f.order.push(filename); f.loads.push({ url, filename, options }); },
    applyScenePresetObjectsToSigma: async () => assert.fail('a posed scene must not use the unposed loader'),
    postSimulationJson: async (url, body) => {
      f.order.push(url); f.requests.push({ url, body });
      return response({ version: 1, plan: {}, motion: { version: 1 } });
    },
  });
  const from = source.indexOf('  function findAvatarBlend(');
  vm.runInContext(source.slice(from, source.indexOf('  async function resolveStoragePathUrl(', from)), c);
  return f;
}

test('a seated Blender pose plays motion evaluated by Blender instead of being blocked', async () => {
  const { c, requests, messages, loads, order } = posedFixture();
  await c.runLiveRigPreview();
  assert.deepEqual(order, ['/playback/live-motion', 'Piano.glb', 'Ava.glb']);
  assert.equal(requests.at(-1).body.avatar_filename, 'Ava.blend');
  assert.equal(requests.at(-1).body.start_memory_filename, 'avfin10003.json');
  assert.equal(loads[0].options.partTransforms.Bench, 'bench-transform');
  assert.deepEqual(Object.keys(loads[0].options.partTransforms), ['Bench']);
  assert.equal(loads[1].options.hidden, true);
  assert.equal(loads[1].options.transform, 'avatar-transform');
  assert.deepEqual(messages.filter((m) => m.type === 'remove-model').map((m) => m.filename), ['old_ava.glb', 'reference.glb']);
  assert.equal(messages.at(-1).type, 'live-plan');
  assert.equal(messages.at(-1).payload.motion.version, 1);
});

test('a live run needs no upload: without a saved scene it uses the server presets', async () => {
  const f = posedFixture();
  f.scene = [];
  f.config.source = 'default';
  await f.c.runLiveRigPreview();
  assert.equal(f.requests[0].options.method, 'GET');
  assert.equal(f.messages.at(-1).type, 'live-plan');
  assert.ok(f.statuses.every((status) => status.tone !== 'error'));
  const supplied = posedFixture();
  supplied.scene = [];
  supplied.config.source = 'uploaded';
  supplied.c.sceneConfigInput.files = [{ name: 'object_presets.json' }];
  await supplied.c.runLiveRigPreview();
  assert.equal(supplied.requests[0].options.method, 'PUT');
  assert.equal(supplied.messages.at(-1).type, 'live-plan');
});

test('an empty scene shows Ava in her starting pose while Blender prepares the motion', async () => {
  const f = posedFixture();
  f.scene = [];
  let finishBake;
  f.c.postSimulationJson = () => new Promise((resolve) => { finishBake = resolve; });
  f.c.loadObjectInSigma = async (url, filename, options) => {
    f.loads.push({ filename, options });
    f.scene = [...f.scene, { filename, presetPlaced: true, posed: Boolean(options.startPose) }];
  };
  const running = f.c.runLiveRigPreview();
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.loads.map((load) => load.filename), ['Piano.glb', 'Ava.glb']);
  assert.equal(f.loads[1].options.startPose.start, true);
  assert.match(f.statuses.at(-1).message, /still preparing/);
  finishBake(response({ version: 1, plan: {}, motion: { version: 1 } }));
  await running;
  assert.equal(f.loads.length, 2, 'nothing is downloaded twice');
  assert.equal(f.messages.at(-1).type, 'live-plan');
});

test('live motion follows the scene duration: N/A repeats, a number plays once for that long', async () => {
  for (const [setting, repeat, seconds] of [['N/A', true, 6], [20, false, 20], [undefined, false, 6]]) {
    const f = posedFixture();
    f.config.simulation = { duration_seconds: setting };
    await f.c.runLiveRigPreview();
    assert.equal(f.messages.at(-1).payload.repeat, repeat);
    assert.equal(f.requests.at(-1).body.duration_seconds, seconds);
  }
});

test('a scene already showing Ava in her starting pose is animated without downloading it again', async () => {
  const f = posedFixture();
  f.scene = [{ filename: 'Piano.glb', presetPlaced: true }, { filename: 'Ava.glb', presetPlaced: true, posed: true }];
  await f.c.runLiveRigPreview();
  assert.deepEqual(f.order, ['/playback/live-motion']);
  assert.equal(f.messages.at(-1).type, 'live-plan');
  // A copy the user added by hand is neither placed nor posed.
  const manual = posedFixture();
  manual.scene = [{ filename: 'Piano.glb', presetPlaced: false }, { filename: 'Ava.glb', presetPlaced: true, posed: false }];
  await manual.c.runLiveRigPreview();
  assert.deepEqual(manual.order, ['/playback/live-motion', 'Piano.glb', 'Ava.glb']);
});

test('Simulate live waits for a scene that is still loading instead of loading it twice', async () => {
  const f = posedFixture();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  f.scene = [];
  f.c.loadObjectInSigma = async (_url, filename) => {
    f.order.push(filename);
    await gate;
    f.scene = [...f.scene, { filename, presetPlaced: true, posed: filename === 'Ava.glb' }];
  };
  const first = f.c.loadPosedSceneInSigma(f.config.presets[0].initial_scene, 'Ava.glb', { startPose: { start: true } });
  const running = f.c.runLiveRigPreview();
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await Promise.all([first, running]);
  assert.deepEqual(f.order.filter((name) => name.endsWith('.glb')), ['Piano.glb', 'Ava.glb']);
  assert.equal(f.messages.at(-1).type, 'live-plan');
});

test('the first scene load shows Ava only in her preset pose, never the raw rig', async () => {
  const run = async (reply) => {
    const f = posedFixture();
    const from = source.indexOf('  async function applyScenePresetObjectsToSigma(');
    f.c.isReferenceScene = () => false;
    f.c.simulationSession = null;
    f.c.referencePreviewLoading = false;
    if (reply) f.c.fetchApi = async () => reply;
    vm.runInContext(source.slice(from, source.indexOf('  function findAvatarBlend(', from)) + '\nthis.applyScene = applyScenePresetObjectsToSigma;', f.c);
    f.scene = [];
    await f.c.applyScene(f.config);
    return f;
  };
  const ok = await run();
  assert.equal(ok.order[0], '/api/blender/avatar-start-pose?avatar_filename=Ava.blend');
  assert.deepEqual(ok.loads.map((load) => load.filename), ['Piano.glb', 'Ava.glb']);
  assert.equal(ok.loads[1].options.startPose.start, true);
  assert.equal(ok.loads[1].options.hidden, undefined);
  assert.match(ok.statuses.at(-1).message, /Ava is in her starting pose/);
  const failed = await run(response({ detail: 'no pose' }, 500));
  assert.deepEqual(failed.loads.map((load) => load.filename), ['Piano.glb']);
  assert.match(failed.statuses.at(-1).message, /without Ava.*no pose/);
});

test('a failed Blender motion leaves the current scene untouched and reports why', async () => {
  for (const reply of [response({ detail: 'Ava.blend not found in storage' }, 404), response({ version: 1, plan: {} })]) {
    const { c, statuses, messages, loads } = posedFixture();
    c.postSimulationJson = async () => reply;
    await c.runLiveRigPreview();
    assert.equal(loads.length, 0);
    assert.equal(messages.length, 0);
    assert.equal(statuses.at(-1).tone, 'error');
    assert.match(statuses.at(-1).message, /not found in storage|no Blender motion/);
  }
});

test('a missing Blender source or a failed model load never sends a plan', async () => {
  const missing = posedFixture();
  missing.c.availableObjectFilenames = ['Ava.glb', 'Piano.glb'];
  await missing.c.runLiveRigPreview();
  assert.equal(missing.order.length, 0);
  assert.match(missing.statuses.at(-1).message, /Blender file for Ava\.glb was not found/);
  const failed = posedFixture();
  failed.c.loadObjectInSigma = async () => { throw new Error('network'); };
  await failed.c.runLiveRigPreview();
  assert.ok(!failed.messages.some((m) => m.type === 'live-plan' || m.type === 'remove-model'));
  assert.equal(failed.statuses.at(-1).tone, 'error');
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

test("the scene's starting Map is played even when another Map is selected, and a typed Map still wins", async () => {
  const picked = fixture();
  picked.config.simulation.start_memory_filename = 'avfin10003.json';
  picked.c.simulationMemorySelect.value = 'avnrd10005.json';
  await picked.c.runLiveRigPreview();
  assert.equal(picked.requests.at(-1).body.start_memory_filename, 'avfin10003.json');

  const typed = fixture();
  typed.config.simulation.start_memory_filename = 'avfin10003.json';
  typed.c.simulationMemoryManual.value = 'pnscl20034.json';
  await typed.c.runLiveRigPreview();
  assert.equal(typed.requests.at(-1).body.start_memory_filename, 'pnscl20034.json');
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

test('the clip clock runs while a live motion plays and pauses when it ends', () => {
  const from = source.indexOf("    if (event.data?.type === 'sigma-live-status') {");
  const body = source.slice(from, source.indexOf("    if (event.data?.type === 'sigma-ready') return;", from));
  const calls = [];
  const handle = new Function('event', 'simulationSession', 'isCurrentSession', 'stopSimulation', 'stopSimulationProgress',
    'setSimulationStatus', 'startPlaybackClock', 'pausePlaybackClock', body);
  const send = (playing, requestId = 'live-1') => handle(
    { data: { type: 'sigma-live-status', requestId, level: 'info', message: 'm', playing } },
    { live: true, liveId: 'live-1' }, () => true, () => {}, () => {}, () => {},
    () => calls.push('start'), () => calls.push('pause'));
  send(true); send(undefined); send(false); send(true, 'old-session');
  assert.deepEqual(calls, ['start', 'pause']);
});
