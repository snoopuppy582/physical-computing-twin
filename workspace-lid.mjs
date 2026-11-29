const LID_URL = 'http://127.0.0.1:47831/lid';
const FRESH_MS = 6000;

export function normalizeLid(sample, now = Date.now()) {
  if (!sample || !['open', 'closed'].includes(sample.state) ||
      !Number.isSafeInteger(sample.at) || sample.at <= 0 ||
      now - sample.at > FRESH_MS || sample.at > now + 1500) return null;
  return {state: sample.state, at: sample.at};
}

// The caller starts this from the user's local-device connection button.
export function connectLocalLid({onLid, fetcher = globalThis.fetch}) {
  let closed = false, first = true, timer, request;

  async function poll() {
    request = new AbortController();
    const timeout = setTimeout(() => request.abort(), first ? 60000 : 3500);
    first = false;
    let sample = null;
    try {
      const response = await fetcher(LID_URL, {credentials: 'omit', cache: 'no-store', signal: request.signal});
      if (response.ok) sample = normalizeLid(await response.json());
    } catch {
      // The local bridge can disconnect while the laptop sleeps.
    } finally {
      clearTimeout(timeout);
    }
    if (!closed) {
      onLid(sample);
      if (!closed) timer = setTimeout(poll, 850);
    }
  }

  poll();
  return {close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    request.abort();
    onLid(null);
  }};
}
