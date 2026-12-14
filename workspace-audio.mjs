const STREAM_URL = new URL('./assets/audio/stream.ogg', import.meta.url).href;
const FRESH_MS = 6000;
const TOLERANCE_DEG = 3; // ESP32 ScreenAngle's saved-position tolerance.

/** A cue requires a measured departure, followed by the board's green LED report. */
export class AngleReturn {
  constructor() { this.reset(); }

  reset() {
    this.last = this.awaySince = null;
    this.outside = false;
  }

  observe(sample, now = Date.now()) {
    if (!sample || !Number.isSafeInteger(sample.at) || now - sample.at > FRESH_MS || sample.at > now + 1500 ||
        sample.ledOwner !== 'environment' || !Number.isFinite(sample.angleDeg) || Math.abs(sample.angleDeg) > 180 ||
        !Number.isFinite(sample.referenceDeg) || Math.abs(sample.referenceDeg) > 180 || typeof sample.matched !== 'boolean' ||
        typeof sample.ledGreen !== 'boolean' || typeof sample.stable !== 'boolean') {
      this.reset();
      return false;
    }
    const last = this.last;
    if (last && sample.at <= last.at) return false;
    const sameSession = last && sample.device === last.device && sample.referenceDeg === last.referenceDeg &&
      sample.ack === last.ack && sample.at - last.at <= FRESH_MS;
    if (!sameSession) this.reset();
    if (sameSession && Number.isSafeInteger(sample.seq) && Number.isSafeInteger(last.seq) && sample.seq <= last.seq) {
      if (sample.seq < last.seq) this.reset();
      return false;
    }
    this.last = sample;
    const distance = Math.abs((sample.angleDeg - sample.referenceDeg + 540) % 360 - 180);
    // An excursion must span distinct readings. Green can precede the
    // board's confirmed match by two seconds and must not consume the cue.
    if (distance >= 5 && !sample.matched && !sample.ledGreen) {
      if (this.awaySince === null || !last || sample.at - last.at > 1200) this.awaySince = sample.at;
      if (sample.at - this.awaySince >= 200) this.outside = true;
    } else {
      this.awaySince = null;
    }
    if (!this.outside || !sample.stable || !sample.matched || !sample.ledGreen || distance > TOLERANCE_DEG) return false;
    this.outside = false;
    return true;
  }
}

export function createWorkspaceAudio({onChange = () => {}, createContext = () => new AudioContext(),
  fetchStream = (url, options) => fetch(url, options)} = {}) {
  const state = {stream:false, cue:false, muted:false, volume:.30, loading:false, error:''};
  const gate = new AngleReturn();
  let context, master, buffer, streamSource, request;
  let streamVersion = 0, cueVersion = 0, disposed = false;
  const tones = new Set();

  function notify() { if (!disposed) onChange({...state}); }

  // Invoked from a switch gesture. Never open the audio device on page load or on a sensor packet.
  function unlock() {
    if (!context) {
      context = createContext();
      master = context.createGain();
      master.gain.value = state.muted ? 0 : state.volume;
      master.connect(context.destination);
    }
    return context.state === 'running' ? Promise.resolve() : context.resume();
  }

  function stopStream() {
    request?.abort();
    request = null;
    if (streamSource) {
      streamSource.stop();
      streamSource.disconnect();
      streamSource = null;
    }
  }

  function stopTones() {
    for (const tone of tones) {
      tone.oscillator.stop();
      tone.oscillator.disconnect();
      tone.envelope.disconnect();
    }
    tones.clear();
  }

  async function syncStream() {
    const version = ++streamVersion;
    stopStream();
    state.loading = state.stream && !state.muted;
    notify();
    if (!state.loading) return;
    try {
      await unlock();
      if (version !== streamVersion) return;
      if (!buffer) {
        request = new AbortController();
        const res = await fetchStream(STREAM_URL, {signal:request.signal});
        if (version !== streamVersion) return;
        if (!res.ok) throw new Error('stream unavailable');
        const encoded = await res.arrayBuffer();
        if (version !== streamVersion) return;
        const decoded = await context.decodeAudioData(encoded);
        if (version !== streamVersion) return;
        buffer = decoded;
        request = null;
      }
      // The asset includes a crossfade at its loop point. Use the decoded
      // buffer's own sample clock so there is no gap caused by JS timers.
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(master);
      try {
        source.start();
      } catch (error) {
        source.disconnect();
        throw error;
      }
      streamSource = source;
    } catch {
      if (version !== streamVersion) return;
      stopStream();
      state.stream = false;
      state.error = '시냇물을 재생할 수 없습니다. 다시 켜 주세요.';
    } finally {
      if (version === streamVersion) {
        state.loading = false;
        notify();
      }
    }
  }

  async function syncCue() {
    const version = ++cueVersion;
    gate.reset();
    stopTones();
    if (!state.cue || state.muted) return;
    try {
      await unlock();
    } catch {
      if (version !== cueVersion) return;
      state.cue = false;
      state.error = '확인음을 켤 수 없습니다. 다시 켜 주세요.';
      notify();
    }
  }

  function chime() {
    if (!context || context.state !== 'running' || tones.size) return;
    const start = context.currentTime;
    for (const [frequency, delay, duration] of [[783.99, 0, .22], [1174.66, .115, .4]]) {
      const at = start + delay;
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      const tone = {oscillator, envelope};
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(.12, at + .008);
      envelope.gain.exponentialRampToValueAtTime(.001, at + duration - .008);
      envelope.gain.linearRampToValueAtTime(0, at + duration);
      oscillator.connect(envelope);
      envelope.connect(master);
      tones.add(tone);
      oscillator.onended = () => {
        if (!tones.delete(tone)) return;
        oscillator.disconnect();
        envelope.disconnect();
      };
      oscillator.start(at);
      oscillator.stop(at + duration);
    }
  }

  return {
    get state() { return {...state}; },
    setStream(value) {
      if (disposed || state.stream === Boolean(value)) return;
      state.stream = Boolean(value);
      state.error = '';
      return syncStream();
    },
    setCue(value) {
      if (disposed || state.cue === Boolean(value)) return;
      state.cue = Boolean(value);
      state.error = '';
      notify();
      return syncCue();
    },
    setMuted(value) {
      if (disposed || state.muted === Boolean(value)) return;
      state.muted = Boolean(value);
      state.error = '';
      if (master) master.gain.value = state.muted ? 0 : state.volume;
      return Promise.all([syncCue(), syncStream()]);
    },
    setVolume(value) {
      if (disposed || !Number.isFinite(value)) return;
      state.volume = Math.min(1, Math.max(0, value));
      if (master && !state.muted) master.gain.value = state.volume;
      notify();
    },
    updateAngle(sample, now) {
      if (!disposed && state.cue && !state.muted && gate.observe(sample, now)) chime();
    },
    resetAngle() { gate.reset(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      streamVersion++;
      cueVersion++;
      gate.reset();
      stopStream();
      stopTones();
      buffer = null;
      master?.disconnect();
      if (context && context.state !== 'closed') context.close().catch(() => {});
    }
  };
}
