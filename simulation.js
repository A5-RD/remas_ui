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
  let availableObjectFilenames = [];
  let savedMemorySnapshot = null;
  const INTERACTIVE_PREVIEW_ONLY = false;
  const pendingSigmaLoadResolvers = new Map();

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
    window.dispatchEvent(new Event('remas-simulation-auth-resolved'));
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
      const userKey = normalizeUserKey(user.email);
      simContainer.style.display = "flex";
      loadUserFiles(userKey);
      void loadObjectsList(userKey).then(() => applySelectedPresetToSigma());
    }
  });
  async function loadUserFiles(email) {
    const fileList = document.getElementById("file-list");
    fileList.innerHTML = "<li>Loading files...</li>";
    availableMemoryFiles.length = 0;

    try {
      const sortedFilenames = (await getExistingFilenames(email)).sort((left, right) => left.localeCompare(right));

      fileList.innerHTML = "";
      availableMemoryFiles.push(...sortedFilenames);
      refreshSimulationRunOptions();

      if (sortedFilenames.length === 0) {
        fileList.innerHTML = "<li>No files found.</li>";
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
    } catch (error) {
      console.error("Error loading files:", error);
      refreshSimulationRunOptions();
      fileList.innerHTML = '';
      const message = document.createElement('li');
      message.textContent = isLocal
        ? 'Unable to load local Maps. Check the local memory directory and server.'
        : 'Unable to load Maps from cloud storage. Check your connection and storage access.';
      fileList.appendChild(message);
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
    if (event.target.tagName === "LI") {
      const fileName = event.target.textContent;

      if (selectedFiles.has(fileName)) {
        selectedFiles.delete(fileName);
        event.target.classList.remove("selected");
      } else {
        selectedFiles.add(fileName);
        event.target.classList.add("selected");
      }

      console.log("Selected files:", [...selectedFiles]);
    }
  });


  // PSI AND SIGMA
  // Default view: Sigma shows the materialized 3D scene.
  showSigmaContainer();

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
    if (!availableObjectFilenames.length) {
      void ensureObjectCatalogLoadedForPreset().then(() => applySelectedPresetToSigma());
    }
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
  const defaultSimulationBlendFilename = 'ava_1.8_dress_packed.blend';
  const defaultCameraPresetId = 'frame';
  let latestSigmaSceneState = [];
  let latestSigmaCameraState = null;
  let sigmaSceneRequestId = 0;
  const pendingSigmaSceneResolvers = new Map();
  const pendingSigmaCameraResolvers = new Map();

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
  const rightPanelSimStatus = document.getElementById('right-panel-sim-status');
  const rightPanelSimText = document.getElementById('right-panel-sim-text');
  const rightPanelSimProgress = document.getElementById('right-panel-sim-progress');
  const rightPanelSimElapsed = document.getElementById('right-panel-sim-elapsed');
  const simulationInlinePlayback = document.getElementById('simulation-inline-playback');
  const simulationInlineVideo = document.getElementById('simulation-inline-video');
  const simulationRunSubmit = document.getElementById('simulation-run-submit');
  const simulationRunPlay = document.getElementById('simulation-run-play');
  const simulationRunLive = document.getElementById('simulation-run-live');
  const simulationLiveFps = document.getElementById('simulation-live-fps');
  const simulationLiveConsent = document.getElementById('simulation-live-consent');
  const simulationRunStop = document.getElementById('simulation-run-stop');
  const simulationRunRefresh = document.getElementById('simulation-run-refresh');
  const simulationRunClose = document.getElementById('simulation-run-modal-close');
  let simulationSession = null;
  let simulationSessionToken = 0;
  let modalOpenToken = 0;

  function clearVideoElement(videoEl) {
    if (!videoEl) return;
    videoEl.pause();
    videoEl.onerror = null;
    videoEl.removeAttribute('src');
    videoEl.load();
    videoEl.style.display = 'none';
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
      const elapsedText = `Elapsed ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      simulationRunElapsed.textContent = elapsedText;
      if (rightPanelSimElapsed) rightPanelSimElapsed.textContent = elapsedText;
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
    clearVideoElement(simulationRunVideo);
    clearVideoElement(simulationInlineVideo);
    simulationRunVideo.loop = false;
    if (simulationInlineVideo) simulationInlineVideo.loop = false;
    if (simulationInlinePlayback) simulationInlinePlayback.hidden = true;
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
    }
    sendSigmaMessage({ type: 'hide-render-preview' });
    simulationRunModal.classList.remove('live-preview');
    clearVideoElement(simulationRunVideo);
    clearVideoElement(simulationInlineVideo);
    if (simulationInlinePlayback) simulationInlinePlayback.hidden = true;
    setSimulationBusy(false);
    setSimulationStatus('Stopped in the browser. A server render already started may continue.', 'info');
  }

  function finishSimulationSession(session) {
    if (!isCurrentSession(session)) return;
    if (session?.live && session.liveId) {
      sendSigmaMessage({ type: 'live-stop', requestId: session.liveId });
    }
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
    if (requireMemory && !memoryFilename) throw new Error('Choose a starting memory.');
    if (requireMemory && !/^[a-z]{5}[0-9]{5}\.json$/.test(memoryFilename)) {
      throw new Error('Enter a memory filename with five lowercase letters, five digits, and .json.');
    }
    const chosenCameraPreset = String(simulationCameraPresetSelect.value || '').trim();
    return {
      memoryFilename,
      durationSeconds,
      armatureName: simulationArmatureInput.value.trim() || null,
      cameraPreset: chosenCameraPreset || null,
    };
  }

  function isFiniteVec3(value) {
    return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  }

  function sanitizeSigmaCamera(camera) {
    if (!camera || typeof camera !== 'object') return null;
    const projection = String(camera.projection || 'PERSP').toUpperCase();
    if (!isFiniteVec3(camera.location) || !isFiniteVec3(camera.rotation_euler)) return null;
    const sanitized = {
      projection: projection === 'ORTHO' ? 'ORTHO' : 'PERSP',
      location: camera.location.map(Number),
      rotation_euler: camera.rotation_euler.map(Number),
    };
    if (sanitized.projection === 'ORTHO') {
      const orthoScale = Number(camera.ortho_scale);
      if (Number.isFinite(orthoScale) && orthoScale > 0) sanitized.ortho_scale = orthoScale;
    } else {
      const lens = Number(camera.lens);
      sanitized.lens = Number.isFinite(lens) && lens > 0 ? lens : 42;
    }
    return sanitized;
  }

  async function readApiResponse(response, operation) {
    const raw = await response.text();
    let payload;
    try { payload = JSON.parse(raw); } catch (_) { payload = null; }
    if (!response.ok) {
      const detail = payload?.detail ?? payload?.message ?? payload?.error ?? (typeof payload === 'string' ? payload : (payload === null ? raw.trim() : ''));
      const readable = typeof detail === 'string' ? detail : (detail ? JSON.stringify(detail) : '');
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
    if (rightPanelSimStatus) rightPanelSimStatus.dataset.tone = tone;
  }

  function formatTimingBreakdown(timings) {
    if (!timings || typeof timings !== 'object') return '';
    const planning = Number(timings.planning_seconds);
    const blender = Number(timings.blender_seconds);
    const upload = Number(timings.upload_seconds);
    const total = Number(timings.total_seconds);
    const values = [planning, blender, upload, total];
    if (!values.some(Number.isFinite)) return '';
    const part = (label, value) => Number.isFinite(value) ? `${label} ${value.toFixed(2)}s` : null;
    const parts = [
      part('plan', planning),
      part('render', blender),
      part('upload', upload),
      part('total', total),
    ].filter(Boolean);
    return parts.length ? ` (${parts.join(' • ')})` : '';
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
      const presets = Array.isArray(payload?.presets) ? payload.presets : [];
      availableCameraPresets = presets.map((preset) => ({
            id: preset.id,
            label: preset.label,
            description: preset.description,
        camera: preset.camera && typeof preset.camera === 'object' ? preset.camera : null,
            initialScene: preset.initial_scene && typeof preset.initial_scene === 'object' ? preset.initial_scene : {},
          }));
      fillCameraPresetOptions(payload?.default || simulationCameraPresetSelect.value || defaultCameraPresetId);
      await applySelectedPresetToSigma();
      sceneConfigStatus.textContent = payload.source === 'uploaded'
        ? 'Using your uploaded scene configuration for Blender renders.'
        : 'Using the default scene configuration.';
    } catch (error) {
      if (requestId !== sceneConfigRequest || auth.currentUser !== user) return;
      availableCameraPresets = [];
      fillCameraPresetOptions('');
      sceneConfigStatus.textContent = `Could not load scene configuration: ${error.message}`;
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
      await loadCameraPresets();
    } catch (error) {
      if (auth.currentUser === user) sceneConfigStatus.textContent = error.message;
    } finally {
      sceneConfigUpload.disabled = false;
    }
  });

  simulationCameraPresetSelect?.addEventListener('change', async () => {
    try {
      await applySelectedPresetToSigma();
    } catch (error) {
      console.warn('[simulation] unable to apply selected camera preset', error);
    }
  });

  function getPreferredMemorySelection() {
    if (selectedFiles.size === 1) return [...selectedFiles][0];
    return availableMemoryFiles[0] || '';
  }

  function refreshSimulationRunOptions() {
    fillSelectOptions(simulationMemorySelect, availableMemoryFiles, 'No memories available');
    fillCameraPresetOptions(simulationCameraPresetSelect.value || defaultCameraPresetId);

    const preferredMemory = getPreferredMemorySelection();
    if (preferredMemory) simulationMemorySelect.value = preferredMemory;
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

  function getSelectedCameraPreset() {
    const selected = String(simulationCameraPresetSelect?.value || '').trim();
    return availableCameraPresets.find((preset) => preset.id === selected) || null;
  }

  function sanitizeInitialSceneTransform(transform) {
    if (!transform || typeof transform !== 'object') return null;
    const position = Array.isArray(transform.position) && transform.position.length === 3 && transform.position.every(Number.isFinite)
      ? transform.position.map(Number)
      : null;
    const rotation = Array.isArray(transform.rotation) && transform.rotation.length === 3 && transform.rotation.every(Number.isFinite)
      ? transform.rotation.map(Number)
      : null;
    const scale = Array.isArray(transform.scale) && transform.scale.length === 3 && transform.scale.every((value) => Number.isFinite(value) && value > 0)
      ? transform.scale.map(Number)
      : null;
    if (!position || !rotation || !scale) return null;
    return { position, rotation, scale };
  }

  function resolveSigmaObjectFilename(sceneObjectName) {
    const desired = String(sceneObjectName || '').trim();
    if (!desired) return null;
    if (desired.toLowerCase().includes('ava')) {
      const preview = availableObjectFilenames.find((name) => name.toLowerCase() === 'ava_1.8_dress_preview.glb');
      if (preview) return preview;
    }
    if (availableObjectFilenames.includes(desired)) return desired;

    const exactCaseInsensitive = availableObjectFilenames.find((name) => name.toLowerCase() === desired.toLowerCase());
    if (exactCaseInsensitive) return exactCaseInsensitive;

    if (/\.(blend|blend1)$/i.test(desired)) {
      const converted = findConvertedOutput(desired, availableObjectFilenames);
      if (converted) return converted;
    }

    const desiredLower = desired.toLowerCase();
    const renderable = availableObjectFilenames.filter((name) => {
      const ext = (name.split('.').pop() || '').toLowerCase();
      return RENDERABLE_EXTS.has(ext);
    });

    const normalizeStem = (value) => value
      .toLowerCase()
      .replace(/\.[^.]+$/, '')
      .replace(/_[0-9a-f]{8,}$/i, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    const desiredStem = normalizeStem(desiredLower);
    const stemMatch = renderable.find((name) => normalizeStem(name) === desiredStem);
    if (stemMatch) return stemMatch;

    const fuzzyContains = renderable.find((name) => {
      const stem = normalizeStem(name);
      return desiredStem && (stem.includes(desiredStem) || desiredStem.includes(stem));
    });
    if (fuzzyContains) return fuzzyContains;

    if (desiredLower.includes('grand_piano') || desiredLower.includes('piano')) {
      const pianoMatch = renderable.find((name) => name.toLowerCase().includes('piano'));
      if (pianoMatch) return pianoMatch;
    }
    return null;
  }

  function resolveSigmaAvatarFilename() {
    const renderable = availableObjectFilenames.filter((name) => {
      const ext = (name.split('.').pop() || '').toLowerCase();
      return RENDERABLE_EXTS.has(ext);
    });
    if (!renderable.length) return null;

    const preferred = [
      'ava_1.8_dress_preview.glb',
      'ava_1.8_dress_packed.glb',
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

  let sigmaScenePreparationPromise = null;

  function waitForSigmaReady() {
    if (sigmaReady) return Promise.resolve();
    return Promise.race([
      sigmaReadyPromise,
      new Promise((_, reject) => window.setTimeout(
        () => reject(new Error('Timed out waiting for Sigma to initialize')),
        15000,
      )),
    ]);
  }

  function setSigmaCameraAndWait(camera) {
    if (!camera) return Promise.resolve();
    return waitForSigmaReady().then(() => {
      const requestId = `camera-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      return new Promise((resolve, reject) => {
        const timeoutId = window.setTimeout(() => {
          pendingSigmaCameraResolvers.delete(requestId);
          reject(new Error('Timed out waiting for Sigma to apply the camera'));
        }, 10000);
        pendingSigmaCameraResolvers.set(requestId, (payload) => {
          window.clearTimeout(timeoutId);
          if (payload?.error) reject(new Error(payload.error));
          else resolve();
        });
        if (!sendSigmaMessage({ type: 'set-camera', camera, requestId })) {
          window.clearTimeout(timeoutId);
          pendingSigmaCameraResolvers.delete(requestId);
          reject(new Error('Sigma is unavailable while applying the camera'));
        }
      });
    });
  }

  async function applySelectedPresetToSigmaInternal() {
    const userEmail = normalizeUserKey(auth.currentUser?.email);
    const preset = getSelectedCameraPreset();
    await waitForSigmaReady();
    await setSigmaCameraAndWait(preset?.camera);
    if (!userEmail || !availableObjectFilenames.length) return;
    const initialScene = preset?.initialScene;
    const objectMap = initialScene && typeof initialScene === 'object' && initialScene.objects && typeof initialScene.objects === 'object'
      ? initialScene.objects
      : null;
    const avatarTransform = sanitizeInitialSceneTransform(initialScene?.avatar);

    const entries = Object.entries(objectMap || {})
      .map(([name, transform]) => ({
        requestedName: name,
        resolvedName: resolveSigmaObjectFilename(name),
        transform: sanitizeInitialSceneTransform(transform),
      }))
      .filter((entry) => entry.resolvedName && entry.transform);

    if (avatarTransform) {
      const avatarName = resolveSigmaAvatarFilename();
      if (avatarName) {
        entries.unshift({
          requestedName: 'avatar',
          resolvedName: avatarName,
          transform: avatarTransform,
        });
      }
    }

    if (!entries.some((entry) => entry.resolvedName === resolveSigmaAvatarFilename())) {
      const avatarName = resolveSigmaAvatarFilename();
      if (avatarName) entries.unshift({ requestedName: 'avatar', resolvedName: avatarName, transform: null });
    }
    const pianoName = availableObjectFilenames.find((name) => {
      const lower = name.toLowerCase();
      return RENDERABLE_EXTS.has((name.split('.').pop() || '').toLowerCase()) && lower.includes('piano');
    });
    if (pianoName && !entries.some((entry) => entry.resolvedName === pianoName)) {
      entries.push({ requestedName: 'piano', resolvedName: pianoName, transform: null });
    }

    const dedupedEntries = [];
    const seenNames = new Set();
    for (const entry of entries) {
      if (seenNames.has(entry.resolvedName)) continue;
      seenNames.add(entry.resolvedName);
      dedupedEntries.push(entry);
    }
    if (!dedupedEntries.length) return;

    showSigmaContainer();
    const basePath = `users/${userEmail}/objects/`;
    await Promise.all(dedupedEntries.map(async (entry) => {
      const objectRef = ref(storage, `${basePath}${entry.resolvedName}`);
      const downloadURL = await getDownloadURL(objectRef);
      await loadObjectInSigma(downloadURL, entry.resolvedName, entry.transform
        ? { transform: entry.transform, fitView: false }
        : { fitView: false });
    }));
    setSimulationStatus(`Loaded ${dedupedEntries.length} materialized Sigma object${dedupedEntries.length === 1 ? '' : 's'}${preset?.id ? ` from preset "${preset.id}"` : ''}.`, 'info');
  }

  function applySelectedPresetToSigma() {
    if (sigmaScenePreparationPromise) return sigmaScenePreparationPromise;
    sigmaScenePreparationPromise = applySelectedPresetToSigmaInternal().finally(() => {
      sigmaScenePreparationPromise = null;
    });
    return sigmaScenePreparationPromise;
  }

  function mapSigmaPreviewObjectsToBlenderObjects(sceneObjects) {
    return sceneObjects.map((object) => {
      if (object?.filename !== 'ava_1.8_dress_preview.glb') return object;
      return { ...object, filename: 'ava_1.8_dress_packed.blend' };
    });
  }

  async function ensureObjectCatalogLoadedForPreset() {
    if (availableObjectFilenames.length) return;
    const userEmail = normalizeUserKey(auth.currentUser?.email);
    if (!userEmail) return;
    await loadObjectsList(userEmail);
  }

  function closeSimulationRunModal() {
    stopSimulation();
    simulationRunModal.style.display = 'none';
  }

  function hideSimulationRunModalForActiveRun() {
    if (!simulationRunModal) return;
    simulationRunModal.style.display = 'none';
  }

  async function openSimulationRunModal() {
    if (simulationRunModal.style.display === 'flex') return;
    const openToken = ++modalOpenToken;
    refreshSimulationRunOptions();
    simulationRunVideo.pause();
    simulationRunVideo.removeAttribute('src');
    simulationRunVideo.load();
    simulationRunVideo.style.display = 'none';
    memoryZipInput.value = '';
    sceneConfigInput.value = '';
    setSimulationStatus('Choose files to upload or reuse saved settings, then press Play.', 'info');
    simulationRunModal.style.display = 'flex';
    const user = auth.currentUser;
    savedMemorySnapshot = null;
    snapshotStatus.textContent = 'Checking for a saved starting snapshot…';
    zipRequirement.textContent = '(checking)';
    try {
      const response = await fetchApi('/api/blender/memory-snapshots/current');
      const snapshot = response.status !== 404 ? validateSnapshot(await readApiResponse(response, 'Memory snapshot lookup')) : null;
      if (auth.currentUser !== user || openToken !== modalOpenToken || simulationSession) return;
      savedMemorySnapshot = snapshot;
      if (savedMemorySnapshot) {
        snapshotStatus.textContent = `Saved starting snapshot: ${savedMemorySnapshot.filenames.length} memories. Choose a ZIP to replace it.`;
        zipRequirement.textContent = '(optional replacement)';
      } else if (availableMemoryFiles.length) {
        snapshotStatus.textContent = `No saved snapshot. Play can use current Maps (${availableMemoryFiles.length}). Choose a ZIP to replace them.`;
        zipRequirement.textContent = '(optional)';
      } else {
        snapshotStatus.textContent = 'A memory ZIP is required when no Maps are available.';
        zipRequirement.textContent = '(required)';
      }
    } catch (error) {
      if (auth.currentUser !== user || openToken !== modalOpenToken || simulationSession) return;
      snapshotStatus.textContent = `Unable to load saved snapshot: ${error.message}`;
      zipRequirement.textContent = '(unknown)';
    }
    await loadCameraPresets();
    if (openToken !== modalOpenToken || simulationSession) return;
    const sigmaState = await requestSigmaSceneState().catch((error) => {
      console.warn('[simulation] unable to fetch Sigma scene state before opening modal', error);
      return { sceneObjects: latestSigmaSceneState, camera: latestSigmaCameraState };
    });
    if (openToken !== modalOpenToken || simulationSession) return;
    latestSigmaSceneState = Array.isArray(sigmaState?.sceneObjects) ? sigmaState.sceneObjects : [];
    latestSigmaCameraState = sanitizeSigmaCamera(sigmaState?.camera) || latestSigmaCameraState;
    updateSimulationSceneSummary(latestSigmaSceneState);
  }

  async function requestSigmaSceneState() {
    const sigmaFrame = document.getElementById('sigma-iframe');
    if (!sigmaFrame?.contentWindow) return { sceneObjects: [], camera: null };

    const requestId = `scene-${++sigmaSceneRequestId}-${Date.now()}`;
    return new Promise((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        pendingSigmaSceneResolvers.delete(requestId);
        reject(new Error('Timed out waiting for Sigma scene state'));
      }, 2000);

      pendingSigmaSceneResolvers.set(requestId, (payload) => {
        window.clearTimeout(timeoutId);
        resolve(payload || { sceneObjects: [], camera: null });
      });

      sigmaFrame.contentWindow.postMessage({ type: 'get-scene-state', requestId }, window.location.origin);
    });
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
      throw new Error('Invalid memory snapshot response.');
    }
    return snapshot;
  }

  async function runLiveRigPreview() {
    let settings;
    let fps;
    try {
      settings = readSimulationSettings(true);
      fps = Number(simulationLiveFps.value);
      if (!Number.isInteger(fps) || fps < 12 || fps > 60) throw new Error('Live preview FPS must be an integer from 12 to 60.');
      if (!simulationLiveConsent.checked) throw new Error('Confirm the experimental axis and rest-pose approximation first.');
      if (!document.getElementById('sigma-iframe')?.contentWindow) throw new Error('Sigma is unavailable.');
    } catch (error) {
      setSimulationStatus(error.message, 'error');
      return;
    }
    const session = beginSimulationSession();
    if (!session) return;
    session.live = true;
    session.liveId = `live-${session.token}-${Date.now()}`;
    setSimulationStatus('Requesting an experimental live plan…', 'info');
    try {
      const response = await postSimulationJson('/playback/live-plan', {
        start_memory_filename: settings.memoryFilename,
        duration_seconds: settings.durationSeconds,
        fps,
        armature_name: settings.armatureName,
        camera_preset: null,
      }, session, session.liveId);
      const payload = await readApiResponse(response, 'Live planning');
      if (!isCurrentSession(session)) return;
      if (payload.version !== 1 || !payload.plan || typeof payload.plan !== 'object') throw new Error('Unsupported or invalid live plan version.');
      sigmaBtn.click();
      simulationRunModal.classList.add('live-preview');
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
    let runSettings;
    try {
      runSettings = readSimulationSettings(true);
    } catch (error) {
      setSimulationStatus(error.message, 'error');
      return;
    }
    const user = auth.currentUser;
    if (!user) { setSimulationStatus('User not authenticated.', 'error'); return; }
    const session = beginSimulationSession();
    if (!session) return;
    hideSimulationRunModalForActiveRun();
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
        setSimulationStatus('Checking saved memory snapshot…', 'info');
        const snapshotResponse = await fetch(`${apiBase}/api/blender/memory-snapshots/current`, {
          signal: session.controller.signal, headers: { Authorization: `Bearer ${token}` },
        });
        if (snapshotResponse.status === 404) {
          check();
          savedMemorySnapshot = null;
          const localCount = availableMemoryFiles.length;
          if (!localCount) {
            snapshotStatus.textContent = 'No saved snapshot and no Maps are loaded. Upload a memory ZIP or add Maps first.';
            zipRequirement.textContent = '(required)';
            throw new Error('No saved snapshot and no Maps are loaded. Upload a memories ZIP or add Maps first.');
          }
          snapshotStatus.textContent = `No saved snapshot. Using currently loaded Maps (${localCount}).`;
          zipRequirement.textContent = '(optional)';
        } else {
          const snapshot = validateSnapshot(await readApiResponse(snapshotResponse, 'Memory snapshot lookup'));
          check();
          savedMemorySnapshot = snapshot;
          snapshotStatus.textContent = `Saved starting snapshot: ${snapshot.filenames.length} memories.`;
          zipRequirement.textContent = '(optional replacement)';
        }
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
      if (configFile) {
        sceneConfigInput.value = '';
        sceneConfigStatus.textContent = 'Scene configuration saved. ZIP uploads and renders are separate.';
      }
      if (zipFile) {
        setSimulationStatus('Validating and uploading memory ZIP…', 'info');
        const zipResponse = await fetch(`${apiBase}/api/blender/memory-snapshots`, {
          method: 'POST', signal: session.controller.signal,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' }, body: zipFile,
        });
        const uploadedSnapshot = validateSnapshot(await readApiResponse(zipResponse, 'Memory ZIP upload'));
        check();
        savedMemorySnapshot = uploadedSnapshot;
        memoryZipInput.value = '';
        snapshotStatus.textContent = `Saved snapshot and replaced Maps: ${savedMemorySnapshot.filenames.length} memories.`;
        zipRequirement.textContent = '(optional replacement)';
        await loadUserFiles(user.email);
        psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
      }
      const names = savedMemorySnapshot?.filenames?.slice()
        || availableMemoryFiles.slice().sort((left, right) => left.localeCompare(right));
      if (!names.length) throw new Error('No memories are available. Upload a ZIP or add Map files first.');
      const settings = config.simulation || {};
      const configuredStart = typeof settings.start_memory_filename === 'string' ? settings.start_memory_filename : '';
      const selectedStart = runSettings.memoryFilename || names[0];
      const startMemory = names.includes(selectedStart) ? selectedStart : (names.includes(configuredStart) ? configuredStart : names[0]);
      if (!startMemory || !names.includes(startMemory)) throw new Error('Unable to determine a valid starting memory.');
      const startMemorySource = startMemory === selectedStart
        ? 'selection'
        : (startMemory === configuredStart ? 'scene-config default' : 'first available memory');
      const repeat = settings.duration_seconds === 'N/A';

      showSigmaContainer();
      sendSigmaMessage({ type: 'hide-render-preview' });
      try {
        await ensureObjectCatalogLoadedForPreset();
        await applySelectedPresetToSigma();
      } catch (error) {
        setSimulationStatus(`Unable to prepare the Sigma scene: ${error.message}`, 'error');
        throw error;
      }

      setSimulationStatus(`Preparing the scene for ${startMemory} (${startMemorySource})…`, 'info');
      const sigmaState = await requestSigmaSceneState();
      check();
      latestSigmaSceneState = Array.isArray(sigmaState?.sceneObjects) ? sigmaState.sceneObjects : [];
      latestSigmaCameraState = sanitizeSigmaCamera(sigmaState?.camera) || latestSigmaCameraState;
      updateSimulationSceneSummary(latestSigmaSceneState);

      setSimulationStatus(`Starting with ${startMemory} (${startMemorySource}). Loading the materialized scene before the Blender render…`, 'info');
      const simulationRequest = {
        start_memory_filename: startMemory,
        memory_filename: startMemory,
        duration_seconds: repeat ? null : settings.duration_seconds,
        camera_preset: runSettings.cameraPreset || config.default || null,
        high_quality: true,
        embodiment_mode: 'simulation',
        scene_objects: mapSigmaPreviewObjectsToBlenderObjects(latestSigmaSceneState),
      };
      const sigmaCamera = sanitizeSigmaCamera(latestSigmaCameraState);
      if (sigmaCamera) simulationRequest.camera = sigmaCamera;
      if (savedMemorySnapshot?.memory_snapshot_id) simulationRequest.memory_snapshot_id = savedMemorySnapshot.memory_snapshot_id;

      let livePreviewReady = false;
      if (INTERACTIVE_PREVIEW_ONLY) try {
        const liveRequestBody = {
          start_memory_filename: startMemory,
          duration_seconds: runSettings.durationSeconds,
          fps: 12,
          armature_name: runSettings.armatureName,
          camera_preset: runSettings.cameraPreset || config.default || null,
        };
        let livePayloadResponse = await postSimulationJson('/playback/live-plan',
          liveRequestBody, session, `${traceId}-live-plan`);
        let livePayload;
        try {
          livePayload = await readApiResponse(livePayloadResponse, 'Live planning');
        } catch (error) {
          const message = String(error?.message || error);
          if (!/\(404\)/.test(message)) throw error;
          const fallbackResponse = await postSimulationJson('/playback/plan',
            liveRequestBody, session, `${traceId}-plan-fallback`);
          const fallbackPayload = await readApiResponse(fallbackResponse, 'Playback planning fallback');
          livePayload = {
            version: 1,
            plan: fallbackPayload?.plan,
          };
        }
        check();
        if (livePayload?.version === 1 && livePayload?.plan) {
          session.live = true;
          session.liveId = `render-live-${session.token}-${Date.now()}`;
          sendSigmaMessage({
            type: 'live-plan',
            requestId: session.liveId,
            payload: livePayload,
            approximateMappingConfirmed: true,
          });
          livePreviewReady = true;
          setSimulationStatus('Interactive 3D preview started in Sigma. You can pan while rendering continues.', 'info');
        }
      } catch (error) {
        console.warn('[simulation] live preview setup failed; continuing normal render', error);
      }

      if (INTERACTIVE_PREVIEW_ONLY && livePreviewReady) {
        setSimulationStatus(`Starting memory: ${startMemory} (${startMemorySource}). Interactive solid preview is running in Sigma. Pan/zoom is enabled; no video render is generated in this mode.`, 'success');
        session.live = false;
        return;
      }

      const response = await postSimulationJson(`/api/blender/simulate/${encodeURIComponent(defaultSimulationBlendFilename)}`,
        simulationRequest, session, traceId);
      const payload = await readApiResponse(response, 'Simulation');
      check();
      const timingText = formatTimingBreakdown(payload.timings);
      if (timingText) {
        console.info('[simulation] timing breakdown', { traceId, timings: payload.timings });
      }
      setSimulationStatus('Render finished. Opening video in Sigma…', 'info');
      const videoUrl = payload.url || await resolveStoragePathUrl(payload.storage_path);
      check();
      sigmaBtn.click();
      sendSigmaMessage({ type: 'show-render-preview', url: safeResultUrl(videoUrl) });
      const mode = repeat ? 'Repeating the same clip; this is not live streaming.' : 'Playing once.';
      setSimulationStatus(`Starting memory: ${startMemory} (${startMemorySource}). Video is shown in Sigma only. ${mode}${timingText}`, 'success');
    } catch (error) {
      if (!isCurrentSession(session) || auth.currentUser !== user) return;
      console.error('[simulation] render failed', { traceId, error });
      if (zipRequirement.textContent === '(checking)') {
        snapshotStatus.textContent = `Unable to load saved snapshot: ${error?.message || error}`;
        zipRequirement.textContent = '(unknown)';
      }
      clearVideoElement(simulationRunVideo);
      clearVideoElement(simulationInlineVideo);
      if (simulationInlinePlayback) simulationInlinePlayback.hidden = true;
      setSimulationStatus(`Render failed (${traceId}): ${error?.message || error}`, 'error');
    } finally {
      if (isCurrentSession(session) && auth.currentUser === user) {
        finishSimulationSession(session);
        if (simulationInlineVideo?.style.display !== 'none' && !simulationInlineVideo?.error) simulationRunStop.disabled = false;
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
    hideSimulationRunModalForActiveRun();
    let segment = 0;
    let traceId = '';
    try {
      setSimulationStatus('Preparing scene for buffered playback…', 'info');
      const sigmaState = await requestSigmaSceneState().catch(() => ({ sceneObjects: latestSigmaSceneState, camera: latestSigmaCameraState }));
      if (!isCurrentSession(session)) return;
      latestSigmaSceneState = Array.isArray(sigmaState?.sceneObjects) ? sigmaState.sceneObjects : [];
      latestSigmaCameraState = sanitizeSigmaCamera(sigmaState?.camera) || latestSigmaCameraState;
      updateSimulationSceneSummary(latestSigmaSceneState);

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
          ...(sanitizeSigmaCamera(latestSigmaCameraState) ? { camera: sanitizeSigmaCamera(latestSigmaCameraState) } : {}),
          force_rerender: true,
          embodiment_mode: 'simulation',
          scene_objects: mapSigmaPreviewObjectsToBlenderObjects(latestSigmaSceneState),
        }, session, traceId);
        const payload = await readApiResponse(renderResponse, 'Simulation');
        if (!isCurrentSession(session)) return;
        const timingText = formatTimingBreakdown(payload.timings);
        if (timingText) {
          console.info('[simulation] buffered clip timing', {
            traceId,
            segment,
            timings: payload.timings,
          });
          setSimulationStatus(`Clip ${segment} rendered${timingText}. Preparing playback…`, 'success');
        }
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

  // Stop Simulation
  document.getElementById("stop").addEventListener("click", stopSimulation);


  // Add File
  async function uploadFile(user, file) {
    const filename = await getUniqueFilename(user);
    const text = await file.text();
    JSON.parse(text);
    await uploadString(ref(storage, `users/${normalizeUserKey(user)}/memories/${filename}`), text, 'raw', { contentType: 'application/json' });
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
    loadObjectsList(userEmail);
    loadCameraPresets();
    setSimulationStatus('Refreshing memories and .blend files…', 'info');
  });
  simulationRunSubmit?.addEventListener('click', runAvaSimulation);
  simulationRunPlay?.addEventListener('click', playBufferedClips);
  simulationRunLive?.addEventListener('click', runLiveRigPreview);
  simulationRunStop?.addEventListener('click', stopSimulation);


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
    const result = await listAll(ref(storage, `users/${normalizeUserKey(user)}/memories`));
    return result.items.map(item => item.name);
  }

  addMapButton.addEventListener("click", () => {
    fileInput.click(); // Show file picker
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file || file.type !== "application/json") {
      return;
    }

    const user = auth.currentUser?.email;
    if (!user) {
      alert("User not authenticated");
      return;
    }

    try {
      const result = await uploadFile(user, file);
      await loadUserFiles(user);
      psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
      alert("Uploaded successfully as " + result.filename);
    } catch (err) {
      console.error(err);
      alert("Upload failed");
    }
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

  async function uploadObjectFile(userEmail, file, { onProgress, needsDownloadUrl = true } = {}) {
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
  let resolveSigmaReady;
  const sigmaReadyPromise = new Promise((resolve) => {
    resolveSigmaReady = resolve;
  });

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
    if (event.source === document.getElementById('psi-iframe')?.contentWindow &&
        event.origin === window.location.origin && event.data?.type === 'local-memories-changed') {
      if (auth.currentUser?.email) loadUserFiles(normalizeUserKey(auth.currentUser.email));
      return;
    }
    if (event.source !== document.getElementById('sigma-iframe')?.contentWindow || event.origin !== window.location.origin) return;
    if (event.data?.type === 'sigma-live-status') {
      const session = simulationSession;
      if (!session?.live || !isCurrentSession(session) || event.data.requestId !== session.liveId) return;
      clearTimeout(session.ackTimeout);
      if (event.data.level === 'error') {
        const message = String(event.data.message || 'Sigma live preview failed.');
        stopSimulation();
        setSimulationStatus(message, 'error');
      } else {
        setSimulationStatus(String(event.data.message || 'Live preview running.'), 'info');
      }
      return;
    }
    if (event.data?.type === 'sigma-ready') {
      sigmaReady = true;
      resolveSigmaReady();
      while (pendingSigmaModels.length) {
        const { url, filename, requestId, options } = pendingSigmaModels.shift();
        _sendToSigma(url, filename, requestId, options);
      }
      return;
    }

    if (event.data?.type === 'sigma-camera-applied') {
      const resolver = pendingSigmaCameraResolvers.get(event.data.requestId);
      if (resolver) {
        pendingSigmaCameraResolvers.delete(event.data.requestId);
        resolver(event.data);
      }
      return;
    }

    if (event.data?.type === 'sigma-load-ack') {
      sigmaReady = true;
      console.info('[sigma] load request acknowledged:', event.data);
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
      const camera = sanitizeSigmaCamera(event.data.camera);
      latestSigmaSceneState = sceneObjects;
      latestSigmaCameraState = camera;
      updateSimulationSceneSummary(sceneObjects);

      const resolver = pendingSigmaSceneResolvers.get(requestId);
      if (resolver) {
        pendingSigmaSceneResolvers.delete(requestId);
        resolver({ sceneObjects, camera });
      }
    }
  });

  const sigmaIframe = document.getElementById('sigma-iframe');
  sigmaIframe?.addEventListener('load', () => {
    sigmaReady = true;
    resolveSigmaReady();
    while (pendingSigmaModels.length) {
      const { url, filename, requestId, options } = pendingSigmaModels.shift();
      _sendToSigma(url, filename, requestId, options);
    }
  });

  function sendSigmaMessage(message) {
    const sigmaIframe = document.getElementById('sigma-iframe');
    if (!sigmaIframe?.contentWindow) return false;
    sigmaIframe.contentWindow.postMessage(message, window.location.origin);
    return true;
  }

  function _sendToSigma(url, filename, requestId = 0, options = null) {
    return sendSigmaMessage({ type: 'load-model', url, filename, requestId, options });
  }

  function loadObjectInSigma(downloadURL, filename, options = null) {
    downloadURL = safeResultUrl(downloadURL);
    const requestId = ++lastSigmaRequestId;
    const loaded = new Promise((resolve, reject) => {
      pendingSigmaLoadResolvers.set(requestId, { resolve, reject });
      window.setTimeout(() => {
        const resolver = pendingSigmaLoadResolvers.get(requestId);
        if (!resolver) return;
        pendingSigmaLoadResolvers.delete(requestId);
        reject(new Error(`Timed out loading ${filename} in Sigma`));
      }, 120000);
    });
    const sent = _sendToSigma(downloadURL, filename, requestId, options);
    if (!sent) {
      pendingSigmaModels.push({ url: downloadURL, filename, requestId, options });
    }
    return loaded;
  }

  function findConvertedOutput(blendFilename, objectNames) {
    const stem = blendFilename.replace(/\.(blend|blend1)$/i, '').toLowerCase();
    const matches = objectNames.filter((name) => {
      const lower = name.toLowerCase();
      return lower === `${stem}.glb` || (lower.startsWith(`${stem}_`) && lower.endsWith('.glb'));
    });
    return matches.find(name => name.toLowerCase() === `${stem}.glb`) || matches.sort()[0] || null;
  }

  async function loadCachedBlendOutput(li) {
    const blendFilename = li.dataset.filename;
    const glbFilename = li.dataset.convertedFilename;
    const userEmail = normalizeUserKey(auth.currentUser?.email);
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
      loadObjectInSigma(url, glbFilename);
      li.title = `Loaded conversion: ${glbFilename}`;
    } finally {
      li.dataset.loading = '0';
      li.style.color = '';
    }
  }

  function addObjectToList(filename, downloadURL) {
    // Keep sidebar blend-focused: do not show renderable derivative files as list rows.
    const ext = (filename.split('.').pop() || '').toLowerCase();
    if (RENDERABLE_EXTS.has(ext)) return null;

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
    li.title = 'Click to select or deselect';
    li.addEventListener('click', () => {
      setSelectedObject(li);
    });
    objectsList.appendChild(li);
    return li;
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
    const objectsList = document.getElementById('objects-list');
    selectedObjectLi = null;
    objectsList.innerHTML = '<li class="empty-msg">Loading objects…</li>';
    availableBlendFiles.length = 0;
    availableObjectFilenames = [];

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

      objectsList.innerHTML = '';

      if (items.length === 0) {
        refreshSimulationRunOptions();
        objectsList.innerHTML = '<li class="empty-msg">No objects uploaded.</li>';
        return;
      }

      const objectNames = items.map(item => item.name);
      availableObjectFilenames = objectNames.slice().sort((left, right) => left.localeCompare(right));
      const blendItems = items.filter(item => {
        const ext = item.name.split('.').pop().toLowerCase();
        return ext === 'blend' || ext === 'blend1';
      });
      availableBlendFiles.push(...blendItems.map((item) => item.name).sort((left, right) => left.localeCompare(right)));
      refreshSimulationRunOptions();

      if (!blendItems.length) {
        refreshSimulationRunOptions();
        objectsList.innerHTML = '<li class="empty-msg">No .blend files uploaded.</li>';
        return;
      }

      for (const blendItem of blendItems) {
        const convertedFilename = findConvertedOutput(blendItem.name, objectNames);
        addBlendToList(blendItem.name, { convertedFilename });
      }
    } catch (err) {
      console.error('[objects] Error loading objects:', err);
      refreshSimulationRunOptions();
      availableObjectFilenames = [];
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
    li.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        debugGetBlendHeader(filename);
        return;
      }
      setSelectedObject(li);
    });
    objectsList.appendChild(li);
  }

  function upsertUploadStatus(filename, text, color = '#fff') {
    const objectsList = document.getElementById('objects-list');
    const emptyMsg = objectsList.querySelector('.empty-msg');
    if (emptyMsg) emptyMsg.remove();

    let li = [...objectsList.querySelectorAll('li')]
      .find(item => item.dataset.uploadStatusFilename === filename);

    if (!li) {
      li = document.createElement('li');
      li.classList.add('file-item');
      li.dataset.uploadStatusFilename = filename;
      objectsList.appendChild(li);
    }

    li.textContent = `[upload] ${filename}: ${text}`;
    li.style.color = color;
    return li;
  }

  async function processObjectUploadFile(file, userEmail) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const statusItem = upsertUploadStatus(file.name, 'queued', '#9ab4c4');

    if (!ext) {
      upsertUploadStatus(file.name, 'failed (missing extension)', '#ff6666');
      return { filename: file.name, result: 'failed' };
    }

    if (!NEEDS_CONVERSION_EXTS.has(ext) && !RENDERABLE_EXTS.has(ext)) {
      upsertUploadStatus(file.name, `skipped (unsupported .${ext})`, '#f2b74a');
      return { filename: file.name, result: 'skipped' };
    }

    try {
      upsertUploadStatus(file.name, `uploading… (0%, ${Math.round(file.size / 1024 / 1024 * 10) / 10} MB)`, '#00d0ff');

      if (NEEDS_CONVERSION_EXTS.has(ext)) {
        try {
          const header = formatHeader(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
          console.log('[blend-upload] selected file signature:', { filename: file.name, header });
          if (!header.ascii.startsWith('BLENDER')) {
            const proceed = confirm(`${file.name} is ${header.signature}.\nHeader: ${header.hex}\n\nA valid .blend begins with BLENDER. Upload anyway?`);
            if (!proceed) {
              upsertUploadStatus(file.name, 'skipped by user (header check)', '#f2b74a');
              return { filename: file.name, result: 'skipped' };
            }
          }
        } catch (hdrErr) {
          console.warn('[blend-upload] could not inspect file header', hdrErr);
        }
      }

      const { downloadURL, filename } = await uploadObjectFile(userEmail, file, {
        needsDownloadUrl: !NEEDS_CONVERSION_EXTS.has(ext),
        onProgress: (percent, bytesTransferred, totalBytes) => {
          const uploadedMb = (bytesTransferred / 1024 / 1024).toFixed(1);
          const totalMb = (totalBytes / 1024 / 1024).toFixed(1);
          upsertUploadStatus(file.name, `uploading… (${percent}%, ${uploadedMb}/${totalMb} MB)`, '#00d0ff');
        },
      });

      if (NEEDS_CONVERSION_EXTS.has(ext)) {
        addBlendToList(filename);
      } else {
        sigmaBtn.click();
        loadObjectInSigma(downloadURL, filename);
      }
      statusItem.remove();
      const objectsList = document.getElementById('objects-list');
      if (!objectsList.querySelector('li')) {
        objectsList.innerHTML = '<li class="empty-msg">No .blend files uploaded.</li>';
      }

      return { filename, result: 'uploaded' };
    } catch (err) {
      console.error('[object-upload] upload failed for', file.name, err);
      statusItem.textContent = `[upload] ${file.name}: failed (${err?.message || err})`;
      statusItem.style.color = '#ff6666';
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

      uploadBlendButton.disabled = true;
      const previousLabel = uploadBlendButton.textContent;
      uploadBlendButton.textContent = '…';

      try {
        for (const file of files) {
          await processObjectUploadFile(file, userEmail);
        }
      } catch (err) {
        console.error(err);
        alert(`Upload queue failed: ${err.message}`);
      } finally {
        uploadBlendButton.disabled = false;
        uploadBlendButton.textContent = previousLabel;
        blendFileInput.value = "";
      }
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
        // remove from DOM
        selectedObjectLi.remove();
        selectedObjectLi = null;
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
      alert("Please select one or more memory files to delete.");
      return;
    }

    const confirmDelete = confirm(`Are you sure you want to delete ${selectedFiles.size} file(s)?`);
    if (!confirmDelete) return;

    const user = normalizeUserKey(auth.currentUser?.email);
    if (!user) {
      alert("User not authenticated");
      return;
    }

    const filesToDelete = [...selectedFiles];
    let deletedAny = false;

    for (const fileName of filesToDelete) {
      try {
        await deleteObject(ref(storage, `users/${normalizeUserKey(user)}/memories/${fileName}`));
        deletedAny = true;
        const li = [...fileList.children].find(li => li.textContent === fileName);
        if (li) li.remove();
        selectedFiles.delete(fileName);
      } catch (err) {
        console.error(`Error deleting ${fileName}:`, err);
        alert(`Error deleting ${fileName}`);
      }
    }
    if (deletedAny) psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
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
      if (!filename) throw new Error('Missing memory filename');
      const user = normalizeUserKey(auth.currentUser?.email);
      if (!user) throw new Error('User not authenticated');
      await uploadString(ref(storage, `users/${normalizeUserKey(user)}/memories/${filename}`), JSON.stringify(data), 'raw', { contentType: 'application/json' });
      await loadUserFiles(user);
      psiFrame.contentWindow?.postMessage({ type: 'psi-refresh-maps' }, window.location.origin);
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
function startSimulationUi() {
  initializeSimulation();
  window.dispatchEvent(new Event('remas-simulation-initialized'));
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startSimulationUi, { once: true });
else startSimulationUi();
