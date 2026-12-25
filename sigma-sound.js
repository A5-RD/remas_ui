// Plays the sound of a live piano performance: the server made it from how far Ava's fingers
// pushed the piano's keys and her foot its sustain pedal, and sends it with the motion
// (`motion.sound.data`, or `motion.sound.error` when the piano could not be sounded).
//
// The piano is the YDP Grand Piano SoundFont (FreePats project, roberto@zenvoid.org), from
// the Zenph Studios Yamaha Disklavier Pro samples, licensed CC BY 3.0
// (https://creativecommons.org/licenses/by/3.0/).
export function createLiveSound() {
  let context = null;
  let source = null;
  let startedAt = 0;
  let decoded = { data: null, buffer: null };

  function bytes(base64) {
    const text = atob(base64);
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
    return out.buffer;
  }

  function decode(sound) {
    if (!sound || typeof sound !== 'object') return Promise.reject(new Error('The performance has no sound.'));
    if (typeof sound.error === 'string') return Promise.reject(new Error(sound.error));
    if (typeof sound.data !== 'string' || !sound.data) return Promise.reject(new Error('The performance has no sound.'));
    if (decoded.data !== sound.data) {
      const buffer = new Promise((resolve, reject) => {
        context.decodeAudioData(bytes(sound.data), resolve, reject);
      });
      buffer.catch(() => { if (decoded.buffer === buffer) decoded = { data: null, buffer: null }; });
      decoded = { data: sound.data, buffer };
    }
    return decoded.buffer;
  }

  function stop() {
    if (!source) return;
    source.onended = null;
    try { source.stop(); } catch { /* not started yet */ }
    source.disconnect();
    source = null;
  }

  return {
    // Browsers only allow sound that a click asked for, so call this from one.
    prepare() {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) return;
      context ||= new Context();
      context.resume?.().catch?.(() => {});
    },
    async ready(sound) {
      if (!context) this.prepare();
      if (!context) throw new Error('This browser cannot play sound.');
      const buffer = await decode(sound);
      if (context.state !== 'running') {
        await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, 500))]);
      }
      if (context.state !== 'running') throw new Error('The browser blocked the sound. Click the page and press Simulate live again.');
      return buffer;
    },
    // Start `delay` seconds from now; the returned clock then follows the sound.
    play(buffer, delay, duration) {
      stop();
      source = context.createBufferSource();
      const volume = context.createGain();
      source.buffer = buffer;
      source.connect(volume).connect(context.destination);
      startedAt = context.currentTime + delay;
      const end = startedAt + Math.min(duration, buffer.duration);
      volume.gain.setValueAtTime(1, Math.max(startedAt, end - 0.4));
      volume.gain.linearRampToValueAtTime(0, end);
      source.start(startedAt, 0, duration);
    },
    // Seconds since the sound began (negative before), as heard.
    position() {
      if (!source || context.state !== 'running') return null;
      return context.currentTime - (context.outputLatency || context.baseLatency || 0) - startedAt;
    },
    stop,
  };
}
