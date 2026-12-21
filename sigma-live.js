// Plays live plans on a loaded glTF rig, in one of two ways:
// - payload.motion: deform-bone transforms Blender already evaluated, including
//   Rigify constraints and IK. These are applied exactly, with no retargeting.
// - otherwise: an experimental conversion of Blender pose-local tracks. This is
//   an axis approximation, not a rig retargeter.
const REPEAT_BLEND_SECONDS = 0.5;

export function createLivePreview(THREE, getModels, report) {
  let active = null;
  const axis = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  const axisInverse = axis.clone().invert();

  const sourceName = (node) => node.userData?.name || node.name;

  function validateMotion(motion, plan) {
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
    let a = matrices[low], b = matrices[high];
    if (frame > frames[last] && state.repeat) {
      // Between repeats, ease from the last sample back to the first.
      t = Math.min(1, (frame - frames[last]) / (state.plan.fps * REPEAT_BLEND_SECONDS));
      a = matrices[last];
      b = matrices[0];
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

  function startMotion(payload, requestId, rootMotionKeys) {
    const { plan, motion } = payload;
    validateMotion(motion, plan);
    const rig = findMotionRig(motion);
    takeOverBones(rig);
    active = {
      requestId, rig: rig.object, targets: rig.targets, motion, plan, rootMotionKeys,
      rigBasePosition: rig.object.position.clone(),
      startedAt: performance.now(), ended: false,
      // Repeating a motion that travels would snap the avatar back each time.
      repeat: payload.repeat === true && !rootMotionKeys && motion.frames.length > 1,
    };
    applyMotion(active, plan.frame_start);
    rig.object.visible = true;
    posed.add(rig.object);
    report(requestId, 'info', active.repeat
      ? 'Playing the motion from your Map on repeat. Press Stop to end it.'
      : 'Playing the motion from your Map.', true);
  }

  function stop() {
    if (!active) return;
    if (active.motion) {
      // Return to the scene's starting posture, not the GLB's unposed rig.
      active.rig.position.copy(active.rigBasePosition);
      applyMotion(active, active.plan.frame_start);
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

  function update(now) {
    if (!active || active.ended) return;
    const { plan, rest, tracks, rootMotionKeys, rigBasePosition } = active;
    const elapsed = Math.max(0, now - active.startedAt) * plan.fps / 1000;
    if (active.repeat) {
      const cycle = plan.frame_end - plan.frame_start + plan.fps * REPEAT_BLEND_SECONDS;
      applyMotion(active, plan.frame_start + elapsed % cycle);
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

    if (active.motion) applyMotion(active, frame);
    else for (const track of tracks) {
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
      report(active.requestId, 'info', active.motion
        ? 'Motion finished. Press Stop to return to the starting pose.'
        : `Preview ended and is frozen. Stop restores the original pose. ${active.notes}`, false);
    }
  }

  function modelRemoved(object) {
    if (!active || active.rig !== object) return;
    const requestId = active.requestId;
    stop();
    report(requestId, 'error', 'The preview rig was removed; its original pose was restored.');
  }

  return { start, stop, update, modelRemoved, pose, isPosed: (object) => posed.has(object) };
}
