// Plays live plans on a loaded glTF rig, in one of two ways:
// - payload.motion: deform-bone transforms Blender already evaluated, including
//   Rigify constraints and IK. These are applied exactly, with no retargeting.
// - otherwise: an experimental conversion of Blender pose-local tracks. This is
//   an axis approximation, not a rig retargeter.
// A piano performance also brings its key movement and the sound her keys and pedal
// made, and lets the dress and hair flow.
import { createSoftParts } from './sigma-soft.js?v=20261227arms';

const REPEAT_BLEND_SECONDS = 0.5;

function unpack(text, count, samples, scale) {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  if (bytes.length !== count * samples * 2) throw new Error('Invalid or unsupported Blender motion.');
  const steps = new Int16Array(bytes.buffer);
  const values = new Float32Array(count * samples);
  for (let row = 0; row < count; row++) {
    let sum = 0;
    for (let i = row * samples; i < (row + 1) * samples; i++) {
      sum += steps[i];
      values[i] = sum * scale;
    }
  }
  return values;
}

// A performance is stored per channel; read it as one row of numbers per sample.
function openPerformance(motion) {
  const { bones, samples, scale, first, moving, keys, key_scale: keyScale, sound, fps } = motion;
  const width = Array.isArray(bones) ? bones.length * 12 : 0;
  if (motion.space !== 'armature_deform_y_up' || !width || new Set(bones).size !== bones.length ||
      bones.some((name) => typeof name !== 'string' || !name) || !Number.isInteger(samples) || samples < 2 ||
      !Number.isInteger(fps) || fps < 12 || fps > 60 || !Number.isFinite(scale) || !Number.isFinite(keyScale) ||
      !Array.isArray(first) || first.length !== width || !first.every(Number.isFinite) ||
      !Array.isArray(moving) || moving.some((i) => !Number.isInteger(i) || i < 0 || i >= width) ||
      !Array.isArray(keys) || keys.some((key) => typeof key?.node !== 'string') ||
      typeof motion.steps !== 'string' || typeof motion.key_steps !== 'string' ||
      (sound && (![sound.start_seconds, sound.duration_seconds].every(Number.isFinite) ||
        ['data', 'error'].some((name) => name in sound && typeof sound[name] !== 'string')))) {
    throw new Error('Invalid or unsupported Blender motion.');
  }
  const channels = unpack(motion.steps, moving.length, samples, scale);
  const travel = unpack(motion.key_steps, keys.length, samples, keyScale);
  return {
    ...motion, steps: null, key_steps: null, frames: Array.from({ length: samples }, (_, i) => i + 1), travel,
    matrices: { length: samples },
    row(i) {
      const row = Float32Array.from(first);
      for (let c = 0; c < moving.length; c++) row[moving[c]] = channels[c * samples + i];
      return row;
    },
  };
}

// Where her hand and elbow controls were at one sample of a performance, as pose channels.
function poseAt(motion, sample) {
  const pose = motion.pose;
  if (!pose || !Array.isArray(pose.bones) || !Number.isFinite(pose.scale) || typeof pose.steps !== 'string') return null;
  const sizes = { location: 3, rotation_quaternion: 4 };
  if (pose.bones.some((entry) => !Array.isArray(entry) || typeof entry[0] !== 'string' || !sizes[entry[1]])) return null;
  const rows = pose.bones.reduce((sum, [, channel]) => sum + sizes[channel], 0);
  const values = unpack(pose.steps, rows, motion.samples, pose.scale);
  const at = Math.max(0, Math.min(motion.samples - 1, sample));
  const result = {};
  let row = 0;
  for (const [bone, channel] of pose.bones) {
    result[bone] = result[bone] || {};
    result[bone][channel] = Array.from({ length: sizes[channel] }, (_, i) => values[(row + i) * motion.samples + at]);
    row += sizes[channel];
  }
  return result;
}

// What her thought did to the Maps in a performance, valid entries only.
function mapEvents(motion) {
  const events = motion.maps?.events;
  if (!Array.isArray(events)) return [];
  return events.filter((event) => event && Number.isFinite(event.t) && ['add', 'remove', 'learn'].includes(event.op) &&
    typeof event.map === 'string' && /^[a-z]{5}[0-9]{5}$/.test(event.map));
}

