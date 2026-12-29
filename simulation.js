import { auth, storage, isLocal, onAuthStateChanged, ref, listAll, getBytes, getMetadata, uploadBytes, uploadBytesResumable, uploadString, getDownloadURL, deleteObject } from "./firebase-adapter.js";

function initializeSimulation() {
  function normalizeUserKey(raw) {
    return String(raw || '').trim().toLowerCase();
  }

  const simContainer = document.getElementById("simulation-container");
  const psiFrame = document.getElementById('psi-iframe');
  const connectionsControl = document.getElementById('show-connections');
  const brightenNodesControl = document.getElementById('brighten-nodes');
  const isolateNetworkControl = document.getElementById('isolate-network');
  const brainAreaControl = document.getElementById('brain-area-filter');
  const syncPsiConnections = () => {
    psiFrame.contentWindow?.postMessage({
      type: 'psi-set-display-options',
      showConnections: connectionsControl.checked,
      brightenNodes: brightenNodesControl.checked,
      isolateNetwork: isolateNetworkControl.checked,
      brainArea: brainAreaControl.value,
    }, window.location.origin);
  };
  connectionsControl.addEventListener('change', syncPsiConnections);
  brightenNodesControl.addEventListener('change', syncPsiConnections);
  isolateNetworkControl.addEventListener('change', syncPsiConnections);
  brainAreaControl.addEventListener('change', syncPsiConnections);
  psiFrame.addEventListener('load', syncPsiConnections);
  window.addEventListener('message', event => {
    if (event.origin !== window.location.origin || event.source !== psiFrame.contentWindow ||
        !event.data || typeof event.data !== 'object') return;
    if (event.data.type === 'psi-map-areas' && Array.isArray(event.data.areas)) {
      const currentArea = brainAreaControl.value;
      const areas = event.data.areas.filter(area => area &&
        typeof area.id === 'string' && /^[a-z][a-z0-9_]*$/.test(area.id) &&
        typeof area.label === 'string' && area.id !== 'unassigned');
      brainAreaControl.replaceChildren(new Option('All brain areas', ''));
      for (const area of areas) brainAreaControl.add(new Option(area.label, area.id));
      brainAreaControl.disabled = areas.length === 0;
      brainAreaControl.value = areas.some(area => area.id === currentArea) ? currentArea : '';
      syncPsiConnections();
    } else if (event.data.type === 'psi-ready' && typeof event.data.showConnections === 'boolean') {
      syncPsiConnections();
    } else if (event.data.type === 'psi-display-options-changed' &&
        typeof event.data.showConnections === 'boolean' && typeof event.data.brightenNodes === 'boolean') {
      connectionsControl.checked = event.data.showConnections;
      brightenNodesControl.checked = event.data.brightenNodes;
      if (typeof event.data.isolateNetwork === 'boolean') isolateNetworkControl.checked = event.data.isolateNetwork;
      if (typeof event.data.brainArea === 'string') brainAreaControl.value = event.data.brainArea;
    }
  });
  syncPsiConnections();
  const availableMemoryFiles = [];
  const availableBlendFiles = [];
  let sceneConfigRequest = 0;
  let sceneConfigUid = null;
  let availableCameraPresets = [];
  let latestSceneConfigPayload = null;
  let savedMemorySnapshot = null;

  function safeResultUrl(url) {
    if (isLocal && new URL(url, window.location.origin).origin !== window.location.origin) {
      throw new Error('Local mode cannot load an external URL');
    }
    return url;
  }

  async function getAuthToken() {
    const user = auth.currentUser;
    if (!user) throw new Error('User not authenticated');
    return user.getIdToken();
  }

  async function fetchApi(path, options = {}) {
    const token = await getAuthToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    };
    return fetch(`${apiBase}${path}`, {
      ...options,
      headers,
    });
  }

  // Hide container until authenticated
  simContainer.style.display = "none";

  onAuthStateChanged(auth, user => {
    if (simulationSession && simulationSession.user !== user && sceneConfigUid === (user?.uid || null)) {
      stopSimulation();
    }
    if (sceneConfigUid !== (user?.uid || null)) {
      if (sceneConfigUid !== null) {
        stopSimulation();
        simulationRunModal.style.display = 'none';
        memoryZipInput.value = '';
        sceneConfigInput.value = '';
        snapshotStatus.textContent = 'Checking for a saved starting snapshot…';
        zipRequirement.textContent = '(checking)';
      }
      savedMemorySnapshot = null;
      sceneConfigUid = user?.uid || null;
      sceneConfigRequest++;
      availableCameraPresets = [];
      const presetSelect = document.getElementById('simulation-camera-preset-select');
      if (presetSelect) { presetSelect.replaceChildren(); presetSelect.disabled = true; }
    }
    if (!user) {
      window.location.href = "index.html";
    } else {
      simContainer.style.display = "flex";
      loadUserFiles(user.email);
      loadObjectsList(normalizeUserKey(user.email));
    }
  });
  async function loadUserFiles(email) {
    const fileList = document.getElementById("file-list");
    const uploadRows = [...fileList.querySelectorAll('li[data-upload-status-id]')];
    fileList.innerHTML = "<li>Loading files...</li>";
    availableMemoryFiles.length = 0;

    try {
      const sortedFilenames = (await getExistingFilenames(email)).sort((left, right) => left.localeCompare(right));

      fileList.innerHTML = "";
      availableMemoryFiles.push(...sortedFilenames);
      refreshSimulationRunOptions();

      if (sortedFilenames.length === 0) {
        fileList.innerHTML = "<li>No files found.</li>";
        uploadRows.forEach((row) => fileList.appendChild(row));
        return;
      }

      sortedFilenames.forEach((filename) => {
        const li = document.createElement("li");
        li.textContent = filename;
        li.classList.add("file-item");
        li.dataset.filename = filename;

        li.addEventListener("click", async (e) => {
          if (!e.shiftKey) return;
          console.log("Shift-click detected for file:", filename);
          try {
            const bytes = await getBytes(ref(storage, `users/${email}/memories/${filename}`));
            const data = JSON.parse(new TextDecoder().decode(bytes));

            document.getElementById('json-filename').textContent = `Editing: ${filename}`;
            document.getElementById('json-textarea').value = JSON.stringify(data, null, 2);

            const ed = document.getElementById('json-editor');
            ed.style.display = 'flex';
            ed.dataset.filename = filename;
          } catch (err) {
            console.error("Error fetching file contents:", err);
          }
        });

        fileList.appendChild(li);
      });

      uploadRows.forEach((row) => fileList.appendChild(row));
    } catch (error) {
      console.error("Error loading files:", error);
      refreshSimulationRunOptions();
      fileList.innerHTML = '';
      const message = document.createElement('li');
      message.textContent = isLocal
        ? 'Unable to load local Maps. Check the local Map directory and server.'
        : 'Unable to load Maps from cloud storage. Check your connection and storage access.';
      fileList.appendChild(message);
      uploadRows.forEach((row) => fileList.appendChild(row));
    }
  }





  // RIGHT PANEL
  const rightPanel = document.getElementById("right-panel");
  const panelResizeHandle = document.getElementById("right-panel-resize");
  const iframeOverlay = document.getElementById("iframe-overlay");
  let resizePointerId = null;

  function setPanelWidth(width) {
    const maxWidth = Math.min(600, window.innerWidth);
    const minWidth = Math.min(140, maxWidth);
    const newWidth = Math.max(minWidth, Math.min(maxWidth, width));
    rightPanel.style.width = `${newWidth}px`;
    panelResizeHandle.setAttribute('aria-valuemin', minWidth);
    panelResizeHandle.setAttribute('aria-valuemax', maxWidth);
    panelResizeHandle.setAttribute('aria-valuenow', Math.round(newWidth));
  }

  function resizePanel(event) {
    if (event.pointerId === resizePointerId) setPanelWidth(window.innerWidth - event.clientX);
  }

  function stopResize(event) {
    if (event?.pointerId != null && event.pointerId !== resizePointerId) return;
    const pointerId = resizePointerId;
    resizePointerId = null;
    if (pointerId !== null && panelResizeHandle.hasPointerCapture(pointerId)) {
      panelResizeHandle.releasePointerCapture(pointerId);
    }
    iframeOverlay.style.display = "none";
    document.removeEventListener("pointermove", resizePanel);
    document.removeEventListener("pointerup", stopResize);
    document.removeEventListener("pointercancel", stopResize);
    window.removeEventListener("blur", stopResize);
  }

  panelResizeHandle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || resizePointerId !== null) return;
    event.preventDefault();
    resizePointerId = event.pointerId;
    panelResizeHandle.setPointerCapture(event.pointerId);
    iframeOverlay.style.display = "block";
    document.addEventListener("pointermove", resizePanel);
    document.addEventListener("pointerup", stopResize);
    document.addEventListener("pointercancel", stopResize);
    window.addEventListener("blur", stopResize);
  });
  panelResizeHandle.addEventListener("lostpointercapture", stopResize);
  panelResizeHandle.addEventListener("keydown", (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setPanelWidth(rightPanel.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? 10 : -10));
  });


  const psiBtn = document.getElementById("psi-btn");
  const sigmaBtn = document.getElementById("sigma-btn");
  const psiContainer = document.getElementById("psi-container");
  const sigmaContainer = document.getElementById("sigma-container");

  // File Explorer
  const fileExplorer = document.getElementById("file-explorer");
  const fileExplorerHeader = document.getElementById("file-explorer-header");
  const fileList = document.getElementById("file-list");

  function enableSectionResize(section) {
    const handle = section.querySelector('.section-resize-handle');
    if (!handle) return;

    const resizeSection = (event) => {
      const newHeight = Math.max(80, event.clientY - section.getBoundingClientRect().top);
      section.style.height = `${newHeight}px`;
      section.style.flexBasis = `${newHeight}px`;
    };

    const stopResizeSection = () => {
      document.removeEventListener('pointermove', resizeSection);
      document.removeEventListener('pointerup', stopResizeSection);
      document.removeEventListener('pointercancel', stopResizeSection);
    };

    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      section.style.flexGrow = '0';
      section.style.flexShrink = '0';
      handle.setPointerCapture(event.pointerId);
      document.addEventListener('pointermove', resizeSection);
      document.addEventListener('pointerup', stopResizeSection);
      document.addEventListener('pointercancel', stopResizeSection);
    });
  }

  enableSectionResize(fileExplorer);
  enableSectionResize(document.getElementById('objects-section'));

  const selectedFiles = new Set();

  fileList.addEventListener("click", (event) => {
    const target = event.target;
    if (!target || target.tagName !== "LI") return;

    const fileName = target.dataset.filename;
    if (!fileName) return;

    if (selectedFiles.has(fileName)) {
      selectedFiles.delete(fileName);
      target.classList.remove("selected");
    } else {
      selectedFiles.add(fileName);
      target.classList.add("selected");
    }

    console.log("Selected files:", [...selectedFiles]);
  });


  // PSI AND SIGMA
  // Default view: Psi is selected
  showPsiContainer();

  // Switch between Psi and Sigma tabs
  psiBtn.addEventListener("click", () => {
    psiBtn.classList.add("selected");
    sigmaBtn.classList.remove("selected");
    showPsiContainer();
  });

  sigmaBtn.addEventListener("click", () => {
    sigmaBtn.classList.add("selected");
    psiBtn.classList.remove("selected");
    showSigmaContainer();
  });

  function showPsiContainer() {
    // Hide both containers
    psiContainer.style.display = "block";
    sigmaContainer.style.display = "none";
  }

  function showSigmaContainer() {
    // Hide both containers
    psiContainer.style.display = "none";
    sigmaContainer.style.display = "block";
  }

  // API INTEGRATION
  const apiBase = isLocal ? window.location.origin : "https://remas-api-507506689237.us-central1.run.app";
  const defaultSimulationBlendFilename = 'ava_belted_cloth_hair_texture.blend';
  const defaultCameraPresetId = 'frame';
  const availableObjectFilenames = [];
  let latestSigmaSceneState = [];
  let sigmaSceneRequestId = 0;
  const pendingSigmaSceneResolvers = new Map();
  const pendingSigmaLoadResolvers = new Map();

  const simulationRunModal = document.getElementById('simulation-run-modal');
  const simulationSceneSummary = document.getElementById('simulation-scene-summary');
  const simulationMemorySelect = document.getElementById('simulation-memory-select');
  const simulationMemoryManual = document.getElementById('simulation-memory-manual');
  const simulationDurationInput = document.getElementById('simulation-duration-input');
  const simulationArmatureInput = document.getElementById('simulation-armature-input');
  const simulationCameraPresetSelect = document.getElementById('simulation-camera-preset-select');
  const sceneConfigInput = document.getElementById('simulation-scene-config');
  const memoryZipInput = document.getElementById('simulation-memory-zip');
  const snapshotStatus = document.getElementById('simulation-snapshot-status');
  const zipRequirement = document.getElementById('simulation-zip-requirement');
  const sceneConfigUpload = document.getElementById('simulation-scene-upload');
  const sceneConfigStatus = document.getElementById('simulation-scene-upload-status');
  const simulationPromptInput = document.getElementById('simulation-prompt-input');
  const simulationRunStatus = document.getElementById('simulation-run-status');
  const simulationRunProgress = document.getElementById('simulation-run-progress');
  const simulationRunElapsed = document.getElementById('simulation-run-elapsed');
  const simulationRunVideo = document.getElementById('simulation-run-video');
  const playbackClock = document.getElementById('simulation-playback-clock');
  const rightPanelSimStatus = document.getElementById('right-panel-sim-status');
  const rightPanelSimText = document.getElementById('right-panel-sim-text');
  const rightPanelSimProgress = document.getElementById('right-panel-sim-progress');
  const rightPanelSimElapsed = document.getElementById('right-panel-sim-elapsed');
  const simulationRunSubmit = document.getElementById('simulation-run-submit');
  const simulationRunPlay = document.getElementById('simulation-run-play');
  const simulationRunLive = document.getElementById('simulation-run-live');
  const simulationLiveFps = document.getElementById('simulation-live-fps');
  const simulationRunStop = document.getElementById('simulation-run-stop');
  const simulationRunRefresh = document.getElementById('simulation-run-refresh');
  const simulationRunClose = document.getElementById('simulation-run-modal-close');
  let simulationSession = null;
  let simulationSessionToken = 0;
  let modalOpenToken = 0;
  let latestSimulationVideo = null;
  let playbackElapsedMs = 0;
  let playbackStartedAt = null;
  let playbackClockTimer = null;

  if (simulationRunSubmit) simulationRunSubmit.textContent = 'Simulate live';
  if (simulationRunPlay) simulationRunPlay.style.display = 'none';
  if (simulationRunLive) simulationRunLive.style.display = 'none';

  function updatePlaybackClock() {
    const elapsed = playbackElapsedMs + (playbackStartedAt === null ? 0 : Date.now() - playbackStartedAt);
    const seconds = Math.floor(Math.max(0, elapsed) / 1000);
    if (playbackClock) playbackClock.textContent = `Clip time ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function pausePlaybackClock() {
    if (playbackStartedAt !== null) playbackElapsedMs += Math.max(0, Date.now() - playbackStartedAt);
    playbackStartedAt = null;
    if (playbackClockTimer !== null) clearInterval(playbackClockTimer);
    playbackClockTimer = null;
    updatePlaybackClock();
  }

  function startPlaybackClock() {
    if (playbackStartedAt !== null) return;
    playbackStartedAt = Date.now();
    updatePlaybackClock();
    playbackClockTimer = setInterval(updatePlaybackClock, 250);
  }

  function resetPlaybackClock() {
    pausePlaybackClock();
    playbackElapsedMs = 0;
    updatePlaybackClock();
  }

  function pauseRenderedPlayback() {
    simulationRunVideo.pause();
    pausePlaybackClock();
    setSimulationStatus('Rendered clip paused. Open Play and use the video controls to resume; this does not pause the server simulation.', 'info');
  }

  async function resumeRenderedPlayback() {
    try {
      await simulationRunVideo.play();
    } catch (error) {
      setSimulationStatus(`Could not resume video playback: ${error?.message || error}`, 'error');
    }
  }

  // Sigma answers a pause request with where she was held (sigma-live.js pause()).
  const pendingLivePauses = new Map();
  function requestSigmaPause(session) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingLivePauses.delete(session.liveId);
        resolve({ pause: null, error: 'Sigma did not answer the pause.' });
      }, 3000);
      pendingLivePauses.set(session.liveId, (reply) => { clearTimeout(timer); resolve(reply); });
      document.getElementById('sigma-iframe')?.contentWindow?.postMessage(
        { type: 'live-pause', requestId: session.liveId }, window.location.origin);
    });
  }

  // End a live run but leave her where she is: a paused performance stays in its pose.
  function endLiveSessionInPlace(session) {
    if (simulationSession !== session) return;
    ++modalOpenToken;
    ++simulationSessionToken;
    simulationSession = null;
    clearTimeout(session.ackTimeout);
    session.controller.abort();
    stopSimulationProgress(session);
    simulationRunModal.classList.remove('live-preview');
    setSimulationBusy(false);
  }

  // Pause a live piano performance: hold her where she is, and keep that. What her thought had
  // learned by then is written into her Maps and her pose becomes the scene's starting pose, so
  // the next Simulate live goes on from here with nothing to upload.
  async function pauseLiveSimulation() {
    const session = simulationSession;
    if (!session?.live) {
      if (latestSimulationVideo) pauseRenderedPlayback();
      return;
    }
    if (!isCurrentSession(session) || session.pausing) return;
    session.pausing = true;
    const reply = await requestSigmaPause(session);
    pausePlaybackClock();
    const pause = reply?.pause;
    if (!pause?.pose || !pause.performance_id || !Number.isFinite(pause.seconds) || !session.memoryFilename) {
      endLiveSessionInPlace(session);
      setSimulationStatus(reply?.error ? `Could not pause: ${reply.error}` :
        'Paused. This motion is not a piano performance from your Maps, so there is nothing to keep.', reply?.error ? 'error' : 'info');
      return;
    }
    const clock = `${Math.floor(pause.at_seconds / 60)}:${String(Math.floor(pause.at_seconds % 60)).padStart(2, '0')}`;
    setSimulationStatus(`Paused at ${clock}. Keeping her Maps and where she is…`, 'info');
    endLiveSessionInPlace(session);
    try {
      const token = await session.user.getIdToken();
      const response = await fetch(`${apiBase}/api/blender/live-pause`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          start_memory_filename: session.memoryFilename, performance_id: pause.performance_id,
          seconds: pause.seconds, at_seconds: pause.at_seconds, pose: pause.pose,
        }),
      });
      const result = await readApiResponse(response, 'Pause');
      const count = Array.isArray(result?.saved_maps) ? result.saved_maps.length : 0;
      psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
      if (isLocal) loadUserFiles(session.user.email);
      setSimulationStatus(`Paused at ${clock}. Kept ${count} Map${count === 1 ? '' : 's'} she changed and where her hands and arms are. The next Simulate live goes on from here.`, 'info');
    } catch (error) {
      setSimulationStatus(`Paused at ${clock}, but it could not be kept: ${error?.message || error}`, 'error');
    }
  }

  function stopOrPauseSimulation() {
    if (simulationSession || !latestSimulationVideo) stopSimulation();
    else pauseRenderedPlayback();
  }

  function setSimulationBusy(busy) {
    simulationRunSubmit.disabled = busy;
    simulationRunPlay.disabled = busy;
    simulationRunLive.disabled = busy;
    simulationRunRefresh.disabled = busy;
    simulationRunStop.disabled = !busy;
    memoryZipInput.disabled = busy;
    sceneConfigInput.disabled = busy;
  }

  function isCurrentSession(session) {
    return simulationSession === session && session.token === simulationSessionToken && !session.controller.signal.aborted && auth.currentUser === session.user;
  }

  function startSimulationProgress(session) {
    const started = Date.now();
    simulationRunProgress.hidden = false;
    if (rightPanelSimProgress) rightPanelSimProgress.hidden = false;
    const update = () => {
      if (!isCurrentSession(session)) return;
      const seconds = Math.floor((Date.now() - started) / 1000);
      const text = `Elapsed ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      simulationRunElapsed.textContent = text;
      if (rightPanelSimElapsed) rightPanelSimElapsed.textContent = text;
    };
    update();
    session.progressTimer = setInterval(update, 1000);
  }

  function stopSimulationProgress(session) {
    if (session?.progressTimer != null) clearInterval(session.progressTimer);
    simulationRunProgress.hidden = true;
    if (rightPanelSimProgress) rightPanelSimProgress.hidden = true;
  }

  function beginSimulationSession() {
    if (simulationSession) return null;
    ++modalOpenToken;
    const session = { token: ++simulationSessionToken, controller: new AbortController(), user: auth.currentUser };
    simulationSession = session;
    setSimulationBusy(true);
    latestSimulationVideo = null;
    resetPlaybackClock();
    simulationRunVideo.pause();
    simulationRunVideo.onerror = null;
    simulationRunVideo.removeAttribute('src');
    simulationRunVideo.load();
    simulationRunVideo.loop = false;
    simulationRunVideo.style.display = 'none';
    return session;
  }

  function stopSimulation() {
    ++modalOpenToken;
    ++simulationSessionToken;
    const session = simulationSession;
    simulationSession = null;
    session?.controller.abort();
    stopSimulationProgress(session);
    if (session?.live) {
      clearTimeout(session.ackTimeout);
      document.getElementById('sigma-iframe')?.contentWindow?.postMessage({ type: 'live-stop', requestId: session.liveId }, window.location.origin);
      psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
    }
    simulationRunModal.classList.remove('live-preview');
    simulationRunVideo.pause();
    simulationRunVideo.onerror = null;
    simulationRunVideo.removeAttribute('src');
    simulationRunVideo.load();
    simulationRunVideo.style.display = 'none';
    latestSimulationVideo = null;
    resetPlaybackClock();
    setSimulationBusy(false);
    setSimulationStatus(session?.live
      ? 'Live Sigma simulation stopped and starting pose restored.'
      : 'Stopped in the browser. A server render already started may continue.', 'info');
  }

  function finishSimulationSession(session) {
    if (!isCurrentSession(session)) return;
    stopSimulationProgress(session);
    simulationSession = null;
    setSimulationBusy(false);
  }

  function readSimulationSettings(requireMemory = false) {
    const memoryFilename = simulationMemoryManual.value.trim() || simulationMemorySelect.value || null;
    const durationSeconds = Number(simulationDurationInput.value || 0);
    if (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 30) {
      throw new Error('Duration must be between 1 and 30 seconds.');
    }
    if (requireMemory && !memoryFilename) throw new Error('Choose a starting Map.');
    if (requireMemory && !/^[a-z]{5}[0-9]{5}\.json$/.test(memoryFilename)) {
      throw new Error('Enter a Map filename with five lowercase letters, five digits, and .json.');
    }
    if (!simulationCameraPresetSelect.value || !availableCameraPresets.length) {
      throw new Error('Load a scene configuration before starting a simulation.');
    }
    return {
      memoryFilename,
      durationSeconds,
      armatureName: simulationArmatureInput.value.trim() || null,
      cameraPreset: simulationCameraPresetSelect.value || defaultCameraPresetId,
    };
  }

  // Translate prose only; leave paths, filenames, JSON keys, and API identifiers intact.
  function displayMapTerminology(text) {
    return String(text).replace(/(^|[^a-z0-9_./\\-])(memories|memory)(?![a-z0-9_/\\-]|\.[a-z0-9_]|"\s*:)/gi, (match, prefix, word) => {
      const replacement = word.toLowerCase() === 'memory' ? 'map' : 'maps';
      return prefix + (word === word.toUpperCase() ? replacement.toUpperCase() : word[0] === word[0].toUpperCase() ? `M${replacement.slice(1)}` : replacement);
    });
  }

  function displayApiErrorDetail(detail) {
    if (typeof detail === 'string') return displayMapTerminology(detail);
    if (Array.isArray(detail)) return detail.map(displayApiErrorDetail);
    if (detail && typeof detail === 'object') {
      return Object.fromEntries(Object.entries(detail).map(([key, value]) => [key,
        ['loc', 'type', 'code', 'input', 'url'].includes(key) ? value : displayApiErrorDetail(value),
      ]));
    }
    return detail;
  }

  async function readApiResponse(response, operation) {
    const raw = await response.text();
    let payload;
    try { payload = JSON.parse(raw); } catch (_) { payload = null; }
    if (!response.ok) {
      const detail = payload?.detail ?? payload?.message ?? payload?.error ?? (typeof payload === 'string' ? payload : (payload === null ? raw.trim() : ''));
      const displayedDetail = displayApiErrorDetail(detail);
      const readable = typeof displayedDetail === 'string' ? displayedDetail : (displayedDetail ? JSON.stringify(displayedDetail) : '');
      if (operation === 'Simulation' && response.status === 504) {
        throw new Error('Simulation timed out (504). Blender did not finish in time. Try a shorter or simpler scene; your saved ZIP is still available.');
      }
      throw new Error(`${operation} failed (${response.status})${readable ? `: ${readable}` : ''}`);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error(`${operation} returned an invalid response.`);
    }
    return payload;
  }

  async function postSimulationJson(path, body, session, traceId) {
    const token = await getAuthToken();
    if (!isCurrentSession(session)) throw new DOMException('Stopped', 'AbortError');
    return fetch(`${apiBase}${path}`, {
      method: 'POST',
      signal: session.controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-REMAS-Trace-ID': traceId,
      },
      body: JSON.stringify(body),
    });
  }

  function setSimulationStatus(message, tone = 'info') {
    simulationRunStatus.textContent = message;
    const tones = {
      info: { background: 'rgba(0, 208, 255, 0.08)', border: '#2b5563', color: '#a7ebff' },
      success: { background: 'rgba(124, 252, 0, 0.08)', border: '#497c23', color: '#c5ff9b' },
      error: { background: 'rgba(255, 80, 80, 0.08)', border: '#7a3030', color: '#ffb6b6' },
    };
    const palette = tones[tone] || tones.info;
    simulationRunStatus.style.background = palette.background;
    simulationRunStatus.style.borderColor = palette.border;
    simulationRunStatus.style.color = palette.color;

    if (rightPanelSimText) rightPanelSimText.textContent = message;
    if (rightPanelSimStatus) {
      rightPanelSimStatus.style.background = palette.background;
      rightPanelSimStatus.style.borderColor = palette.border;
      rightPanelSimStatus.style.color = palette.color;
      rightPanelSimStatus.dataset.tone = tone;
    }
  }

  function fillSelectOptions(selectEl, values, placeholder) {
    selectEl.innerHTML = '';
    if (!values.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = placeholder;
      selectEl.appendChild(option);
      selectEl.disabled = true;
      return;
    }

    selectEl.disabled = false;
    values.forEach((value) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      selectEl.appendChild(option);
    });
  }

  function fillCameraPresetOptions(selectedPreset = defaultCameraPresetId) {
    simulationCameraPresetSelect.innerHTML = '';

    availableCameraPresets.forEach((preset) => {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = `${preset.label} — ${preset.description}`;
      simulationCameraPresetSelect.appendChild(option);
    });

    const validSelectedPreset = availableCameraPresets.some((preset) => preset.id === selectedPreset)
      ? selectedPreset
      : (availableCameraPresets[0]?.id || defaultCameraPresetId);
    simulationCameraPresetSelect.value = validSelectedPreset;
    simulationCameraPresetSelect.disabled = availableCameraPresets.length === 0;
  }

  async function loadCameraPresets() {
    const requestId = ++sceneConfigRequest;
    const user = auth.currentUser;
    try {
      const response = await fetchApi('/api/blender/scene-config');
      if (!response.ok) throw new Error(`Camera preset lookup failed (${response.status})`);
      const payload = await response.json();
      if (requestId !== sceneConfigRequest || auth.currentUser !== user) return;
      latestSceneConfigPayload = payload;
      const presets = Array.isArray(payload?.presets) ? payload.presets : [];
      availableCameraPresets = presets.map((preset) => ({
            id: preset.id,
            label: preset.label,
            description: preset.description,
          }));
      fillCameraPresetOptions(payload?.default || simulationCameraPresetSelect.value || defaultCameraPresetId);
      sceneConfigStatus.textContent = payload.source === 'uploaded'
        ? 'Using uploaded camera and simulation settings. Object placement and avatar posture come from the server presets.'
        : 'Choose your object_presets.json. No objects are loaded without it.';
      return payload;
    } catch (error) {
      if (requestId !== sceneConfigRequest || auth.currentUser !== user) return;
      latestSceneConfigPayload = null;
      availableCameraPresets = [];
      fillCameraPresetOptions('');
      sceneConfigStatus.textContent = `Could not load scene configuration: ${error.message}`;
      return null;
    }
  }

  sceneConfigUpload?.addEventListener('click', async () => {
    const file = sceneConfigInput.files?.[0];
    if (!file) { sceneConfigStatus.textContent = 'Choose a JSON file first.'; return; }
    if (file.size > 131072) { sceneConfigStatus.textContent = 'Configuration must be at most 128 KiB.'; return; }
    const user = auth.currentUser;
    sceneConfigUpload.disabled = true;
    sceneConfigStatus.textContent = 'Uploading scene configuration…';
    try {
      if (!user) throw new Error('User not authenticated');
      const [token, body] = await Promise.all([user.getIdToken(), file.text()]);
      if (auth.currentUser !== user) return;
      const response = await fetch(`${apiBase}/api/blender/scene-config`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body,
      });
      await readApiResponse(response, 'Scene configuration upload');
      if (auth.currentUser !== user) return;
      const payload = await loadCameraPresets();
      if (auth.currentUser !== user) return;
      const configPayload = payload || latestSceneConfigPayload;
      if (configPayload) {
        sceneConfigStatus.textContent = 'Scene configuration saved. Loading objects into Sigma…';
        await applyScenePresetObjectsToSigma(configPayload);
        if (auth.currentUser !== user) return;
        sceneConfigStatus.textContent = 'Scene configuration saved. Object placement and avatar posture come from the server presets.';
      }
    } catch (error) {
      if (auth.currentUser === user) sceneConfigStatus.textContent = error.message;
    } finally {
      sceneConfigUpload.disabled = false;
    }
  });

  function getPreferredMemorySelection() {
    if (selectedFiles.size === 1) return [...selectedFiles][0];
    return availableMemoryFiles[0] || '';
  }

  function refreshSimulationRunOptions() {
    fillSelectOptions(simulationMemorySelect, availableMemoryFiles, 'No Maps available');
    fillCameraPresetOptions(simulationCameraPresetSelect.value || defaultCameraPresetId);

    const preferredMemory = getPreferredMemorySelection();
    if (preferredMemory) simulationMemorySelect.value = preferredMemory;
  }

  function getFilenameExtension(filename) {
    return String(filename || '').split('.').pop().toLowerCase();
  }

  function updateSimulationSceneSummary(sceneObjects = latestSigmaSceneState) {
    if (!simulationSceneSummary) return;

    const objectCount = Array.isArray(sceneObjects) ? sceneObjects.length : 0;
    if (!objectCount) {
      simulationSceneSummary.textContent = `Ava uses ${defaultSimulationBlendFilename} with no extra scene objects loaded yet.`;
      return;
    }

    const preview = sceneObjects
      .slice(0, 3)
      .map((item) => item.filename)
      .filter(Boolean)
      .join(', ');
    const suffix = objectCount > 3 ? ` +${objectCount - 3} more` : '';
    simulationSceneSummary.textContent = `Ava uses ${defaultSimulationBlendFilename} plus ${objectCount} loaded scene object${objectCount === 1 ? '' : 's'}: ${preview}${suffix}.`;
  }

  async function ensureObjectCatalogLoadedForPreset({ force = false } = {}) {
    if (!force && availableObjectFilenames.length) return;
    const userEmail = normalizeUserKey(auth.currentUser?.email);
    if (!userEmail) return;
    await loadObjectsList(userEmail);
  }

  function closeSimulationRunModal() {
    simulationRunModal.style.display = 'none';
    ++modalOpenToken;
    if (latestSimulationVideo) simulationRunVideo.pause();
  }

  async function openSimulationRunModal() {
    if (simulationRunModal.style.display === 'flex') return;
    const openToken = ++modalOpenToken;
    refreshSimulationRunOptions();
    if (!latestSimulationVideo?.url && !simulationSession) {
      simulationRunVideo.pause();
      simulationRunVideo.removeAttribute('src');
      simulationRunVideo.load();
      simulationRunVideo.style.display = 'none';
    }
    memoryZipInput.value = '';
    sceneConfigInput.value = '';
    if (!simulationSession) setSimulationStatus('Choose files to upload or reuse saved settings, then press Simulate live for in-scene motion in Sigma.', 'info');
    simulationRunModal.style.display = 'flex';
    const user = auth.currentUser;
    savedMemorySnapshot = null;
    snapshotStatus.textContent = 'Checking for a saved starting snapshot…';
    zipRequirement.textContent = '(checking)';
    try {
      const response = await fetchApi('/api/blender/memory-snapshots/current');
      const snapshot = response.status !== 404 ? validateSnapshot(await readApiResponse(response, 'Map snapshot lookup')) : null;
      if (auth.currentUser !== user || openToken !== modalOpenToken || simulationSession) return;
      savedMemorySnapshot = snapshot;
      snapshotStatus.textContent = savedMemorySnapshot ? `Saved starting snapshot: ${savedMemorySnapshot.filenames.length} Maps. Choose a ZIP to replace it.` : 'Existing Maps can be used; choose a ZIP to replace them.';
      zipRequirement.textContent = '(optional replacement)';
    } catch (error) {
      if (auth.currentUser !== user || openToken !== modalOpenToken || simulationSession) return;
      snapshotStatus.textContent = `Unable to load saved snapshot: ${error.message}`;
      zipRequirement.textContent = '(unknown)';
    }
    await loadCameraPresets();
    if (openToken !== modalOpenToken || simulationSession) return;
    const sceneState = await requestSigmaSceneState().catch((error) => {
      console.warn('[simulation] unable to fetch Sigma scene state before opening modal', error);
      return latestSigmaSceneState;
    });
    if (openToken !== modalOpenToken || simulationSession) return;
    latestSigmaSceneState = sceneState;
    updateSimulationSceneSummary(latestSigmaSceneState);
  }

  async function requestSigmaSceneState() {
    const sigmaFrame = document.getElementById('sigma-iframe');
    if (!sigmaFrame?.contentWindow) return [];

    const requestId = `scene-${++sigmaSceneRequestId}-${Date.now()}`;
    return new Promise((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        pendingSigmaSceneResolvers.delete(requestId);
        reject(new Error('Timed out waiting for Sigma scene state'));
      }, 2000);

      pendingSigmaSceneResolvers.set(requestId, (sceneObjects) => {
        window.clearTimeout(timeoutId);
        resolve(sceneObjects);
      });

      sigmaFrame.contentWindow.postMessage({ type: 'get-scene-state', requestId }, window.location.origin);
    });
  }

  let referencePreviewLoading = false;

  // Scene objects appear only once the user has supplied object_presets.json.
  // Opening Sigma loads nothing, and the server's built-in scene is no substitute.
  function requireSuppliedSceneConfig(config) {
    if (config?.source === 'default') {
      throw new Error('Choose your object_presets.json in the scene configuration field first. No objects are loaded without it.');
    }
  }

  function sanitizeInitialSceneTransform(value) {
    if (!value || typeof value !== 'object') return null;
    const position = Array.isArray(value.position) && value.position.length === 3 && value.position.every(Number.isFinite)
      ? value.position.map(Number)
      : null;
    const rotation = Array.isArray(value.rotation) && value.rotation.length === 3 && value.rotation.every(Number.isFinite)
      ? value.rotation.map(Number)
      : null;
    const scale = Array.isArray(value.scale) && value.scale.length === 3 && value.scale.every((entry) => Number.isFinite(entry) && entry > 0)
      ? value.scale.map(Number)
      : null;
    if (!position || !rotation || !scale) return null;
    return { position, rotation, scale };
  }

  function isAvatarSceneObject(filename) {
    if (!filename || typeof filename !== 'string') return false;
    const lower = filename.toLowerCase();
    return (
      lower.includes('ava')
      || lower.includes('avatar')
      || lower === 'ava_belted_cloth_hair_texture.glb'
      || lower === 'ava_1.8_dress_packed.glb'
      || lower === 'ava_1_8_dress_packed.glb'
    );
  }

  const referencePreviewFilename = 'ava_piano_reference_frame1.glb';
  // The static GLB was baked from this exact posture; it cannot reflect edits.
  const referencePoseHash = '90984fa09d67cede88aa01ea2f69cc3ea0b35c0f42ed9d676825196fef187826';

  async function matchesReferencePose(pose) {
    if (!pose || !globalThis.crypto?.subtle) return false;
    const bytes = new TextEncoder().encode(JSON.stringify(pose));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('') === referencePoseHash;
  }

  function isReferenceScene(initialScene) {
    const avatar = sanitizeInitialSceneTransform(initialScene?.avatar);
    const equal = (actual, expected) => actual && actual.every((value, i) => Math.abs(value - expected[i]) < 0.00001);
    const matches = (value, expected) => {
      const actual = sanitizeInitialSceneTransform(value);
      return actual && ['position', 'rotation', 'scale'].every((key) => equal(actual[key], expected[key]));
    };
    // The proxy is a baked snapshot, not an alternative source of placement.
    // Reject it if any of the placement inputs captured in it have changed.
    const pianoName = 'Grand_Piano_Full_rigged_rev_02_audio_static.blend';
    const pianoTransform = { position: [1.85, 1.2, 0], rotation: [0, 0, -1.57], scale: [1.2, 1.2, 1.2] };
    const objects = initialScene?.objects || {};
    const allowed = new Set([pianoName.toLowerCase(), pianoName.replace('.blend', '.glb').toLowerCase()]);
    const entries = Object.entries(objects);
    const environment = initialScene?.environment || {};
    const parts = {
      [`${pianoName}::Bench`]: { position: [0.015523076057434082, -1.4031533002853394, -1.5971106392953516e-7], rotation: [0, 0, -3.4481383026641055e-11], scale: [0.42202237248420715, 0.3349383771419525, 0.3349383771419525] },
      [`${pianoName}::Keys_White_Rigged.028`]: { position: [0.0102614164352417, -1.099737524986267, 0.6585258841514587], rotation: [0, 0, 0], scale: [0.008293287828564644, 0.006610400974750519, 0.006610400974750519] },
    };
    const nonGeometry = new Set(['ground_skin', 'backlight', 'mainlight', 'backlight.001', 'backlight.002']);
    return matches(avatar, { position: [-0.231956616, 1.178969979, -0.429554999], rotation: [0, 0, 1.535679817], scale: [1, 1, 1] }) &&
      entries.length > 0 && entries.every(([name, value]) => allowed.has(name.toLowerCase()) && matches(value, pianoTransform)) &&
      Object.entries(parts).every(([name, value]) => matches(environment[name], value)) &&
      Object.keys(environment).every((name) => Object.hasOwn(parts, name) || nonGeometry.has(name));
  }

  function normalizeSceneFilename(name) {
    return String(name || '').trim().toLowerCase();
  }

  function sceneFilenameStem(name) {
    return normalizeSceneFilename(name).replace(/\.(blend1?|glb|gltf|obj|fbx)$/i, '');
  }

  function collectPresetSceneObjects(config) {
    if (!config || typeof config !== 'object') return [];
    const presets = Array.isArray(config.presets)
      ? config.presets
      : (config.presets && typeof config.presets === 'object'
          ? Object.entries(config.presets).map(([id, value]) => ({ id, ...(value || {}) }))
          : []);
    const preset = presets.find((entry) => entry?.id === config.default) || presets[0];
    const initialScene = preset?.initial_scene && typeof preset.initial_scene === 'object' ? preset.initial_scene : {};
    return Object.entries(initialScene.objects || {})
      .map(([filename, transform]) => {
        const clean = sanitizeInitialSceneTransform(transform);
        if (!clean || !filename) return null;
        return {
          filename,
          position: clean.position,
          rotation: clean.rotation,
          scale: clean.scale,
          visible: true,
        };
      })
      .filter(Boolean);
  }

  function mergeSceneObjectsForSimulation(config, sigmaSceneState) {
    const sigma = Array.isArray(sigmaSceneState)
      ? sigmaSceneState.filter((entry) => !isAvatarSceneObject(entry?.filename))
      : [];
    const allPresetObjects = collectPresetSceneObjects(config);
    // A blend and GLB of the same model are alternatives, not two instruments.
    const blendStems = new Set(allPresetObjects.filter((entry) => /\.blend1?$/i.test(entry.filename))
      .map((entry) => sceneFilenameStem(entry.filename)));
    const presetObjects = allPresetObjects.filter((entry) => /\.blend1?$/i.test(entry.filename) ||
      !blendStems.has(sceneFilenameStem(entry.filename)));
    if (!presetObjects.length) return sigma;

    const exact = new Map();
    const stem = new Map();
    for (const entry of presetObjects) {
      const fileKey = normalizeSceneFilename(entry.filename);
      const stemKey = sceneFilenameStem(entry.filename);
      if (fileKey) exact.set(fileKey, entry);
      if (stemKey) stem.set(stemKey, entry);
    }

    const merged = [];
    const consumed = new Set();

    for (const entry of sigma) {
      const fileKey = normalizeSceneFilename(entry?.filename);
      const stemKey = sceneFilenameStem(entry?.filename);
      const preset = exact.get(fileKey) || stem.get(stemKey);
      if (preset) {
        merged.push({ ...entry, ...preset, filename: preset.filename });
        consumed.add(normalizeSceneFilename(preset.filename));
      } else {
        merged.push(entry);
      }
    }

    for (const entry of presetObjects) {
      const key = normalizeSceneFilename(entry.filename);
      if (!consumed.has(key)) merged.push(entry);
    }

    return merged;
  }

  function resolvePresetObjectFilename(name) {
    if (!name || typeof name !== 'string') return null;
    if (/\.(blend|blend1)$/i.test(name)) {
      // Sigma cannot load .blend directly. Always resolve to a renderable derivative.
      return findConvertedOutput(name, availableObjectFilenames);
    }
    const exact = availableObjectFilenames.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return exact || null;
  }

  function resolvePresetAvatarFilename() {
    const renderable = availableObjectFilenames.filter((name) => {
      const ext = (name.split('.').pop() || '').toLowerCase();
      return RENDERABLE_EXTS.has(ext);
    });
    if (!renderable.length) return null;

    const preferred = [
      'ava_belted_cloth_hair_texture.glb',
      'ava_1.8_dress_packed.glb',
      'ava_1.8_dress_preview.glb',
      'ava_1.8_dress_packed.gltf',
      'ava_1_8_dress_packed.glb',
    ];
    for (const candidate of preferred) {
      const exact = renderable.find((name) => name.toLowerCase() === candidate.toLowerCase());
      if (exact) return exact;
    }

    const convertedDefault = findConvertedOutput(defaultSimulationBlendFilename, availableObjectFilenames);
    if (convertedDefault) return convertedDefault;

    return renderable.find((name) => name.toLowerCase().includes('ava')) || null;
  }

  async function resolveRenderableObjectUrl(userEmail, requestedName) {
    const resolved = resolvePresetObjectFilename(requestedName);
    if (resolved && RENDERABLE_EXTS.has((resolved.split('.').pop() || '').toLowerCase())) {
      const objectRef = ref(storage, `users/${userEmail}/objects/${resolved}`);
      return { filename: resolved, url: await getDownloadURL(objectRef) };
    }

    if (/\.(blend|blend1)$/i.test(requestedName)) {
      const convertResponse = await convertBlendOnBackend(requestedName, null);
      const url = await resolveConvertedModelUrl(convertResponse);
      const outputName = convertResponse?.filename || findConvertedOutput(requestedName, availableObjectFilenames);
      if (outputName && !availableObjectFilenames.includes(outputName)) availableObjectFilenames.push(outputName);
      return { filename: outputName || requestedName, url };
    }

    return null;
  }

  async function applyScenePresetObjectsToSigma(config, {
    replaceFilenames = null,
    preferRiggedAvatar = false,
  } = {}) {
    const userEmail = normalizeUserKey(auth.currentUser?.email);
    if (!userEmail || !config || typeof config !== 'object') return;

    const presets = Array.isArray(config.presets)
      ? config.presets
      : (config.presets && typeof config.presets === 'object'
          ? Object.entries(config.presets).map(([id, value]) => ({ id, ...(value || {}) }))
          : []);
    const preset = presets.find((entry) => entry?.id === config.default) || presets[0];
    const initialScene = preset?.initial_scene && typeof preset.initial_scene === 'object' ? preset.initial_scene : {};
    await ensureObjectCatalogLoadedForPreset();
    let referenceUrl = null;
    const referenceMatches = isReferenceScene(initialScene) && await matchesReferencePose(initialScene.avatar_pose);
    if (referenceMatches) {
      if (!availableObjectFilenames.includes(referencePreviewFilename)) {
        await ensureObjectCatalogLoadedForPreset({ force: true });
      }
      if (availableObjectFilenames.includes(referencePreviewFilename)) {
        const objectRef = ref(storage, `users/${userEmail}/objects/${referencePreviewFilename}`);
        referenceUrl = await getDownloadURL(objectRef);
      }
    }
    if (referenceUrl && !preferRiggedAvatar) {
      if (referencePreviewLoading) return;
      referencePreviewLoading = true;
      try {
        sigmaBtn.click();
        if (!simulationSession) setSimulationStatus('Loading the seated preview into Sigma. The model is large; download and processing may take time.', 'info');
        await loadObjectInSigma(referenceUrl, referencePreviewFilename, {
          transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          fitView: false, referenceCamera: true, replaceScene: !replaceFilenames,
          replaceFilenames,
        });
        if (!simulationSession) setSimulationStatus('Loaded the static reference first-frame scene into Sigma; it is not an animated rig.', 'info');
        return;
      } catch (error) {
        const detail = String(error?.message || error || 'unknown error');
        console.warn('[simulation] seated reference preview load failed; falling back to preset objects', detail);
        if (!simulationSession) setSimulationStatus(`Seated preview load failed (${detail}). Falling back to preset scene objects…`, 'info');
      } finally {
        referencePreviewLoading = false;
      }
    }
    if (initialScene.avatar_pose) {
      const avatarFilename = resolvePresetAvatarFilename();
      let poseError = avatarFilename ? null : new Error('no rigged Ava GLB was found in your objects');
      // Fetched alongside the models, so it is ready before Ava has downloaded.
      const startPose = avatarFilename
        ? await fetchAvatarStartPose(avatarFilename).catch((error) => { poseError = error; return null; })
        : null;
      sigmaBtn.click();
      if (!simulationSession) setSimulationStatus('Loading the scene. The models are large, so this can take a little while.', 'info');
      // Never show the unposed rig: without a pose, load only the other objects.
      await loadPosedSceneInSigma(initialScene, startPose && avatarFilename, { startPose, replaceFilenames: replaceFilenames || [] });
      if (!simulationSession) {
        setSimulationStatus(poseError
          ? `Loaded the scene without Ava because her starting pose is unavailable: ${poseError.message || poseError}`
          : 'Scene ready. Ava is in her starting pose.', poseError ? 'error' : 'success');
      }
      return;
    }
    const objectEntries = Object.entries(initialScene.objects || {})
      .map(([name, transform]) => ({ name, transform: sanitizeInitialSceneTransform(transform) }))
      .filter((entry) => entry.transform);

    const avatarTransform = sanitizeInitialSceneTransform(initialScene.avatar);
    const avatarFilename = resolvePresetAvatarFilename();
    if (avatarFilename) {
      objectEntries.unshift({
        name: avatarFilename,
        transform: avatarTransform || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      });
    }

    const dedupedEntries = [];
    const seenNames = new Set();
    for (const entry of objectEntries) {
      const key = String(entry.name || '').toLowerCase();
      if (!key || seenNames.has(key)) continue;
      seenNames.add(key);
      dedupedEntries.push(entry);
    }

    if (!dedupedEntries.length) return;

    sigmaBtn.click();
    await ensureObjectCatalogLoadedForPreset();

    const loaded = [];
    for (const entry of dedupedEntries) {
      try {
        const resolved = await resolveRenderableObjectUrl(userEmail, entry.name);
        if (!resolved?.url || !resolved.filename) continue;
        await loadObjectInSigma(resolved.url, resolved.filename, { transform: entry.transform, fitView: false });
        loaded.push(resolved.filename);
      } catch (error) {
        console.warn('[simulation] skipped preset object load', { name: entry.name, error: error?.message || error });
      }
    }

    if (loaded.length) {
      setSimulationStatus(`Loaded ${loaded.length} preset scene object${loaded.length === 1 ? '' : 's'} into Sigma.`, 'info');
      return;
    }

    // Fallback for environments where preset resolution/conversion is unavailable.
    const rankFallbackFilename = (name) => {
      const lower = String(name || '').toLowerCase();
      if (lower === referencePreviewFilename) return 100;
      if (lower.includes('piano') || lower.includes('grand_piano') || lower.includes('bench') || lower.includes('keys')) return 0;
      if (lower.includes('ava') || lower.includes('avatar')) return 3;
      return 2;
    };
    const presetPreferredNames = dedupedEntries.map((entry) => resolvePresetObjectFilename(entry.name) || entry.name)
      .filter(Boolean);
    const fallbackCandidates = availableObjectFilenames.filter((name) => {
      const ext = (name.split('.').pop() || '').toLowerCase();
      return RENDERABLE_EXTS.has(ext);
    }).sort((a, b) => {
      const rankDiff = rankFallbackFilename(a) - rankFallbackFilename(b);
      if (rankDiff) return rankDiff;
      const aPreset = presetPreferredNames.some((candidate) => String(candidate).toLowerCase() === String(a).toLowerCase()) ? 0 : 1;
      const bPreset = presetPreferredNames.some((candidate) => String(candidate).toLowerCase() === String(b).toLowerCase()) ? 0 : 1;
      if (aPreset !== bPreset) return aPreset - bPreset;
      return String(a).localeCompare(String(b));
    });
    for (const filename of fallbackCandidates.slice(0, 6)) {
      try {
        const objectRef = ref(storage, `users/${userEmail}/objects/${filename}`);
        const url = await getDownloadURL(objectRef);
        await loadObjectInSigma(url, filename, { fitView: false });
        loaded.push(filename);
      } catch (error) {
        console.warn('[simulation] fallback object load failed', { filename, error: error?.message || error });
      }
    }
    if (loaded.length) {
      setSimulationStatus(`Loaded ${loaded.length} scene object${loaded.length === 1 ? '' : 's'} into Sigma (fallback).`, 'info');
    } else {
      setSimulationStatus('Could not load scene objects into Sigma. Check object uploads and conversion availability.', 'error');
    }
  }

  function findAvatarBlend(avatarFilename) {
    const blends = availableObjectFilenames.filter((name) => /\.blend$/i.test(name));
    return blends.find((name) => sceneFilenameStem(name) === sceneFilenameStem(avatarFilename)) ||
      blends.find((name) => findConvertedOutput(name, availableObjectFilenames) === avatarFilename) || null;
  }

  function collectPosedSceneModels(initialScene) {
    // The preset lists a model's .blend and .glb; both resolve to one GLB here.
    const models = new Map();
    for (const [name, value] of Object.entries(initialScene.objects || {})) {
      const transform = sanitizeInitialSceneTransform(value);
      const filename = transform && resolvePresetObjectFilename(name);
      if (!filename) {
        console.warn('[simulation] preset object is unavailable', name);
        continue;
      }
      const model = models.get(filename) || { transform, partTransforms: {} };
      for (const [key, part] of Object.entries(initialScene.environment || {})) {
        if (key.startsWith(`${name}::`)) model.partTransforms[key.slice(name.length + 2)] = part;
      }
      models.set(filename, model);
    }
    return models;
  }

  // A file the saved scene places is shown where the scene puts it, not fitted to the view.
  async function scenePlacementFor(filename) {
    try {
      const config = await readApiResponse(await fetchApi('/api/blender/scene-config'), 'Scene configuration');
      if (!config || config.source === 'default') return null;
      const presets = Array.isArray(config.presets) ? config.presets
        : Object.entries(config.presets || {}).map(([id, value]) => ({ id, ...(value || {}) }));
      const preset = presets.find((item) => item.id === config.default) || presets[0];
      const initialScene = preset?.initial_scene && typeof preset.initial_scene === 'object' ? preset.initial_scene : {};
      return collectPosedSceneModels(initialScene).get(filename) || null;
    } catch (error) {
      console.warn('[upload] scene placement unavailable:', filename, error?.message || error);
      return null;
    }
  }

  async function fetchAvatarStartPose(avatarFilename) {
    const blend = findAvatarBlend(avatarFilename);
    if (!blend) throw new Error(`the Blender file for ${avatarFilename} is missing`);
    const payload = await readApiResponse(
      await fetchApi(`/api/blender/avatar-start-pose?avatar_filename=${encodeURIComponent(blend)}`), 'Starting pose');
    if (!payload?.motion) throw new Error('the server returned no starting pose');
    return payload.motion;
  }

  // One load at a time: Simulate live waits for a scene that is already loading
  // rather than downloading the same large models again.
  let posedSceneLoad = null;
  function loadPosedSceneInSigma(initialScene, avatarFilename, options) {
    const previous = posedSceneLoad;
    const current = (async () => {
      await previous?.catch(() => {});
      await loadPosedScene(initialScene, avatarFilename, options);
    })();
    posedSceneLoad = current;
    current.catch(() => {}).then(() => { if (posedSceneLoad === current) posedSceneLoad = null; });
    return current;
  }

  async function loadPosedScene(initialScene, avatarFilename, { replaceFilenames = [], startPose = null, isCurrent = () => true } = {}) {
    if (!isCurrent()) return;
    const userEmail = normalizeUserKey(auth.currentUser?.email);
    const models = collectPosedSceneModels(initialScene);
    const loaded = new Map((await requestSigmaSceneState()).map((item) => [item.filename, item]));
    const load = async (filename, options) => {
      if (!isCurrent()) return;
      const url = await getDownloadURL(ref(storage, `users/${userEmail}/objects/${filename}`));
      if (!isCurrent()) return;
      await loadObjectInSigma(url, filename, { ...options, fitView: false });
    };
    for (const [filename, options] of models) {
      if (!loaded.get(filename)?.presetPlaced) await load(filename, options);
    }
    if (avatarFilename && !(loaded.get(avatarFilename)?.presetPlaced && loaded.get(avatarFilename)?.posed)) {
      const pose = await startPose;
      await load(avatarFilename, {
        transform: sanitizeInitialSceneTransform(initialScene.avatar) || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        ...(pose ? { startPose: pose } : { hidden: true }), referenceCamera: true,
      });
    }
    if (!isCurrent()) return;
    // Drop the static reference and older copies only once replacements are in.
    const frame = document.getElementById('sigma-iframe').contentWindow;
    for (const filename of new Set([...replaceFilenames, referencePreviewFilename])) {
      if (filename !== avatarFilename && !models.has(filename)) {
        frame.postMessage({ type: 'remove-model', filename }, window.location.origin);
      }
    }
  }

  async function resolveStoragePathUrl(storagePath) {
    if (!storagePath) throw new Error('Missing storage path for simulation result');
    return getDownloadURL(ref(storage, storagePath));
  }

  function validateSnapshot(snapshot) {
    if (!snapshot || !/^[0-9a-f]{64}$/.test(snapshot.memory_snapshot_id) ||
        !Array.isArray(snapshot.filenames) || !snapshot.filenames.length ||
        snapshot.filenames.some(name => typeof name !== 'string' || !/^[a-z]{5}[0-9]{5}\.json$/.test(name)) ||
        new Set(snapshot.filenames).size !== snapshot.filenames.length) {
      throw new Error('Invalid Map snapshot response.');
    }
    return snapshot;
  }

  async function runLiveRigPreview() {
    const session = beginSimulationSession();
    if (!session) return;
    session.live = true;
    session.liveId = `live-${session.token}-${Date.now()}`;
    const configFile = sceneConfigInput.files?.[0];
    const zipFile = memoryZipInput.files?.[0];
    simulationRunModal.style.display = 'none';
    sigmaBtn.click();
    startSimulationProgress(session);
    setSimulationStatus('Preparing live simulation…', 'info');
    // Browsers allow sound only from a click, so ask for it now, not when the motion arrives.
    document.getElementById('sigma-iframe').contentWindow?.prepareLiveSound?.();
    try {
      if (!session.user) throw new Error('User not authenticated.');
      const fps = Number(simulationLiveFps.value);
      if (!Number.isInteger(fps) || fps < 12 || fps > 60) throw new Error('Live preview FPS must be an integer from 12 to 60.');
      if (!document.getElementById('sigma-iframe')?.contentWindow) throw new Error('Sigma is unavailable.');
      const token = await session.user.getIdToken();
      if (!isCurrentSession(session)) return;
      setSimulationStatus(configFile ? 'Uploading scene configuration…' : 'Loading scene configuration…', 'info');
      const configResponse = await fetch(`${apiBase}/api/blender/scene-config`, {
        method: configFile ? 'PUT' : 'GET', signal: session.controller.signal,
        headers: { Authorization: `Bearer ${token}`, ...(configFile ? { 'Content-Type': 'application/json' } : {}) },
        ...(configFile ? { body: configFile } : {}),
      });
      const config = await readApiResponse(configResponse, 'Scene configuration');
      if (!isCurrentSession(session)) return;
      // No upload is needed: without a saved scene the server's own object presets are used.
      if (configFile) sceneConfigInput.value = '';
      // Psi shows the Maps as they are stored now, which a pause may have changed.
      psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
      const presets = Array.isArray(config.presets) ? config.presets :
        Object.entries(config.presets || {}).map(([id, value]) => ({ id, ...(value || {}) }));
      const preset = presets.find((item) => item.id === config.default) || presets[0];
      // The browser cannot evaluate Blender's rig constraints, so a scene with
      // a Blender starting pose gets motion Blender has already evaluated.
      const posedScene = preset?.initial_scene?.avatar_pose ? preset.initial_scene : null;
      if (zipFile) {
        setSimulationStatus('Uploading starting Maps…', 'info');
        const zipResponse = await fetch(`${apiBase}/api/blender/memory-snapshots`, {
          method: 'POST', signal: session.controller.signal,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' }, body: zipFile,
        });
        savedMemorySnapshot = validateSnapshot(await readApiResponse(zipResponse, 'Map ZIP upload'));
        if (!isCurrentSession(session)) return;
        memoryZipInput.value = '';
        await loadUserFiles(session.user.email);
        if (!isCurrentSession(session)) return;
        psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
      }
      // Same meaning as Play: a number plays once for that long, N/A repeats.
      const configuredDuration = config.simulation?.duration_seconds;
      const durationSeconds = Number(typeof configuredDuration === 'number' ? configuredDuration : simulationDurationInput.value || 0);
      // A Map typed by hand wins; then the scene's own starting Map, so selecting
      // another Map in the list to look at it never changes what the scene plays.
      const memoryFilename = simulationMemoryManual.value.trim() || config.simulation?.start_memory_filename ||
        (zipFile ? [...savedMemorySnapshot.filenames].sort()[0] : simulationMemorySelect.value) || null;
      if (!memoryFilename || !/^[a-z]{5}[0-9]{5}\.json$/.test(memoryFilename)) throw new Error('Choose a valid starting Map.');
      if (zipFile && !savedMemorySnapshot.filenames.includes(memoryFilename)) throw new Error(`Starting Map ${memoryFilename} is not in the ZIP.`);
      if (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 30) throw new Error('Duration must be between 1 and 30 seconds.');
      const settings = { memoryFilename, durationSeconds, armatureName: simulationArmatureInput.value.trim() || null };
      session.memoryFilename = memoryFilename;
      setSimulationStatus('Preparing Sigma scene objects for live motion…', 'info');
      const sceneState = await requestSigmaSceneState();
      if (!isCurrentSession(session)) return;
      latestSigmaSceneState = sceneState;
      const presetStems = new Set(collectPresetSceneObjects(config).map((item) => sceneFilenameStem(item.filename)));
      const replaceFilenames = sceneState.filter((item) => isAvatarSceneObject(item.filename) ||
        presetStems.has(sceneFilenameStem(item.filename))).map((item) => item.filename);
      const planRequest = {
        start_memory_filename: settings.memoryFilename,
        duration_seconds: settings.durationSeconds,
        fps,
        armature_name: settings.armatureName,
        camera_preset: null,
      };
      let payload;
      if (posedScene) {
        await ensureObjectCatalogLoadedForPreset({ force: true });
        if (!isCurrentSession(session)) return;
        const avatarFilename = resolvePresetAvatarFilename();
        if (!avatarFilename) throw new Error('No rigged Ava GLB was found in your objects. Upload one and try again.');
        const avatarBlend = findAvatarBlend(avatarFilename);
        if (!avatarBlend) throw new Error(`The Blender file for ${avatarFilename} was not found in your objects. Upload it and try again.`);
        // Evaluate the motion first: if that fails, the current scene is untouched.
        setSimulationStatus('Blender is preparing the motion from your Map. This can take a minute…', 'info');
        let baking = true;
        if (!sceneState.length) {
          // Nothing to protect in an empty scene, so show Ava in her starting
          // pose meanwhile. If this fails, the load after the motion reports it.
          const isCurrent = () => isCurrentSession(session);
          const startPose = fetchAvatarStartPose(avatarFilename);
          startPose.catch(() => {});
          loadPosedSceneInSigma(posedScene, avatarFilename, { startPose, isCurrent })
            .then(() => {
              if (baking && isCurrent()) setSimulationStatus('Scene ready. Blender is still preparing the motion from your Map…', 'info');
            })
            .catch((error) => console.warn('[simulation] early scene load failed', error));
        }
        const response = await postSimulationJson('/playback/live-motion', {
          ...planRequest, avatar_filename: avatarBlend,
          // N/A plays the whole piece; a number plays that many seconds of it.
          piano_performance: configuredDuration === 'N/A' ? 'full' : 'clip',
        }, session, session.liveId);
        payload = await readApiResponse(response, 'Live motion');
        baking = false;
        if (!isCurrentSession(session)) return;
        if (!payload.motion) throw new Error('The server returned no Blender motion.');
        payload.repeat = configuredDuration === 'N/A';
        setSimulationStatus('Motion ready. Loading the scene…', 'info');
        await loadPosedSceneInSigma(posedScene, avatarFilename, { replaceFilenames, isCurrent: () => isCurrentSession(session) });
      } else {
        await applyScenePresetObjectsToSigma(config, { replaceFilenames, preferRiggedAvatar: true });
        if (!isCurrentSession(session)) return;
        setSimulationStatus('Requesting an experimental live plan…', 'info');
        const response = await postSimulationJson('/playback/live-plan', planRequest, session, session.liveId);
        payload = await readApiResponse(response, 'Live planning');
      }
      if (!isCurrentSession(session)) return;
      if (payload.version !== 1 || !payload.plan || typeof payload.plan !== 'object') throw new Error('Unsupported or invalid live plan version.');
      sigmaBtn.click();
      setSimulationStatus('Sending plan to Sigma…', 'info');
      session.ackTimeout = setTimeout(() => {
        if (!isCurrentSession(session)) return;
        stopSimulation();
        setSimulationStatus('Sigma did not acknowledge the live plan. Reload Sigma and try again.', 'error');
      }, 5000);
      document.getElementById('sigma-iframe').contentWindow.postMessage({
        type: 'live-plan', requestId: session.liveId, payload, approximateMappingConfirmed: true,
      }, window.location.origin);
    } catch (error) {
      if (!isCurrentSession(session)) return;
      stopSimulation();
      setSimulationStatus(`Live preview failed: ${error?.message || error}`, 'error');
    }
  }

  async function runAvaSimulation() {
    const user = auth.currentUser;
    if (!user) { setSimulationStatus('User not authenticated.', 'error'); return; }
    const session = beginSimulationSession();
    if (!session) return;
    simulationRunModal.style.display = 'none';
    startSimulationProgress(session);
    setSimulationStatus('Preparing simulation and checking your account…', 'info');
    const check = () => {
      if (!isCurrentSession(session) || auth.currentUser !== user) throw new DOMException('Stopped', 'AbortError');
    };
    const traceId = `sim-${Date.now()}-${crypto.randomUUID()}`;
    try {
      const token = await user.getIdToken();
      check();
      const configFile = sceneConfigInput.files?.[0];
      const zipFile = memoryZipInput.files?.[0];
      snapshotStatus.textContent = zipFile ? 'The selected ZIP will be validated by the server.' : 'Checking for a saved starting snapshot…';
      zipRequirement.textContent = zipFile ? '(selected)' : '(checking)';
      if (!zipFile) {
        setSimulationStatus('Checking saved Map snapshot…', 'info');
        const snapshotResponse = await fetch(`${apiBase}/api/blender/memory-snapshots/current`, {
          signal: session.controller.signal, headers: { Authorization: `Bearer ${token}` },
        });
        if (snapshotResponse.status === 404) {
          check();
          savedMemorySnapshot = null;
          snapshotStatus.textContent = 'A Maps ZIP is required for the first run.';
          zipRequirement.textContent = '(required)';
          throw new Error('A Maps ZIP is required for the first run.');
        }
        const snapshot = validateSnapshot(await readApiResponse(snapshotResponse, 'Map snapshot lookup'));
        check();
        savedMemorySnapshot = snapshot;
        snapshotStatus.textContent = `Saved starting snapshot: ${snapshot.filenames.length} Maps.`;
        zipRequirement.textContent = '(optional replacement)';
      }
      let configResponse;
      if (configFile) {
        setSimulationStatus('Validating and uploading scene JSON…', 'info');
        configResponse = await fetch(`${apiBase}/api/blender/scene-config`, {
          method: 'PUT', signal: session.controller.signal,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: configFile,
        });
      } else {
        setSimulationStatus('Loading saved scene configuration…', 'info');
        configResponse = await fetch(`${apiBase}/api/blender/scene-config`, {
          signal: session.controller.signal, headers: { Authorization: `Bearer ${token}` },
        });
      }
      const config = await readApiResponse(configResponse, 'Scene configuration');
      check();
      requireSuppliedSceneConfig(config);
      if (configFile) {
        sceneConfigInput.value = '';
        sceneConfigStatus.textContent = 'Scene configuration saved. Object placement and avatar posture come from the server presets; ZIP uploads and renders are separate.';
      }
      if (zipFile) {
        setSimulationStatus('Validating and uploading Maps ZIP…', 'info');
        const zipResponse = await fetch(`${apiBase}/api/blender/memory-snapshots`, {
          method: 'POST', signal: session.controller.signal,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' }, body: zipFile,
        });
        const uploadedSnapshot = validateSnapshot(await readApiResponse(zipResponse, 'Map ZIP upload'));
        check();
        savedMemorySnapshot = uploadedSnapshot;
        memoryZipInput.value = '';
        snapshotStatus.textContent = `Saved snapshot and replaced Maps: ${savedMemorySnapshot.filenames.length} Maps.`;
        zipRequirement.textContent = '(optional replacement)';
        await loadUserFiles(user.email);
        psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
      }
      const names = savedMemorySnapshot.filenames;
      const settings = config.simulation || {};
      const startMemory = settings.start_memory_filename || [...names].sort()[0];
      if (!names.includes(startMemory)) throw new Error(`Starting Map ${startMemory} is not in the ZIP.`);
      const repeat = settings.duration_seconds === 'N/A';
      check();
      setSimulationStatus(`Preparing the scene for ${startMemory}…`, 'info');
      const sceneState = await requestSigmaSceneState();
      check();
      latestSigmaSceneState = sceneState;
      updateSimulationSceneSummary(latestSigmaSceneState);

      // A standing avatar separately loaded into Sigma is not the render pose.
      // Replace only the matching preview models, preserving unrelated objects.
      const currentPreset = Array.isArray(config.presets) && config.presets.find((item) => item.id === config.default);
      const currentReferenceMatches = currentPreset && isReferenceScene(currentPreset.initial_scene) &&
        await matchesReferencePose(currentPreset.initial_scene?.avatar_pose);
      check();
      if (!currentReferenceMatches || !sceneState.some((item) => item.filename === referencePreviewFilename)) {
        const presetStems = new Set(collectPresetSceneObjects(config).map((item) => sceneFilenameStem(item.filename)));
        const replaceFilenames = sceneState.filter((item) => isAvatarSceneObject(item.filename) ||
          presetStems.has(sceneFilenameStem(item.filename))).map((item) => item.filename);
        await applyScenePresetObjectsToSigma(config, { replaceFilenames }).catch((error) => {
          console.warn('[simulation] Sigma preview could not be loaded', error);
          setSimulationStatus(`Sigma preview unavailable: ${error.message || error}`, 'error');
        });
      }

      const simulationSceneObjects = mergeSceneObjectsForSimulation(config, sceneState);

      setSimulationStatus(`Starting with ${startMemory}. The server is preparing and rendering the video; this can take several minutes. Progress and remaining time are unavailable.`, 'info');
      const response = await postSimulationJson(`/api/blender/simulate/${encodeURIComponent(defaultSimulationBlendFilename)}`, {
        memory_snapshot_id: savedMemorySnapshot.memory_snapshot_id,
        start_memory_filename: startMemory,
        duration_seconds: repeat ? null : settings.duration_seconds,
        camera_preset: config.default,
        embodiment_mode: 'simulation',
        scene_objects: simulationSceneObjects,
      }, session, traceId);
      const payload = await readApiResponse(response, 'Simulation');
      check();
      setSimulationStatus('Render finished. Preparing video playback…', 'info');
      const videoUrl = payload.url || await resolveStoragePathUrl(payload.storage_path);
      check();
      latestSimulationVideo = { url: safeResultUrl(videoUrl), repeat: Boolean(repeat), startMemory };
      simulationRunVideo.src = latestSimulationVideo.url;
      simulationRunVideo.loop = latestSimulationVideo.repeat;
      simulationRunVideo.style.display = 'block';
      simulationRunVideo.onerror = () => {
        if (session.token !== simulationSessionToken || session.controller.signal.aborted || auth.currentUser !== user) return;
        simulationRunStop.disabled = true;
        setSimulationStatus('The rendered video could not be played.', 'error');
      };
      const mode = repeat ? 'Repeating the same clip; this is not live streaming.' : 'Playing once.';
      if (simulationRunModal.style.display !== 'flex') {
        setSimulationStatus(`Render finished for ${startMemory}. Open Play to view the rendered clip.`, 'info');
      } else {
        setSimulationStatus(`Render finished for ${startMemory}. ${mode}`, 'success');
        try { await simulationRunVideo.play(); }
        catch (error) {
          check();
          if (error?.name === 'AbortError') {
            setSimulationStatus(`Video playback was interrupted by the browser. Use the video controls to continue. ${mode}`, 'info');
            return;
          }
          if (error?.name !== 'NotAllowedError') throw error;
          setSimulationStatus(`Autoplay was blocked; use the video controls. ${mode}`, 'info');
        }
      }
    } catch (error) {
      if (!isCurrentSession(session) || auth.currentUser !== user) return;
      console.error('[simulation] render failed', { traceId, error });
      if (zipRequirement.textContent === '(checking)') {
        snapshotStatus.textContent = `Unable to load saved snapshot: ${error?.message || error}`;
        zipRequirement.textContent = '(unknown)';
      }
      simulationRunVideo.onerror = null;
      simulationRunVideo.pause();
      simulationRunVideo.removeAttribute('src');
      simulationRunVideo.load();
      simulationRunVideo.style.display = 'none';
      setSimulationStatus(`Render failed (${traceId}): ${error?.message || error}`, 'error');
    } finally {
      if (isCurrentSession(session) && auth.currentUser === user) {
        finishSimulationSession(session);
        if (simulationRunVideo.style.display !== 'none' && !simulationRunVideo.error) simulationRunStop.disabled = false;
      }
    }
  }

  function playBufferedVideo(session, segment) {
    return new Promise((resolve, reject) => {
      const signal = session.controller.signal;
      let settled = false;
      const cleanup = () => {
        settled = true;
        simulationRunVideo.removeEventListener('ended', onEnded);
        simulationRunVideo.removeEventListener('error', onError);
        simulationRunVideo.removeEventListener('playing', onPlaying);
        simulationRunVideo.removeEventListener('waiting', onWaiting);
        signal.removeEventListener('abort', onAbort);
      };
      const onEnded = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error('The rendered video could not be played.')); };
      const onAbort = () => { cleanup(); reject(new DOMException('Stopped', 'AbortError')); };
      const onPlaying = () => {
        if (isCurrentSession(session)) setSimulationStatus(`Playing clip ${segment}. The next clip will be planned and rendered after this one ends.`, 'success');
      };
      const onWaiting = () => {
        if (isCurrentSession(session)) setSimulationStatus(`Buffering clip ${segment}…`, 'info');
      };
      simulationRunVideo.addEventListener('ended', onEnded);
      simulationRunVideo.addEventListener('error', onError);
      simulationRunVideo.addEventListener('playing', onPlaying);
      simulationRunVideo.addEventListener('waiting', onWaiting);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      (async () => {
        try {
          await simulationRunVideo.play();
        } catch (error) {
          if (settled || !isCurrentSession(session)) return;
          if (error?.name === 'NotAllowedError') {
            setSimulationStatus(`Autoplay was blocked for clip ${segment}. Use the video controls to play it; the next clip will be rendered after it ends.`, 'info');
          } else {
            cleanup();
            reject(error);
          }
        }
      })();
    });
  }

  async function playBufferedClips() {
    let settings;
    try { settings = readSimulationSettings(true); } catch (error) {
      setSimulationStatus(error.message, 'error');
      return;
    }
    const session = beginSimulationSession();
    if (!session) return;
    let segment = 0;
    let traceId = '';
    try {
      setSimulationStatus('Preparing scene for buffered playback…', 'info');
      const sceneState = await requestSigmaSceneState().catch(() => latestSigmaSceneState);
      if (!isCurrentSession(session)) return;
      latestSigmaSceneState = sceneState;
      updateSimulationSceneSummary(sceneState);

      while (isCurrentSession(session)) {
        segment += 1;
        traceId = `buffer-${Date.now()}-${crypto.randomUUID()}`;
        setSimulationStatus(`Planning clip ${segment} from ${settings.memoryFilename}…`, 'info');
        const planResponse = await postSimulationJson('/playback/plan', {
          start_memory_filename: settings.memoryFilename,
          duration_seconds: settings.durationSeconds,
          armature_name: settings.armatureName,
          camera_preset: null,
        }, session, traceId);
        await readApiResponse(planResponse, 'Playback planning');
        if (!isCurrentSession(session)) return;

        setSimulationStatus(`Rendering and buffering clip ${segment}… This may take a while.`, 'info');
        const renderResponse = await postSimulationJson(`/api/blender/simulate/${encodeURIComponent(defaultSimulationBlendFilename)}`, {
          memory_filename: settings.memoryFilename,
          duration_seconds: settings.durationSeconds,
          armature_name: settings.armatureName,
          camera_preset: settings.cameraPreset,
          force_rerender: true,
          embodiment_mode: 'simulation',
          scene_objects: sceneState,
        }, session, traceId);
        const payload = await readApiResponse(renderResponse, 'Simulation');
        if (!isCurrentSession(session)) return;
        const videoUrl = payload.url || await resolveStoragePathUrl(payload.storage_path);
        if (!isCurrentSession(session)) return;
        simulationRunVideo.src = safeResultUrl(videoUrl);
        simulationRunVideo.style.display = 'block';
        setSimulationStatus(`Buffering clip ${segment} for playback…`, 'info');
        await playBufferedVideo(session, segment);
      }
    } catch (error) {
      if (!isCurrentSession(session)) return;
      console.error('[simulation] buffered playback failed', { traceId, error });
      setSimulationStatus(`Buffered playback stopped${traceId ? ` (${traceId})` : ''}: ${error?.message || error}`, 'error');
    } finally {
      finishSimulationSession(session);
    }
  }

  // Start Simulation
  document.getElementById("start").addEventListener("click", () => {
    openSimulationRunModal();
  });

  // An active server render can only be cancelled in this browser; a completed
  // video can be paused and resumed without losing its playback position.
  document.getElementById("stop").addEventListener("click", stopOrPauseSimulation);
  document.getElementById("pause")?.addEventListener("click", pauseLiveSimulation);

  simulationRunVideo.addEventListener('playing', startPlaybackClock);
  for (const event of ['waiting', 'stalled', 'pause', 'ended', 'emptied', 'error']) {
    simulationRunVideo.addEventListener(event, pausePlaybackClock);
  }


  // Add File
  async function uploadFile(user, file, { onProgress, onTask } = {}) {
    const filename = await getUniqueFilename(user);
    const text = await file.text();
    JSON.parse(text);
    const memoryRef = ref(storage, `users/${user}/memories/${filename}`);
    const uploadTask = uploadBytesResumable(
      memoryRef,
      new Blob([text], { type: 'application/json' }),
      { contentType: 'application/json' },
    );
    onTask?.(uploadTask);
    await new Promise((resolve, reject) => {
      uploadTask.on('state_changed',
        (taskSnapshot) => {
          const percent = taskSnapshot.totalBytes
            ? Math.round((taskSnapshot.bytesTransferred / taskSnapshot.totalBytes) * 100)
            : 0;
          onProgress?.(percent, taskSnapshot.bytesTransferred, taskSnapshot.totalBytes);
        },
        reject,
        resolve,
      );
    });
    return { filename };
  }

  const addMapButton = document.getElementById("add-map");
  const fileInput = document.getElementById("file-input");
  const uploadBlendButton = document.getElementById("upload-blend");
  const blendFileInput = document.getElementById("blend-file-input");

  simulationRunClose?.addEventListener('click', closeSimulationRunModal);
  simulationRunModal?.addEventListener('click', (event) => {
    if (event.target === simulationRunModal) closeSimulationRunModal();
  });
  simulationRunRefresh?.addEventListener('click', () => {
    const userEmail = auth.currentUser?.email;
    if (!userEmail) return;
    loadUserFiles(userEmail);
    loadObjectsList(normalizeUserKey(userEmail));
    loadCameraPresets();
    setSimulationStatus('Refreshing Maps and .blend files…', 'info');
  });
  simulationRunSubmit?.addEventListener('click', runLiveRigPreview);
  simulationRunStop?.addEventListener('click', stopOrPauseSimulation);


  async function getUniqueFilename(user) {
    const existing = await getExistingFilenames(user);
    let attempts = 0;

    while (attempts < 1000) {
      const candidate = generateRandomName();
      if (!existing.includes(candidate)) {
        return candidate;
      }
      attempts++;
    }

    throw new Error("Could not find a unique filename after many attempts");
  }


  function generateRandomName() {
    const letters = Array.from({ length: 5 }, () =>
      String.fromCharCode(97 + Math.floor(Math.random() * 26))
    ).join("");
    const digits = Array.from({ length: 5 }, () =>
      Math.floor(Math.random() * 10)
    ).join("");
    return letters + digits + ".json";
  }


  async function getExistingFilenames(user) {
    const result = await listAll(ref(storage, `users/${user}/memories`));
    return result.items.map(item => item.name);
  }

  addMapButton.addEventListener("click", () => {
    fileInput.click(); // Show file picker
  });

  function upsertListUploadStatus(listId, uploadId, filename, text, {
    color = '#fff',
    cancelable = false,
    onCancel = null,
  } = {}) {
    const list = document.getElementById(listId);
    const emptyMsg = list.querySelector('.empty-msg');
    if (emptyMsg) emptyMsg.remove();

    let li = [...list.querySelectorAll('li')]
      .find((item) => item.dataset.uploadStatusId === uploadId);

    if (!li) {
      li = document.createElement('li');
      li.classList.add('upload-status-item');
      li.dataset.uploadStatusId = uploadId;
      li.dataset.uploadStatusFilename = filename;
      list.appendChild(li);
    }

    li.style.color = color;
    li.textContent = `[upload] ${filename}: ${text}`;

    if (cancelable && typeof onCancel === 'function') {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'upload-status-cancel';
      cancelBtn.title = `Cancel upload of ${filename}`;
      cancelBtn.setAttribute?.('aria-label', `Cancel upload of ${filename}`);
      cancelBtn.textContent = '×';
      cancelBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      });
      li.appendChild(cancelBtn);
    }

    return li;
  }

  async function processMapUploadFile(file, user) {
    const uploadId = `map-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let cancelUpload = null;
    let canceledByUser = false;
    const fileMb = (file.size / 1024 / 1024).toFixed(1);

    const renderStatus = (text, color = '#fff', cancelable = false) => upsertListUploadStatus(
      'file-list',
      uploadId,
      file.name,
      text,
      {
        color,
        cancelable,
        onCancel: () => {
          canceledByUser = true;
          if (cancelUpload) {
            try {
              cancelUpload();
            } catch (cancelErr) {
              console.warn('[map-upload] cancel failed for', file.name, cancelErr);
            }
          }
          renderStatus('canceled by user', '#f2b74a', false);
        },
      },
    );

    const statusItem = renderStatus('queued', '#9ab4c4', false);

    if (file.type !== 'application/json') {
      renderStatus('failed (must be a JSON file)', '#ff6666', false);
      return;
    }

    try {
      renderStatus(`uploading… (0%, 0.0/${fileMb} MB)`, '#00d0ff', true);

      const result = await uploadFile(user, file, {
        onTask: (task) => {
          cancelUpload = () => task.cancel?.();
          renderStatus(`uploading… (0%, 0.0/${fileMb} MB)`, '#00d0ff', true);
        },
        onProgress: (percent, bytesTransferred, totalBytes) => {
          const uploadedMb = (bytesTransferred / 1024 / 1024).toFixed(1);
          const totalMb = ((totalBytes || file.size) / 1024 / 1024).toFixed(1);
          renderStatus(`uploading… (${percent}%, ${uploadedMb}/${totalMb} MB)`, '#00d0ff', true);
        },
      });

      if (canceledByUser) return;

      statusItem.remove();
      await loadUserFiles(user);
      const uploadedItem = [...fileList.querySelectorAll('li.file-item')]
        .find((li) => li.dataset.filename === result.filename);
      if (uploadedItem) {
        selectedFiles.delete(result.filename);
      }
    } catch (err) {
      if (canceledByUser || err?.code === 'storage/canceled') {
        renderStatus('canceled by user', '#f2b74a', false);
        return;
      }
      console.error('[map-upload] upload failed for', file.name, err);
      renderStatus(`failed (${displayMapTerminology(err?.message || err)})`, '#ff6666', false);
    }
  }

  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return;

    const user = auth.currentUser?.email;
    if (!user) {
      alert("User not authenticated");
      fileInput.value = "";
      return;
    }

    for (const file of files) {
      void processMapUploadFile(file, user);
    }

    fileInput.value = "";
  });

  const RENDERABLE_EXTS = new Set(['glb', 'gltf', 'obj']);
  const NEEDS_CONVERSION_EXTS = new Set(['blend', 'blend1']);

  function formatHeader(bytes) {
    const header = bytes.slice(0, 32);
    const hex = Array.from(header).map(byte => byte.toString(16).padStart(2, '0')).join(' ');
    const ascii = new TextDecoder('ascii', { fatal: false }).decode(header);
    const signature = ascii.startsWith('BLENDER')
      ? 'Blender .blend'
      : hex.startsWith('28 b5 2f fd')
        ? 'Zstandard-compressed data (not a directly readable .blend)'
        : 'unknown/non-Blender data';
    return { ascii, hex, signature };
  }

  async function readStoredObjectHeader(objectRef, filename) {
    const [metadata, downloadURL] = await Promise.all([
      getMetadata(objectRef),
      getDownloadURL(objectRef),
    ]);
    const response = await fetch(downloadURL, { headers: { Range: 'bytes=0-31' } });
    if (!response.ok) throw new Error(`Stored-header fetch failed (${response.status})`);

    const reader = response.body?.getReader();
    if (!reader) throw new Error('Stored-header response has no readable body');
    const { value } = await reader.read();
    await reader.cancel();

    const header = formatHeader(value || new Uint8Array());
    console.log('[upload] Firebase object verification:', {
      filename,
      path: objectRef.fullPath,
      requestedRange: 'bytes=0-31',
      responseStatus: response.status,
      contentRange: response.headers.get('content-range'),
      contentEncoding: response.headers.get('content-encoding'),
      storageContentType: metadata.contentType,
      storageContentEncoding: metadata.contentEncoding || null,
      storageSize: metadata.size,
      storageMd5: metadata.md5Hash || null,
      header,
    });
    return header;
  }

  async function uploadObjectFile(userEmail, file, { onProgress, onTask, needsDownloadUrl = true } = {}) {
    try {
      const localHeader = formatHeader(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
      console.log('[upload] local file verification:', {
        filename: file.name,
        size: file.size,
        type: file.type || 'application/octet-stream',
        lastModified: new Date(file.lastModified).toISOString(),
        header: localHeader,
      });

      const objectRef = ref(storage, `users/${userEmail}/objects/${file.name}`);
      const metadata = { contentType: file.type || 'application/octet-stream' };
      const uploadTask = uploadBytesResumable(objectRef, file, metadata);
      onTask?.(uploadTask);
      const snapshot = await new Promise((resolve, reject) => {
        uploadTask.on('state_changed',
          (taskSnapshot) => {
            const percent = taskSnapshot.totalBytes
              ? Math.round((taskSnapshot.bytesTransferred / taskSnapshot.totalBytes) * 100)
              : 0;
            console.info('[upload] progress:', file.name, `${percent}%`, taskSnapshot.bytesTransferred, '/', taskSnapshot.totalBytes);
            onProgress?.(percent, taskSnapshot.bytesTransferred, taskSnapshot.totalBytes);
          },
          reject,
          () => resolve(uploadTask.snapshot),
        );
      });

      // Header verification is diagnostic only. Do not block a completed upload on a large-file read.
      void readStoredObjectHeader(snapshot.ref, file.name)
        .then((storedHeader) => {
          if (storedHeader.hex !== localHeader.hex) {
            console.error('[upload] HEADER MISMATCH: local and stored bytes differ', {
              filename: file.name,
              localHeader,
              storedHeader,
            });
          }
        })
        .catch((verificationError) => {
          console.warn('[upload] stored-header verification failed after successful upload:', file.name, verificationError);
        });

      const downloadURL = needsDownloadUrl ? await getDownloadURL(snapshot.ref) : null;
      return { downloadURL, filename: file.name, storagePath: snapshot.ref.fullPath };
    } catch (err) {
      console.error('[upload] uploadObjectFile failed for', file.name, err);
      throw err;
    }
  }

  async function listBlendObjects(filename) {
    const token = await auth.currentUser.getIdToken();
    const res = await fetch(`${apiBase}/api/blender/list-objects/${encodeURIComponent(filename)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const raw = await res.text();
      console.error('[blend] list-objects response status:', res.status, 'url:', res.url);
      console.error('[blend] response headers:', Array.from(res.headers.entries()));
      console.error('[blend] raw response body:', raw);
      let detail = "";
      try {
        detail = JSON.parse(raw)?.detail || "";
      } catch (_) {
        detail = raw?.trim?.() || "";
      }
      // surfaced error includes backend detail when available
      const errMsg = detail || `Failed to list objects (${res.status})`;
      console.error('[blend] detail:', errMsg);
      throw new Error(errMsg);
    }
    const data = await res.json();
    return data.objects; // [{ name, type, visible }]
  }

  async function convertBlendOnBackend(filename, selectedObjects) {
    const traceId = `ui-${Date.now()}-${crypto.randomUUID()}`;
    const requestUrl = `${apiBase}/api/blender/convert/${encodeURIComponent(filename)}`;
    const requestBody = selectedObjects && selectedObjects.length ? selectedObjects : null;
    const startedAt = performance.now();
    console.groupCollapsed(`[blend:${traceId}] conversion request`);
    console.log('filename:', filename);
    console.log('url:', requestUrl);
    console.log('selected object count:', selectedObjects?.length || 0);
    console.log('selected objects:', selectedObjects || []);
    console.log('online:', navigator.onLine);
    console.groupEnd();

    let res;
    try {
      const token = await auth.currentUser.getIdToken();
      res = await fetch(requestUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-REMAS-Trace-ID': traceId,
        },
        body: JSON.stringify(requestBody),
      });
    } catch (err) {
      console.error(`[blend:${traceId}] network failure after ${Math.round(performance.now() - startedAt)}ms`, {
        name: err?.name,
        message: err?.message,
        url: requestUrl,
        online: navigator.onLine,
      });
      throw new Error(`Conversion request could not reach the API (trace ${traceId}): ${err?.message || err}`);
    }

    console.info(`[blend:${traceId}] response received after ${Math.round(performance.now() - startedAt)}ms`, {
      status: res.status,
      statusText: res.statusText,
      headers: Array.from(res.headers.entries()),
    });
    if (!res.ok) {
      const raw = await res.text();
      console.error(`[blend:${traceId}] convert response status:`, res.status, 'url:', res.url);
      console.error(`[blend:${traceId}] raw response body:`, raw);
      let detail = "";
      try {
        detail = JSON.parse(raw)?.detail || "";
      } catch (_) {
        detail = raw?.trim?.() || "";
      }
      const errMsg = detail || `Conversion failed (${res.status})`;
      console.error(`[blend:${traceId}] detail:`, errMsg);
      throw new Error(`${errMsg} (trace ${traceId})`);
    }
    const data = await res.json();
    console.info(`[blend:${traceId}] conversion succeeded after ${Math.round(performance.now() - startedAt)}ms`, data);
    return data; // { url, filename, cached, trace_id }
  }

  async function resolveConvertedModelUrl(convertResponse) {
    if (convertResponse?.url) return safeResultUrl(convertResponse.url);

    const userEmail = auth.currentUser?.email;
    const storagePath = convertResponse?.storage_path
      || (userEmail && convertResponse?.filename ? `users/${userEmail}/objects/${convertResponse.filename}` : null);

    if (!storagePath) {
      throw new Error(`Conversion response missing both signed URL and storage path for ${convertResponse?.filename || 'model'}`);
    }

    const objectRef = ref(storage, storagePath);
    const fallbackUrl = await getDownloadURL(objectRef);
    console.info('[blend] resolved fallback Firebase download URL via storage path:', storagePath);
    return fallbackUrl;
  }

  // Modal logic
  async function isBlendHeaderValid(filename) {
    const userEmail = auth.currentUser?.email;
    if (!userEmail) return false;
    const objectRef = ref(storage, `users/${userEmail}/objects/${filename}`);
    const bytes = await getBytes(objectRef);
    const hdr = new TextDecoder('ascii', { fatal: false }).decode(bytes.slice(0, 16));
    return hdr.includes('BLENDER');
  }

  async function downloadStoredFile(filename) {
    const userEmail = auth.currentUser?.email;
    if (!userEmail) throw new Error('Not authenticated');
    const objectRef = ref(storage, `users/${userEmail}/objects/${filename}`);
    const bytes = await getBytes(objectRef);
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function openBlendModal(filename, onLoad) {
    // quick client-side validation: check header bytes before asking backend
    try {
      const valid = await isBlendHeaderValid(filename);
      if (!valid) {
        const proceed = confirm(`${filename} in storage does not look like a valid .blend. Download stored blob for inspection?`);
        if (proceed) {
          try { await downloadStoredFile(filename); } catch (err) { alert('Download failed: ' + (err?.message || err)); }
        }
        return;
      }
    } catch (err) {
      console.warn('[blend] header validation error (network/storage issue, skipping check)', err);
      alert(`Could not verify ${filename} due to a network/storage error (${err?.code || err?.message || err}). Proceeding without validation — check your connection if loading fails.`);
    }
    const modal = document.getElementById('blend-modal');
    const title = document.getElementById('blend-modal-title');
    const loadingEl = document.getElementById('blend-modal-loading');
    const listEl = document.getElementById('blend-object-list');
    const loadBtn = document.getElementById('blend-load-btn');
    const closeBtn = document.getElementById('blend-modal-close');
    const selectAllBtn = document.getElementById('blend-select-all');
    const deselectAllBtn = document.getElementById('blend-deselect-all');

    title.textContent = filename;
    loadingEl.style.display = 'block';
    listEl.innerHTML = '';
    modal.style.display = 'flex';

    listBlendObjects(filename).then(objects => {
      loadingEl.style.display = 'none';

      if (!objects.length) {
        listEl.innerHTML = '<li style="color:#888;padding:8px;">No objects found.</li>';
        return;
      }

      objects.forEach(obj => {
        const li = document.createElement('li');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.value = obj.name;

        const label = document.createElement('span');
        label.textContent = obj.name;

        const typeTag = document.createElement('span');
        typeTag.className = 'obj-type';
        typeTag.textContent = obj.type;

        li.appendChild(cb);
        li.appendChild(label);
        li.appendChild(typeTag);
        li.addEventListener('click', (e) => {
          if (e.target !== cb) cb.checked = !cb.checked;
        });
        listEl.appendChild(li);
      });
    }).catch(err => {
      loadingEl.style.display = 'none';
      listEl.innerHTML = '<li style="color:#888;padding:8px;">Could not read object list. You can still load the full file.</li>';
      loadBtn.textContent = 'Load Full File';
      loadBtn.onclick = () => {
        close();
        onLoad(null);
      };
      console.error('[blend] list objects failed:', err);
    });

    const close = () => { modal.style.display = 'none'; };
    closeBtn.onclick = close;
    modal.onclick = (e) => { if (e.target === modal) close(); };

    selectAllBtn.onclick = () => {
      listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = true);
    };
    deselectAllBtn.onclick = () => {
      listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = false);
    };

    loadBtn.onclick = () => {
      const selected = [...listEl.querySelectorAll('input[type="checkbox"]:checked')]
        .map(cb => cb.value);
      close();
      onLoad(selected);
    };
  }

  // Queue for models waiting until sigma iframe is ready
  const pendingSigmaModels = [];
  let sigmaReady = false;
  let lastSigmaRequestId = 0;

  function markSigmaReady() {
    sigmaReady = true;
    while (pendingSigmaModels.length) {
      const { url, filename, requestId, options } = pendingSigmaModels.shift();
      _sendToSigma(url, filename, requestId, options);
    }
  }

  function pingSigma() {
    document.getElementById('sigma-iframe')?.contentWindow?.postMessage({ type: 'get-scene-state' }, window.location.origin);
  }

  // currently selected object list item (for deletion)
  let selectedObjectLi = null;

  function setSelectedObject(li) {
    // toggle if clicking the currently selected item
    if (selectedObjectLi === li) {
      selectedObjectLi.classList.remove('selected');
      selectedObjectLi = null;
      return;
    }

    if (selectedObjectLi) selectedObjectLi.classList.remove('selected');
    selectedObjectLi = li;
    if (selectedObjectLi) selectedObjectLi.classList.add('selected');
  }

  window.addEventListener('message', (event) => {
    if (isLocal && event.source === document.getElementById('psi-iframe')?.contentWindow &&
        event.origin === window.location.origin && event.data?.type === 'local-memories-changed') {
      loadUserFiles(auth.currentUser.email);
      return;
    }
    if (event.source !== document.getElementById('sigma-iframe')?.contentWindow || event.origin !== window.location.origin) return;
    // Any message proves Sigma is listening. Its one-time ready message may
    // have been sent before this script finished loading the Firebase SDK.
    markSigmaReady();
    if (event.data?.type === 'sigma-map-events') {
      const session = simulationSession;
      if (session?.live && event.data.requestId === session.liveId && Array.isArray(event.data.events)) {
        psiFrame.contentWindow?.postMessage({ type: 'psi-map-events', events: event.data.events,
          restart: event.data.restart === true }, window.location.origin);
      }
      return;
    }
    if (event.data?.type === 'sigma-live-paused') {
      const resolve = pendingLivePauses.get(event.data.requestId);
      pendingLivePauses.delete(event.data.requestId);
      resolve?.({ pause: event.data.pause || null, error: event.data.error || null });
      return;
    }
    if (event.data?.type === 'sigma-live-status') {
      const session = simulationSession;
      if (!session?.live || !isCurrentSession(session) || event.data.requestId !== session.liveId) return;
      clearTimeout(session.ackTimeout);
      if (event.data.level === 'error') {
        const message = String(event.data.message || 'Sigma live preview failed.');
        stopSimulation();
        setSimulationStatus(message, 'error');
      } else {
        stopSimulationProgress(session);
        setSimulationStatus(String(event.data.message || 'Live preview running.'), 'info');
        if (event.data.playing === true) startPlaybackClock();
        else if (event.data.playing === false) pausePlaybackClock();
      }
      return;
    }
    if (event.data?.type === 'sigma-ready') return;

    if (event.data?.type === 'sigma-load-ack') {
      console.info('[sigma] load request acknowledged:', event.data);
      return;
    }

    if (event.data?.type === 'sigma-model-progress') {
      pendingSigmaLoadResolvers.get(event.data.requestId)?.keepAlive?.();
      // A load may outlive the simulation that asked for it; it must not cover up
      // that simulation's result or error message.
      const load = pendingSigmaLoadResolvers.get(event.data.requestId);
      if (load && load.session === simulationSession && (!simulationSession || simulationSession.live)) {
        setSimulationStatus(String(event.data.message || 'Loading model into Sigma…'), 'info');
      }
      return;
    }

    if (event.data?.type === 'sigma-status') {
      if (event.data.level === 'error') {
        console.error('[sigma]', event.data.message, event.data.detail || '');
      } else {
        console.info('[sigma]', event.data.message, event.data.detail || '');
      }
      return;
    }

    if (event.data?.type === 'sigma-model-loaded') {
      const resolver = pendingSigmaLoadResolvers.get(event.data.requestId);
      if (resolver) {
        pendingSigmaLoadResolvers.delete(event.data.requestId);
        resolver.resolve();
      }
      return;
    }

    if (event.data?.type === 'sigma-model-error') {
      const resolver = pendingSigmaLoadResolvers.get(event.data.requestId);
      if (resolver) {
        pendingSigmaLoadResolvers.delete(event.data.requestId);
        resolver.reject(new Error(`Failed to load ${event.data.filename || 'Sigma model'}: ${event.data.detail || 'unknown error'}`));
      }
      return;
    }

    if (event.data?.type === 'sigma-scene-state') {
      const requestId = event.data.requestId;
      const sceneObjects = Array.isArray(event.data.sceneObjects) ? event.data.sceneObjects : [];
      latestSigmaSceneState = sceneObjects;
      updateSimulationSceneSummary(sceneObjects);

      const resolver = pendingSigmaSceneResolvers.get(requestId);
      if (resolver) {
        pendingSigmaSceneResolvers.delete(requestId);
        resolver(sceneObjects);
      }
    }
  });

  const sigmaIframe = document.getElementById('sigma-iframe');
  sigmaIframe?.addEventListener('load', markSigmaReady);
  // Sigma may already be running; its reply marks it ready.
  pingSigma();

  function _sendToSigma(url, filename, requestId = 0, options = null) {
    const sigmaIframe = document.getElementById('sigma-iframe');
    if (sigmaReady && sigmaIframe?.contentWindow) {
      sigmaIframe.contentWindow.postMessage({ type: 'load-model', url, filename, requestId, options }, window.location.origin);
      return true;
    }
    return false;
  }

  function loadObjectInSigma(downloadURL, filename, options = null) {
    downloadURL = safeResultUrl(downloadURL);
    const requestId = ++lastSigmaRequestId;
    return new Promise((resolve, reject) => {
      const lower = String(filename || '').toLowerCase();
      let timeoutMs = 90000;
      if (filename === referencePreviewFilename) timeoutMs = 300000;
      else if (lower.includes('ava') || lower.includes('avatar')) timeoutMs = 240000;
      else if (lower.includes('piano') || lower.includes('grand_piano')) timeoutMs = 150000;
      let timeoutId;
      // Limit silence, not total time: a slow download that is still
      // progressing must not be cancelled.
      const keepAlive = () => {
        window.clearTimeout(timeoutId);
        timeoutId = window.setTimeout(() => {
          pendingSigmaLoadResolvers.delete(requestId);
          const queuedIndex = pendingSigmaModels.findIndex((entry) => entry.requestId === requestId);
          if (queuedIndex !== -1) pendingSigmaModels.splice(queuedIndex, 1);
          document.getElementById('sigma-iframe')?.contentWindow?.postMessage({ type: 'cancel-model-load', requestId }, window.location.origin);
          reject(new Error(queuedIndex !== -1
            ? `Sigma never became ready to load ${filename}. Reload the page and try again.`
            : `Timed out loading ${filename} in Sigma: no progress for ${Math.round(timeoutMs / 1000)} seconds`));
        }, timeoutMs);
      };
      keepAlive();
      pendingSigmaLoadResolvers.set(requestId, {
        session: simulationSession,
        resolve: () => { window.clearTimeout(timeoutId); resolve(); },
        reject: (error) => { window.clearTimeout(timeoutId); reject(error); },
        keepAlive,
      });

      const sent = _sendToSigma(downloadURL, filename, requestId, options);
      if (!sent) {
        pendingSigmaModels.push({ url: downloadURL, filename, requestId, options });
        pingSigma();
      }
    });
  }

  function findConvertedOutput(blendFilename, objectNames) {
    const stem = blendFilename.replace(/\.(blend|blend1)$/i, '').toLowerCase();
    const renderable = objectNames.filter((name) => {
      const ext = (name.split('.').pop() || '').toLowerCase();
      return RENDERABLE_EXTS.has(ext);
    });
    const matches = renderable.filter((name) => {
      const lower = name.toLowerCase();
      return lower === `${stem}.glb` || (lower.startsWith(`${stem}_`) && lower.endsWith('.glb'));
    });
    if (matches.length) {
      return matches.find(name => name.toLowerCase() === `${stem}.glb`) || matches.sort()[0] || null;
    }

    // Fuzzy fallback for renamed conversions like "... (1)_hash.glb".
    const norm = (value) => String(value || '').toLowerCase().replace(/\.(blend1?|glb|gltf|obj)$/i, '').replace(/[^a-z0-9]+/g, '');
    const stemNorm = norm(stem);
    const fuzzy = renderable.filter((name) => {
      const n = norm(name);
      return n.includes(stemNorm) || stemNorm.includes(n);
    });
    return fuzzy.sort()[0] || null;
  }

  async function loadCachedBlendOutput(li) {
    const blendFilename = li.dataset.filename;
    const glbFilename = li.dataset.convertedFilename;
    const userEmail = auth.currentUser?.email;
    if (!glbFilename || !userEmail) {
      throw new Error(`No cached GLB is available for ${blendFilename}`);
    }

    li.dataset.loading = '1';
    li.style.color = '#00d0ff';
    li.title = `Loading ${glbFilename}…`;
    try {
      const glbRef = ref(storage, `users/${userEmail}/objects/${glbFilename}`);
      const url = await getDownloadURL(glbRef);
      console.info('[objects] loading cached conversion:', { blendFilename, glbFilename });
      sigmaBtn.click();
      await loadObjectInSigma(url, glbFilename);
      li.title = `Loaded conversion: ${glbFilename}`;
    } finally {
      li.dataset.loading = '0';
      li.style.color = '';
    }
  }

  function addObjectToList(filename, downloadURL) {
    const objectsList = document.getElementById('objects-list');
    const emptyMsg = objectsList.querySelector('.empty-msg');
    if (emptyMsg) emptyMsg.remove();

    const existing = [...objectsList.querySelectorAll('li')].find(li => li.dataset.filename === filename);
    if (existing) return;

    const li = document.createElement('li');
    li.textContent = filename;
    li.dataset.filename = filename;
    li.dataset.url = downloadURL || '';
    li.classList.add('file-item');
    li.classList.add('renderable-item');
    li.title = 'Click to select or deselect';
    li.addEventListener('click', () => {
      setSelectedObject(li);
    });
    objectsList.appendChild(li);
    return li;
  }

  function addObjectsListSection(title) {
    const objectsList = document.getElementById('objects-list');
    const section = document.createElement('li');
    section.className = 'objects-list-section';
    section.textContent = title;
    objectsList.appendChild(section);
  }

  function renderObjectsSidebarList(objectNames) {
    const objectsList = document.getElementById('objects-list');
    objectsList.innerHTML = '';

    const sorted = [...objectNames].sort((left, right) => left.localeCompare(right));
    const blendNames = sorted.filter((name) => {
      const ext = getFilenameExtension(name);
      return ext === 'blend' || ext === 'blend1';
    });
    const glbNames = sorted.filter((name) => getFilenameExtension(name) === 'glb');
    const otherRenderableNames = sorted.filter((name) => {
      const ext = getFilenameExtension(name);
      return ext === 'gltf' || ext === 'obj' || ext === 'fbx';
    });

    if (!blendNames.length && !glbNames.length && !otherRenderableNames.length) {
      objectsList.innerHTML = '<li class="empty-msg">No objects uploaded.</li>';
      return;
    }

    if (blendNames.length) {
      addObjectsListSection('Blend source files');
      for (const blendName of blendNames) {
        const convertedFilename = findConvertedOutput(blendName, sorted);
        addBlendToList(blendName, { convertedFilename });
      }
    }

    if (glbNames.length) {
      addObjectsListSection('GLB render files');
      for (const glbName of glbNames) {
        addObjectToList(glbName);
      }
    }

    if (otherRenderableNames.length) {
      addObjectsListSection('Other render files');
      for (const filename of otherRenderableNames) {
        addObjectToList(filename);
      }
    }
  }

  // concurrency helper: map inputs to async mapper with limited concurrency
  async function pMap(inputs, mapper, concurrency = 8) {
    const results = [];
    const executing = new Set();

    for (const input of inputs) {
      const p = (async () => mapper(input))();
      results.push(p);
      executing.add(p);
      p.finally(() => executing.delete(p));

      if (executing.size >= concurrency) {
        // wait for any to finish before launching more
        await Promise.race(executing);
      }
    }

    return Promise.all(results);
  }

  // Debug helper: fetch first bytes of a stored object and display header hex
  async function debugGetBlendHeader(filename) {
    const userEmail = auth.currentUser?.email;
    if (!userEmail) {
      console.warn('[debug] no authenticated user');
      alert('Not authenticated');
      return;
    }

    try {
      const objectRef = ref(storage, `users/${userEmail}/objects/${filename}`);
      const bytes = await getBytes(objectRef);
      const header = Array.from(bytes.slice(0, 32)).map(b => b.toString(16).padStart(2, '0')).join(' ');
      console.log(`[debug] header bytes for ${filename}:`, header);
      alert(`Header bytes for ${filename}:\n${header}`);
    } catch (err) {
      console.error('[debug] failed to fetch blend header:', err);
      alert('Error fetching file header: ' + (err?.message || err));
    }
  }

  async function loadObjectsList(userEmail) {
    userEmail = normalizeUserKey(userEmail);
    const objectsList = document.getElementById('objects-list');
    selectedObjectLi = null;
    objectsList.innerHTML = '<li class="empty-msg">Loading objects…</li>';
    availableBlendFiles.length = 0;
    availableObjectFilenames.length = 0;

    try {
      const objectsRef = ref(storage, `users/${userEmail}/objects`);
      console.log(`[objects] querying path: users/${userEmail}/objects`);
      const result = await listAll(objectsRef);

      console.log(`[objects] found ${result.items.length} items, prefixes: ${result.prefixes.length}`);
      result.items.forEach(i => console.log('[objects] item:', i.fullPath));

      const ALL_OBJECT_EXTS = new Set(['glb', 'gltf', 'obj', 'blend', 'blend1', 'fbx']);
      const items = result.items.filter(item => {
        const ext = item.name.split('.').pop().toLowerCase();
        return ALL_OBJECT_EXTS.has(ext);
      });

      if (items.length === 0) {
        refreshSimulationRunOptions();
        objectsList.innerHTML = '<li class="empty-msg">No objects uploaded.</li>';
        return;
      }

      const objectNames = items.map(item => item.name).sort((left, right) => left.localeCompare(right));
      availableObjectFilenames.push(...objectNames);
      const blendItems = items.filter(item => {
        const ext = item.name.split('.').pop().toLowerCase();
        return ext === 'blend' || ext === 'blend1';
      });
      availableBlendFiles.push(...blendItems.map((item) => item.name).sort((left, right) => left.localeCompare(right)));
      refreshSimulationRunOptions();
      renderObjectsSidebarList(objectNames);
    } catch (err) {
      console.error('[objects] Error loading objects:', err);
      refreshSimulationRunOptions();
      objectsList.innerHTML = `<li class="empty-msg">Error: ${err.code || err.message}</li>`;
    }
  }

  function addBlendToList(filename, { convertedFilename = null } = {}) {
    const hasConverted = Boolean(convertedFilename);
    const objectsList = document.getElementById('objects-list');
    const emptyMsg = objectsList.querySelector('.empty-msg');
    if (emptyMsg) emptyMsg.remove();

    const existing = [...objectsList.querySelectorAll('li')].find(li => li.dataset.filename === filename);
    if (existing) {
      existing.dataset.converted = hasConverted ? '1' : existing.dataset.converted || '0';
      if (convertedFilename) existing.dataset.convertedFilename = convertedFilename;
      existing.title = 'Click to select or deselect (Ctrl/Cmd/Alt+click to inspect)';
      return existing;
    }

    const li = document.createElement('li');
    li.textContent = filename;
    li.dataset.filename = filename;
    li.dataset.converted = hasConverted ? '1' : '0';
    li.dataset.convertedFilename = convertedFilename || '';
    li.dataset.loading = '0';
    li.classList.add('file-item');
    li.classList.add('blend-item');
    li.title = 'Click to select or deselect (Ctrl/Cmd/Alt+click to inspect)';
    const handleBlendSelect = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        debugGetBlendHeader(filename);
        return;
      }
      setSelectedObject(li);
    };
    li.addEventListener('click', handleBlendSelect);
    li.addEventListener('dblclick', handleBlendSelect);
    objectsList.appendChild(li);
  }

  function upsertUploadStatus(uploadId, filename, text, {
    color = '#fff',
    cancelable = false,
    onCancel = null,
  } = {}) {
    const objectsList = document.getElementById('objects-list');
    const emptyMsg = objectsList.querySelector('.empty-msg');
    if (emptyMsg) emptyMsg.remove();

    let li = [...objectsList.querySelectorAll('li')]
      .find((item) => item.dataset.uploadStatusId === uploadId);

    if (!li) {
      li = document.createElement('li');
      li.classList.add('upload-status-item');
      li.dataset.uploadStatusId = uploadId;
      li.dataset.uploadStatusFilename = filename;
      objectsList.appendChild(li);
    }

    li.style.color = color;
    li.textContent = `[upload] ${filename}: ${text}`;

    if (cancelable && typeof onCancel === 'function') {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'upload-status-cancel';
      cancelBtn.title = `Cancel upload of ${filename}`;
      cancelBtn.setAttribute?.('aria-label', `Cancel upload of ${filename}`);
      cancelBtn.textContent = '×';
      cancelBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      });
      li.appendChild(cancelBtn);
    }

    return li;
  }

  async function processObjectUploadFile(file, userEmail) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const uploadId = `object-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let cancelUpload = null;
    let canceledByUser = false;
    const statusItem = upsertUploadStatus(uploadId, file.name, 'queued', { color: '#9ab4c4' });
    const renderStatus = (text, color = '#fff', cancelable = false) => upsertUploadStatus(uploadId, file.name, text, {
      color,
      cancelable,
      onCancel: () => {
        canceledByUser = true;
        if (cancelUpload) {
          try {
            cancelUpload();
          } catch (cancelErr) {
            console.warn('[object-upload] cancel failed for', file.name, cancelErr);
          }
        }
        renderStatus('canceled by user', '#f2b74a', false);
      },
    });

    if (!ext) {
      renderStatus('failed (missing extension)', '#ff6666');
      return { filename: file.name, result: 'failed' };
    }

    if (!NEEDS_CONVERSION_EXTS.has(ext) && !RENDERABLE_EXTS.has(ext)) {
      renderStatus(`skipped (unsupported .${ext})`, '#f2b74a');
      return { filename: file.name, result: 'skipped' };
    }

    try {
      const totalMb = (Math.round(file.size / 1024 / 1024 * 10) / 10).toFixed(1);
      renderStatus(`uploading… (0%, 0.0/${totalMb} MB)`, '#00d0ff', true);

      if (NEEDS_CONVERSION_EXTS.has(ext)) {
        try {
          const header = formatHeader(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
          console.log('[blend-upload] selected file signature:', { filename: file.name, header });
          if (!header.ascii.startsWith('BLENDER')) {
            const proceed = confirm(`${file.name} is ${header.signature}.\nHeader: ${header.hex}\n\nA valid .blend begins with BLENDER. Upload anyway?`);
            if (!proceed) {
              renderStatus('skipped by user (header check)', '#f2b74a');
              return { filename: file.name, result: 'skipped' };
            }
          }
        } catch (hdrErr) {
          console.warn('[blend-upload] could not inspect file header', hdrErr);
        }
      }

      const { downloadURL, filename } = await uploadObjectFile(userEmail, file, {
        needsDownloadUrl: !NEEDS_CONVERSION_EXTS.has(ext),
        onTask: (task) => {
          cancelUpload = () => task.cancel?.();
          renderStatus(`uploading… (0%, 0.0/${totalMb} MB)`, '#00d0ff', true);
        },
        onProgress: (percent, bytesTransferred, totalBytes) => {
          const uploadedMb = (bytesTransferred / 1024 / 1024).toFixed(1);
          const totalMb = (totalBytes / 1024 / 1024).toFixed(1);
          renderStatus(`uploading… (${percent}%, ${uploadedMb}/${totalMb} MB)`, '#00d0ff', true);
        },
      });

      if (canceledByUser) {
        return { filename: file.name, result: 'canceled' };
      }

      if (!availableObjectFilenames.includes(filename)) {
        availableObjectFilenames.push(filename);
      }

      if (NEEDS_CONVERSION_EXTS.has(ext)) {
        addBlendToList(filename);
      } else {
        addObjectToList(filename, downloadURL);
        sigmaBtn.click();
        const placement = await scenePlacementFor(filename);
        if (placement) await loadObjectInSigma(downloadURL, filename, { ...placement, fitView: false });
        else await loadObjectInSigma(downloadURL, filename);
      }
      statusItem.remove();
      const objectsList = document.getElementById('objects-list');
      [...objectsList.querySelectorAll('li')]
        .filter((li) => li.dataset.uploadStatusFilename === filename)
        .forEach((li) => li.remove());
      if (!objectsList.querySelector('li')) {
        objectsList.innerHTML = '<li class="empty-msg">No objects uploaded.</li>';
      }

      return { filename, result: 'uploaded' };
    } catch (err) {
      if (canceledByUser || err?.code === 'storage/canceled') {
        renderStatus('canceled by user', '#f2b74a');
        return { filename: file.name, result: 'canceled' };
      }
      console.error('[object-upload] upload failed for', file.name, err);
      renderStatus(`failed (${err?.message || err})`, '#ff6666');
      return { filename: file.name, result: 'failed', error: err };
    }
  }

  if (uploadBlendButton && blendFileInput) {
    uploadBlendButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      blendFileInput.value = "";
      console.info('[object-upload] opening native file picker', {
        showPickerSupported: typeof blendFileInput.showPicker === 'function',
        accept: blendFileInput.accept,
      });
      try {
        if (typeof blendFileInput.showPicker === 'function') {
          blendFileInput.showPicker();
        } else {
          blendFileInput.click();
        }
      } catch (err) {
        console.warn('[object-upload] showPicker failed; falling back to input.click()', err);
        blendFileInput.click();
      }
    });

    blendFileInput.addEventListener("change", async () => {
      const files = Array.from(blendFileInput.files || []);
      if (!files.length) return;

      const userEmail = auth.currentUser?.email;
      if (!userEmail) {
        alert("User not authenticated");
        blendFileInput.value = "";
        return;
      }

      for (const file of files) {
        void processObjectUploadFile(file, userEmail);
      }

      blendFileInput.value = "";
    });
  }

  // Remove object button handler
  const removeObjectButton = document.getElementById('remove-object');
  if (removeObjectButton) {
    removeObjectButton.addEventListener('click', async () => {
      if (!selectedObjectLi) {
        alert('No object selected. Click an object to select it first.');
        return;
      }

      const filename = selectedObjectLi.dataset.filename;
      if (!filename) {
        alert('Selected item has no filename');
        return;
      }

      const confirmDelete = confirm(`Delete object ${filename}? This cannot be undone.`);
      if (!confirmDelete) return;

      try {
        const userEmail = auth.currentUser?.email;
        if (!userEmail) throw new Error('User not authenticated');
        const objectRef = ref(storage, `users/${userEmail}/objects/${filename}`);
        await deleteObject(objectRef);
        availableObjectFilenames.splice(0, availableObjectFilenames.length, ...availableObjectFilenames.filter(name => name !== filename));
        selectedObjectLi.remove();
        selectedObjectLi = null;
        await loadObjectsList(normalizeUserKey(userEmail));
        alert('Deleted ' + filename);
      } catch (err) {
        console.error('[objects] failed to delete object:', err);
        alert('Delete failed: ' + (err?.message || err));
      }
    });
  }

  // Delete
  const removeMapButton = document.getElementById("remove-map");

  removeMapButton.addEventListener("click", async () => {
    if (selectedFiles.size === 0) {
      alert("Please select one or more Map files to delete.");
      return;
    }

    const confirmDelete = confirm(`Are you sure you want to delete ${selectedFiles.size} file(s)?`);
    if (!confirmDelete) return;

    const user = auth.currentUser?.email;
    if (!user) {
      alert("User not authenticated");
      return;
    }

    const filesToDelete = [...selectedFiles];

    for (const fileName of filesToDelete) {
      try {
        await deleteObject(ref(storage, `users/${user}/memories/${fileName}`));
        const li = [...fileList.children].find(li => li.textContent === fileName);
        if (li) li.remove();
        selectedFiles.delete(fileName);
      } catch (err) {
        console.error(`Error deleting ${fileName}:`, err);
        alert(`Error deleting ${fileName}`);
      }
    }
  });



  window.addEventListener('delete-file', e => {
    const filename = e.detail.filename;

    const fileItems = document.querySelectorAll('#file-list .file-item');
    fileItems.forEach(item => {
      if (item.textContent.trim() === filename) {
        item.classList.add('selected');
        selectedFiles.add(filename);
        document.getElementById('remove-map').click(); // Simulate the delete click
      }
    });
  });



  // Search
  const findButton = document.getElementById("find");
  const searchContainer = document.getElementById("searchContainer");
  const searchInput = document.getElementById("searchInput");
  const findObjectsButton = document.getElementById("find-objects");
  const objectSearchContainer = document.getElementById("object-search-container");
  const objectSearchInput = document.getElementById("object-search-input");


  findButton.addEventListener("click", () => {
    const isVisible = searchContainer.style.display === "block";
    searchContainer.style.display = isVisible ? "none" : "block";
    if (!isVisible) {
      searchInput.focus();
    } else {
      clearSearch();
    }
  });

  findObjectsButton.addEventListener("click", () => {
    const isVisible = objectSearchContainer.style.display === "block";
    objectSearchContainer.style.display = isVisible ? "none" : "block";
    if (!isVisible) {
      objectSearchInput.focus();
    } else {
      clearObjectSearch();
    }
  });

  searchInput.addEventListener("input", () => {
    const query = searchInput.value.trim().toLowerCase();
    const items = fileList.querySelectorAll("li");

    let firstMatch = null;

    items.forEach(item => {
      const name = item.textContent.trim().toLowerCase();

      if (query === "" || name.startsWith(query)) {
        item.style.display = "list-item";

        if (!firstMatch) {
          firstMatch = item;
        }
      } else {
        item.style.display = "none";
      }

      // clear all highlights
      item.style.backgroundColor = "";
    });

    // highlight and scroll to first match
    if (firstMatch) {
      firstMatch.style.backgroundColor = "#e0e0e0";
      firstMatch.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  });

  function clearSearch() {
    searchInput.value = "";
    const items = fileList.querySelectorAll("li");
    items.forEach(item => {
      item.style.display = "list-item";
      item.style.backgroundColor = "";
    });
  }

  objectSearchInput.addEventListener("input", () => {
    const query = objectSearchInput.value.trim().toLowerCase();
    document.querySelectorAll('#objects-list li').forEach(item => {
      const name = item.dataset.filename || item.textContent;
      item.style.display = query === "" || name.toLowerCase().includes(query)
        ? "list-item"
        : "none";
    });
  });

  function clearObjectSearch() {
    objectSearchInput.value = "";
    document.querySelectorAll('#objects-list li').forEach(item => {
      item.style.display = "list-item";
    });
  }

  const psiIframe = document.getElementById("psi-iframe");

  if (psiIframe && psiIframe.contentWindow) {
    psiIframe.contentWindow.postMessage({
      type: "open-json-file",
      filename: "example.json",
      content: '{ "foo": "bar" }'
    }, "*");
  } else {
    console.warn("psi-iframe not found or not loaded yet.");
  }

  window.addEventListener("DOMContentLoaded", () => {
    const iframe = document.getElementById("psi-iframe");

    document.querySelectorAll(".file-link").forEach(link => {
      link.addEventListener("click", (event) => {
        if (!event.shiftKey) return; // ⬅️ only proceed if Shift key is held

        event.preventDefault(); // ⬅️ just in case it's a link
        const filename = link.dataset.filename;

        if (iframe?.contentWindow) {
          iframe.contentWindow.postMessage({
            type: "open-json-file",
            filename
          }, "*");
          console.log("Shift+clicked file:", filename);
        }
      });
    });
  });


  // Json editor
  document.getElementById('close-json-editor').onclick = () => {
    document.getElementById('json-editor').style.display = 'none';
  };

  document.getElementById('save-json-btn').onclick = async () => {
    const filename = document.getElementById('json-editor').dataset.filename;
    try {
      const data = JSON.parse(document.getElementById('json-textarea').value);
      if (!filename) throw new Error('Missing Map filename');
      const user = auth.currentUser?.email;
      if (!user) throw new Error('User not authenticated');
      await uploadString(ref(storage, `users/${user}/memories/${filename}`), JSON.stringify(data), 'raw', { contentType: 'application/json' });
      await loadUserFiles(user);
      document.getElementById('json-editor').style.display = 'none';
    } catch(e) { alert('Save error'); console.error(e); }
  };

  document.getElementById('download-json-btn').onclick = () => {
    const filename = document.getElementById('json-editor').dataset.filename || 'memory.json';
    const json = document.getElementById('json-textarea').value;

    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();

    URL.revokeObjectURL(url); // clean up
  };

  document.getElementById('delete-json-btn').onclick = () => {
    const filename = document.getElementById('json-editor').dataset.filename;

    // Dispatch a custom event or simulate click if integrated in same DOM
    const event = new CustomEvent('delete-file', { detail: { filename } });
    window.dispatchEvent(event); // or window.parent if this page is inside an iframe

    document.getElementById('json-editor').style.display = 'none';
  };




}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initializeSimulation, { once: true });
else initializeSimulation();
