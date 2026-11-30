// NTP-style offset with a round-trip bound. Measure repeatedly because the
// helper may join on a different wall clock or a delayed wireless link.
export function makeCameraClock() {
  const pending = new Map();
  let samples = [];
  function prune(now) {
    for (const [id, sent] of pending) if (now - sent > 5000 || now < sent) pending.delete(id);
    samples = samples.filter(sample => now >= sample.at && now - sample.at < 20000);
  }
  return {
    ping(send, now = Date.now()) {
      prune(now);
      const id = crypto.randomUUID();
      pending.set(id, now);
      send({type:'clock-ping', id, t0:now});
    },
    accept({id,t0,t1,t2}, now = Date.now()) {
      prune(now);
      if (!pending.has(id) || pending.get(id) !== t0) return false;
      pending.delete(id);
      if (![t1,t2].every(Number.isFinite) || t2 < t1 || now < t0) return false;
      const delay = now - t0 - (t2 - t1);
      if (delay < -2 || delay > 1500) return false;
      samples.push({offset: ((t1-t0) + (t2-now)) / 2, error: Math.max(1, delay/2+1), at:now});
      return true;
    },
    map(remoteTime, now = Date.now()) {
      prune(now);
      if (!Number.isFinite(remoteTime) || !samples.length) return null;
      const best = samples.reduce((a,b) => a.error < b.error ? a : b);
      const captureAt = remoteTime - best.offset;
      if (captureAt > now + best.error + 2 || now - captureAt > 1500) return null;
      return {captureAt:Math.min(captureAt,now), uncertaintyMs:best.error};
    },
    reset() {pending.clear(); samples = [];}
  };
}