export function createLivePreview(THREE, getModels, report, sound = null, onMaps = null) {
  let active = null;
  const axis = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  const axisInverse = axis.clone().invert();

  const sourceName = (node) => node.userData?.name || node.name;

  function validateMotion(motion, plan) {
    if (motion?.row) return;       // already checked by openPerformance
    const width = Array.isArray(motion?.bones) ? motion.bones.length * 12 : 0;
    if (motion?.version !== 1 || motion.space !== 'armature_deform_y_up' || !width ||
        motion.bones.some((name) => typeof name !== 'string' || !name) || new Set(motion.bones).size !== motion.bones.length ||
        !Array.isArray(motion.frames) || !motion.frames.length || !Array.isArray(motion.matrices) ||
        motion.matrices.length !== motion.frames.length ||
        motion.frames.some((frame, i) => !Number.isInteger(frame) || (i > 0 && frame <= motion.frames[i - 1])) ||
        motion.frames[0] !== plan.frame_start || motion.frames.at(-1) !== plan.frame_end ||
        motion.matrices.some((row) => !Array.isArray(row) || row.length !== width || !row.every(Number.isFinite))) {
      throw new Error('Invalid or unsupported Blender motion.');
    }
  }

  function findMotionRig(motion, models = getModels()) {
    const rigs = [];
    let missing = null;
    for (const [filename, object] of models) {
      const meshes = [];
      object.traverse((node) => { if (node.isSkinnedMesh) meshes.push(node); });
      if (!meshes.length) continue;
      const targets = new Map();
      const absent = new Set();
      for (const { skeleton } of meshes) {
        const joints = new Map(skeleton.bones.map((bone, i) => [sourceName(bone), i]));
        motion.bones.forEach((name, index) => {
          const joint = joints.get(name);
          if (joint === undefined) { absent.add(name); return; }
          const bone = skeleton.bones[joint];
          if (!targets.has(bone)) targets.set(bone, { bone, index, bind: skeleton.boneInverses[joint].clone().invert() });
        });
      }
      if (absent.size) missing ??= `${filename} is missing ${[...absent].slice(0, 5).join(', ')}`;
      else rigs.push({ filename, object, meshes, targets: [...targets.values()] });
    }
    if (!rigs.length) throw new Error(`No model in Sigma matches the Blender rig. ${missing || 'Load the rigged Ava GLB first.'}`);
    if (rigs.length > 1) throw new Error(`Multiple models match the Blender rig: ${rigs.map((rig) => rig.filename).join(', ')}. Remove the extra one.`);
    return rigs[0];
  }

  function applyMotion(state, frame) {
    const deform = new THREE.Matrix4();
    const { frames, matrices } = state.motion;
    const last = frames.length - 1;
    let low = 0;
    let high = frames.length - 1;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (frames[mid] <= frame) low = mid;
      else high = mid;
    }
    let t = high === low ? 0 : Math.min(1, Math.max(0, (frame - frames[low]) / (frames[high] - frames[low])));
    const row = (i) => state.motion.row ? state.motion.row(i) : matrices[i];
    let from = low, to = high;
    if (frame > frames[last] && state.repeat) {
      // Between repeats, ease from the last sample back to the first.
      t = Math.min(1, (frame - frames[last]) / (state.plan.fps * REPEAT_BLEND_SECONDS));
      from = last;
      to = 0;
    }
    const a = row(from), b = row(to);
    for (const key of state.keys || []) {
      const { travel } = state.motion;
      const at = key.index * frames.length;
      const offset = travel[at + from] + (travel[at + to] - travel[at + from]) * t;
      // Heights are metres straight up, whatever the piano's own axes are.
      key.node.position.copy(key.base).addScaledVector(key.up, offset);
    }
    state.rig.updateWorldMatrix(true, false);
    for (const { bone, index, bind } of state.targets) {
      const m = Array.from({ length: 12 }, (_, i) => a[index * 12 + i] + (b[index * 12 + i] - a[index * 12 + i]) * t);
      deform.set(...m, 0, 0, 0, 1);
      // Skinning uses bone.matrixWorld * inverse bind, so this lands exactly on
      // Blender's deformation whatever the exported bone hierarchy looks like.
      bone.matrixWorld.copy(state.rig.matrixWorld).multiply(deform).multiply(bind);
    }
  }

  const posed = new WeakSet();
  function takeOverBones(rig) {
    // Bones are driven in world space; stop the scene graph overwriting them.
    // Overriding the method works in every three.js version: older ones ignore
    // matrixWorldAutoUpdate = false whenever a parent forces an update.
    for (const { bone } of rig.targets) {
      bone.updateMatrixWorld = function updateChildrenOnly(force) {
        for (const child of this.children) child.updateMatrixWorld(force);
      };
    }
    // Culling bounds come from the bind pose, which may be far from this one.
    for (const mesh of rig.meshes) mesh.frustumCulled = false;
  }

  // Show a model in its preset starting pose, before any motion is requested.
  function pose(filename, object, motion) {
    const frame = motion?.frames?.[0];
    validateMotion(motion, { frame_start: frame, frame_end: frame });
    const rig = findMotionRig(motion, [[filename, object]]);
    takeOverBones(rig);
    applyMotion({ rig: object, targets: rig.targets, motion }, frame);
    posed.add(object);
  }

  // The performance's keys, on whichever loaded model has all of them.
  function findKeys(motion) {
    if (!motion.keys?.length) return [];
    for (const [, object] of getModels()) {
      const nodes = new Map();
      object.traverse((node) => { if (!nodes.has(sourceName(node))) nodes.set(sourceName(node), node); });
      if (!motion.keys.every((key) => nodes.has(key.node))) continue;
      object.updateWorldMatrix(true, true);
      return motion.keys.map((key, index) => {
        const node = nodes.get(key.node);
        const up = new THREE.Vector3(0, 1, 0).applyMatrix3(
          new THREE.Matrix3().setFromMatrix4(node.parent.matrixWorld).invert());
        return { node, index, up, base: node.position.clone() };
      });
    }
    throw new Error('The piano in Sigma does not have the keys this performance plays. Load the piano from your scene file.');
  }

  function startPerformance(payload, requestId, rootMotionKeys) {
    const motion = openPerformance(payload.motion);
    const plan = { ...payload.plan, fps: motion.fps, frame_start: 1, frame_end: motion.samples };
    startMotion({ ...payload, plan, motion }, requestId, rootMotionKeys, findKeys(motion));
    const state = active;
    if (!motion.sound) return;
    // Hold the opening pose until the sound can start with the motion.
    state.waiting = true;
    Promise.resolve(sound && active === state ? sound.ready(motion.sound) : null).then((buffer) => {
      if (active !== state || !buffer) return;
      state.buffer = buffer;
      sound.play(buffer, motion.sound.start_seconds, motion.sound.duration_seconds);
    }, (error) => {
      if (active === state) report(requestId, 'info', `Playing without sound. ${error.message || error}`, true);
    }).finally(() => {
      if (active !== state) return;
      state.waiting = false;
      state.startedAt = performance.now();
    });
  }

  function startMotion(payload, requestId, rootMotionKeys, keys = []) {
    const { plan, motion } = payload;
    validateMotion(motion, plan);
    const rig = findMotionRig(motion);
    takeOverBones(rig);
    active = {
      requestId, rig: rig.object, meshes: rig.meshes, targets: rig.targets, motion, plan, rootMotionKeys,
      rigBasePosition: rig.object.position.clone(),
      startedAt: performance.now(), ended: false,
      // Repeating a motion that travels would snap the avatar back each time.
      repeat: payload.repeat === true && !rootMotionKeys && motion.frames.length > 1,
      keys, soft: null, updatedAt: null,
      mapEvents: mapEvents(motion), mapCursor: 0, frame: plan.frame_start,
    };
    applyMotion(active, plan.frame_start);
    rig.object.visible = true;
    rig.object.updateMatrixWorld(true);
    active.soft = createSoftParts(THREE, rig.object, rig.meshes, motion);
    posed.add(rig.object);
    const map = typeof payload.memory_filename === 'string' ? payload.memory_filename : 'your Map';
    // Say so when a piano is in the scene but this motion does not play it.
    const notPiano = [...getModels().keys()].some((name) => /piano/i.test(name))
      ? ` ${map} is not a piano Map, so no keys go down, there is no sound and the dress does not flow.` : '';
    if (motion.sound) report(requestId, 'info', `Ava is playing the piano from ${map}.${active.repeat ? ' The piece repeats until you press Stop.' : ''}`, true);
    else report(requestId, 'info', active.repeat
      ? `Playing the motion from ${map} on repeat. Press Stop to end it.${notPiano}`
      : `Playing the motion from ${map}.${notPiano}`, true);
  }

  function stop() {
    if (!active) return;
    if (active.motion) {
      // Return to the scene's starting posture, not the GLB's unposed rig.
      active.rig.position.copy(active.rigBasePosition);
      applyMotion(active, active.plan.frame_start);
      for (const key of active.keys) key.node.position.copy(key.base);
      active.soft?.dispose();
      if (active.motion.sound) sound?.stop();
      active = null;
      return;
    }
    for (const [bone, rest] of active.rest) {
      bone.position.copy(rest.position);
      bone.quaternion.copy(rest.quaternion);
    }
    if (active.rigBasePosition) {
      active.rig.position.copy(active.rigBasePosition);
    }
    active = null;
  }

  function parseRootMotion(plan) {
    let rootMotionKeys = null;
    const rootMotion = plan.root_motion;
    if (rootMotion != null) {
      if (!rootMotion || typeof rootMotion !== 'object' || rootMotion.space !== 'world_offset_meters' || !Array.isArray(rootMotion.keyframes) || !rootMotion.keyframes.length) {
        throw new Error('Invalid root motion payload for live preview.');
      }
      const keys = rootMotion.keyframes.map((key) => {
        if (!key || !Number.isInteger(key.frame) || key.frame < plan.frame_start || key.frame > plan.frame_end ||
            !Array.isArray(key.value) || key.value.length !== 3 || !key.value.every(Number.isFinite)) {
          throw new Error('Invalid root motion keyframe.');
        }
        return { frame: key.frame, value: key.value.slice() };
      }).sort((a, b) => a.frame - b.frame);
      if (keys.some((key, index) => index > 0 && key.frame === keys[index - 1].frame)) {
        throw new Error('Root motion contains duplicate keyframes.');
      }
      rootMotionKeys = keys;
    }
    return rootMotionKeys;
  }

  function start(payload, requestId, confirmed) {
    stop();
    if (confirmed !== true) throw new Error('Experimental axis mapping was not confirmed.');
    const plan = payload?.plan;
    if (payload?.version !== 1 || !plan || !Number.isInteger(plan.frame_start) ||
        !Number.isInteger(plan.frame_end) || plan.frame_start < 1 || plan.frame_end < plan.frame_start ||
        !Number.isInteger(plan.fps) || plan.fps < 12 || plan.fps > 60 || !Array.isArray(plan.bone_motions)) {
      throw new Error('Invalid or unsupported live plan.');
    }
    if (payload.motion?.version === 2) {
      startPerformance(payload, requestId, parseRootMotion(plan));
      return;
    }
    if (payload.motion) {
      startMotion(payload, requestId, parseRootMotion(plan));
      return;
    }
    const rigs = [];
    for (const [filename, object] of getModels()) {
      if (!/\.(glb|gltf)$/i.test(filename)) continue;
      const bones = new Map();
      object.traverse((node) => {
        if (!node.isBone) return;
        if (!bones.has(node.name)) bones.set(node.name, []);
        bones.get(node.name).push(node);
      });
      if (bones.size) rigs.push({ filename, object, bones });
    }
    if (!rigs.length) {
      const loaded = [...getModels().keys()];
      const hasStaticReference = loaded.some((name) => String(name || '').toLowerCase() === 'ava_piano_reference_frame1.glb');
      if (hasStaticReference) {
        throw new Error('Sigma has only the static seated reference preview loaded. Load the rigged Ava GLB (for example ava_belted_cloth_hair_texture.glb) before running live preview.');
      }
      throw new Error('No rigged GLB or glTF is loaded in Sigma. Load a compatible avatar first.');
    }

    const aliasSet = new Set();
    for (const motion of plan.bone_motions) {
      if (motion && Array.isArray(motion.aliases)) {
        for (const alias of motion.aliases) {
          if (typeof alias === 'string' && alias) aliasSet.add(alias);
        }
      }
    }
    let rig = null;
    let bestScore = -1;
    let tied = false;
    for (const candidate of rigs) {
      let score = 0;
      for (const alias of aliasSet) {
        if (candidate.bones.get(alias)?.length === 1) score += 1;
      }
      if (score > bestScore) {
        rig = candidate;
        bestScore = score;
        tied = false;
      } else if (score === bestScore) {
        tied = true;
      }
    }
    if (!rig || bestScore < 1) {
      throw new Error(`No loaded rig matched the live plan tracks. Loaded rigged files: ${rigs.map((entry) => entry.filename).join(', ')}`);
    }
    if (tied && rigs.length > 1) {
      throw new Error('Multiple rigged models match the live plan. Remove ambiguous rigs and try again.');
    }
    // A Blender motion may have driven this rig before; hand its bones back.
    rig.object.traverse((node) => { if (node.isBone) delete node.updateMatrixWorld; });
    posed.delete(rig.object);
    const rest = new Map();
    const tracks = [];
    const missing = [];
    const used = new Map();
    for (const motion of plan.bone_motions) {
      if (!motion || !['rotation_euler', 'location'].includes(motion.property) ||
          !Array.isArray(motion.aliases) || !motion.aliases.length ||
          motion.aliases.some((alias) => typeof alias !== 'string' || !alias) ||
          !Array.isArray(motion.keyframes) || !motion.keyframes.length) {
        throw new Error('Invalid or unsupported bone track.');
      }
      const keys = motion.keyframes.map((key) => {
        if (!key || !Number.isInteger(key.frame) || key.frame < plan.frame_start || key.frame > plan.frame_end ||
            !Array.isArray(key.value) || key.value.length !== 3 || !key.value.every(Number.isFinite)) {
          throw new Error('Invalid bone keyframe.');
        }
        return { frame: key.frame, value: key.value.slice() };
      }).sort((a, b) => a.frame - b.frame);
      if (keys.some((key, index) => index > 0 && key.frame === keys[index - 1].frame)) {
        throw new Error('A bone track contains duplicate keyframes.');
      }
      let bone = null;
      for (const alias of motion.aliases) {
        const matches = rig.bones.get(alias);
        if (!matches) continue;
        if (matches.length !== 1) throw new Error(`Ambiguous bone name: ${alias}`);
        bone = matches[0];
        break;
      }
      if (!bone) {
        missing.push(motion.aliases.join(' / '));
        continue;
      }
      if (!rest.has(bone)) rest.set(bone, { position: bone.position.clone(), quaternion: bone.quaternion.clone() });
      if (!used.has(bone)) used.set(bone, new Set());
      if (used.get(bone).has(motion.property)) throw new Error(`Duplicate ${motion.property} track for ${bone.name}.`);
      used.get(bone).add(motion.property);
      tracks.push({ bone, property: motion.property, keys });
    }
    if (!tracks.length) throw new Error(`No bone tracks matched ${rig.filename}.${missing.length ? ` Missing: ${missing.join('; ')}` : ''}`);
    const rootMotionKeys = parseRootMotion(plan);

    const notes = `Rig: ${rig.filename}. ${tracks.length} track(s). Approximate axes/rest pose.${rootMotionKeys ? ' Root motion enabled.' : ' Root motion not present.'}${missing.length ? ` Missing bones: ${missing.join('; ')}.` : ''}`;
    active = {
      requestId,
      rig: rig.object,
      rigBasePosition: rig.object.position.clone(),
      rest,
      tracks,
      rootMotionKeys,
      plan,
      notes,
      startedAt: performance.now(),
      ended: false,
    };
    report(requestId, 'info', `Experimental preview playing once. ${notes}`, true);
  }

  function sample(keys, frame) {
    if (frame <= keys[0].frame) return keys[0].value;
    const last = keys[keys.length - 1];
    if (frame >= last.frame) return last.value;
    let low = 0;
    let high = keys.length - 1;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (keys[mid].frame <= frame) low = mid;
      else high = mid;
    }
    const a = keys[low], b = keys[high];
    const t = (frame - a.frame) / (b.frame - a.frame);
    return a.value.map((value, i) => value + (b.value[i] - value) * t);
  }

  function flow(now, seconds) {
    active.rig.updateMatrixWorld(true);
    active.soft?.update(active.updatedAt === null ? 0 : (now - active.updatedAt) / 1000);
    active.updatedAt = now;
  }

  function update(now) {
    if (!active || active.ended) return;
    const { plan, rest, tracks, rootMotionKeys, rigBasePosition } = active;
    if (active.waiting) return;
    let seconds = Math.max(0, now - active.startedAt) / 1000;
    if (active.buffer) {
      // Follow the sound, so hands and notes cannot drift apart.
      const heard = sound.position();
      const { start_seconds: lead, duration_seconds: length } = active.motion.sound;
      if (heard !== null && heard < length) {
        seconds = Math.max(0, heard + lead);
        active.startedAt = now - seconds * 1000;
      }
    }
    const elapsed = seconds * plan.fps;
    if (active.repeat) {
      const cycle = plan.frame_end - plan.frame_start + plan.fps * REPEAT_BLEND_SECONDS;
      if (active.buffer && elapsed >= cycle) {
        active.startedAt = now;
        sound.play(active.buffer, active.motion.sound.start_seconds, active.motion.sound.duration_seconds);
        applyMotion(active, plan.frame_start);
      } else applyMotion(active, plan.frame_start + elapsed % cycle);
      const looped = plan.frame_start + elapsed % cycle;
      if (looped < active.frame) {
        // The piece starts again: what her thought did to the Maps starts again with it.
        active.mapCursor = 0;
        onMaps?.(active.requestId, [], true);
      }
      active.frame = looped;
      sendMapEvents();
      flow(now, (elapsed % cycle) / plan.fps);
      return;
    }
    const frame = Math.min(plan.frame_end, plan.frame_start + elapsed);

    if (rootMotionKeys && rootMotionKeys.length) {
      const root = sample(rootMotionKeys, frame);
      active.rig.position.set(
        rigBasePosition.x + root[0],
        rigBasePosition.y + root[2],
        rigBasePosition.z - root[1],
      );
    }

    if (active.motion) {
      applyMotion(active, frame);
      active.frame = frame;
      sendMapEvents();
      flow(now, (frame - plan.frame_start) / plan.fps);
    } else for (const track of tracks) {
      const value = sample(track.keys, frame);
      const original = rest.get(track.bone);
      if (track.property === 'location') {
        track.bone.position.copy(original.position).add(new THREE.Vector3(value[0], value[2], -value[1]));
      } else {
        const delta = new THREE.Quaternion().setFromEuler(new THREE.Euler(...value, 'XYZ'));
        delta.premultiply(axis).multiply(axisInverse);
        track.bone.quaternion.copy(original.quaternion).multiply(delta);
      }
    }
    if (frame >= plan.frame_end) {
      active.ended = true;
      if (active.buffer) sound.stop();
      report(active.requestId, 'info', active.motion
        ? 'Motion finished. Press Stop to return to the starting pose.'
        : `Preview ended and is frozen. Stop restores the original pose. ${active.notes}`, false);
    }
  }

  // Send the Map events her thought made up to where the performance has got to.
  function sendMapEvents() {
    if (!onMaps || !active.mapEvents?.length) return;
    const lead = Number.isFinite(active.motion.maps?.lead_seconds) ? active.motion.maps.lead_seconds : 0;
    const now = (active.frame - active.plan.frame_start) / active.plan.fps - lead;
    const start = active.mapCursor;
    while (active.mapCursor < active.mapEvents.length && active.mapEvents[active.mapCursor].t <= now) active.mapCursor++;
    if (active.mapCursor > start) onMaps(active.requestId, active.mapEvents.slice(start, active.mapCursor), false);
  }

  // Hold her where she is and say where that is: how far into the motion, her hand and elbow
  // controls then, and which performance it was. Null when nothing is playing that can be kept.
  function pause() {
    if (!active?.motion?.row) return null;
    const { plan, motion } = active;
    const sample = Math.round(active.frame - plan.frame_start);
    const info = {
      at_seconds: sample / plan.fps,
      pose: poseAt(motion, sample),
      performance_id: typeof motion.sound?.id === 'string' ? motion.sound.id : null,
      seconds: motion.maps?.seconds,
    };
    active.ended = true;
    active.paused = true;
    if (active.buffer) sound.stop();
    return info;
  }

  function modelRemoved(object) {
    if (!active || active.rig !== object) return;
    const requestId = active.requestId;
    stop();
    report(requestId, 'error', 'The preview rig was removed; its original pose was restored.');
  }

  return { start, stop, pause, update, modelRemoved, pose, isPosed: (object) => posed.has(object) };
}
