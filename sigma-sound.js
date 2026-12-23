// Plays the recorded piano sound that belongs to a live performance.
const FILES = {
  'ava-symbolic-piano-c675761bb592': './audio/ava-symbolic-piano-c675761bb592.mp3',
  'ava-symbolic-piano-c675761bb592-pedal': './audio/ava-symbolic-piano-c675761bb592-pedal.mp3',
  'ava-piano-a9d5d52f2be5': './audio/ava-piano-a9d5d52f2be5.mp3',
  'ava-piano-f8e0cc8e7a53': './audio/ava-piano-f8e0cc8e7a53.mp3',
};

export function createLiveSound(base = import.meta.url) {
  let context = null;
  let source = null;
  let startedAt = 0;
  const buffers = new Map();

  function load(id) {
    if (!FILES[id]) return Promise.reject(new Error('This page has no sound for the performance. Reload the page to update it.'));
    if (!buffers.has(id)) {
      const loading = fetch(new URL(FILES[id], base)).then((response) => {
        if (!response.ok) throw new Error(`The piano sound could not be loaded (${response.status}).`);
        return response.arrayBuffer();
      }).then((data) => context.decodeAudioData(data));
      loading.catch(() => buffers.delete(id));
      buffers.set(id, loading);
    }
    return buffers.get(id);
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
      for (const id of Object.keys(FILES)) load(id).catch(() => {});
    },
    async ready(id) {
      if (!context) this.prepare();
      if (!context) throw new Error('This browser cannot play sound.');
      const buffer = await load(id);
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
