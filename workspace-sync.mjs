import {normalizeRoom} from './cooler-core.mjs';

// The two pages share derived state in this browser only. No broker, camera
// stream, storage, or network connection is involved in this channel.
const HEARTBEAT_MS = 2000;
const LEASE_MS = 8000;
const defaultTtl = {pose: 3000, angle: 6000, thermal: 6000};
const validGroup = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);

// A BroadcastChannel delivers each message to every *other* port, even in
// the sending tab. All publishers in that tab only listen for replay requests.
const publisherPorts = new Map();
function openPublisherPort(name) {
  let entry = publisherPorts.get(name);
  if (!entry) {
    const channel = new BroadcastChannel(name);
    const subscribers = new Set();
    channel.onmessage = event => {
      if (event.data?.type !== 'read') return;
      for (const port of subscribers) port.onmessage?.(event);
    };
    entry = {channel, subscribers};
    publisherPorts.set(name, entry);
  }
  const port = {
    onmessage: null,
    postMessage(message) { entry.channel.postMessage(message); },
    close() {
      if (!entry.subscribers.delete(port) || entry.subscribers.size) return;
      entry.channel.close();
      publisherPorts.delete(name);
    }
  };
  entry.subscribers.add(port);
  return port;
}

function makeEndpoint(room, options, handlers) {
  if (!normalizeRoom(room)) throw new TypeError('Invalid workspace room');
  const now = options.now ?? Date.now;
  const lifecycle = options.lifecycle ?? globalThis;
  const open = options.openChannel ?? (name => new BroadcastChannel(name));
  const schedule = options.setInterval ?? globalThis.setInterval.bind(globalThis);
  const cancel = options.clearInterval ?? globalThis.clearInterval.bind(globalThis);
  let channel, timer, closed = false;

  function post(message) {
    channel?.postMessage({...message, sentAt: now()});
  }
  function start() {
    if (channel || closed) return;
    try { channel = open('physical-computing-twin.workspace.v1.' + room); }
    catch { return; }  // Storage partition / browser policy may block this API.
    channel.onmessage = event => {
      const data = event.data;
      if (data && Number.isFinite(data.sentAt) && Math.abs(now() - data.sentAt) <= LEASE_MS) {
        handlers.receive(data, post);
      }
    };
    timer = schedule(() => handlers.tick(post), handlers.interval);
    handlers.started?.(post);
  }
  function stop() {
    if (!channel) return;
    handlers.stopping(post);
    cancel(timer);
    channel.onmessage = null;
    channel.close();
    channel = null;
  }
  function restore(event) { if (event.persisted) start(); }
  lifecycle.addEventListener?.('pagehide', stop);
  lifecycle.addEventListener?.('pageshow', restore);
  start();
  return {
    post,
    get available() { return Boolean(channel); },
    close() {
      if (closed) return;
      closed = true;
      lifecycle.removeEventListener?.('pagehide', stop);
      lifecycle.removeEventListener?.('pageshow', restore);
      stop();
    }
  };
}

/** Publish full replacements for one domain (such as pose, angle, or sound). */
export function createWorkspaceSender(room, group, options = {}) {
  if (!validGroup(group)) throw new TypeError('Invalid workspace group');
  const peer = globalThis.crypto.randomUUID();
  const now = options.now ?? Date.now;
  let seq = 0, snapshot = null;
  const endpoint = makeEndpoint(room, {...options, openChannel:options.openChannel ?? openPublisherPort}, {
    interval: HEARTBEAT_MS,
    receive(message, post) {
      if (snapshot && message.type === 'read' && (!message.to || message.to === peer)) post(snapshot);
    },
    tick(post) {
      if (snapshot) post({type:'pulse', group, peer, seq});
    },
    stopping(post) {
      if (snapshot) post({type:'leave', group, peer});
      snapshot = null;
    }
  });

  function publish(state, {ttlMs = defaultTtl[group] ?? 0} = {}) {
    if (!endpoint.available) return;
    if (!Number.isFinite(ttlMs) || ttlMs < 0) throw new TypeError('Invalid workspace snapshot TTL');
    // Snapshot on publish so a late viewer cannot see an object subsequently
    // mutated in place by a camera/pose loop without a new measurement.
    snapshot = {type:'state', group, peer, seq: ++seq, updatedAt: now(), ttlMs,
      state: state == null ? null : structuredClone(state)};
    endpoint.post(snapshot);
  }
  return {
    publish,
    clear() { publish(null, {ttlMs:0}); },
    close: endpoint.close,
    get available() { return endpoint.available; }
  };
}

/** The newest explicit update owns a group; refreshing its lease or replaying
 * it to a newly opened viewer never advances its measurement timestamp. */
export function createWorkspaceReceiver(room, onChange, options = {}) {
  const now = options.now ?? Date.now;
  const groups = new Map();
  const shown = new Map();

  function display(group) {
    const peers = groups.get(group);
    let owner = null;
    for (const candidate of peers?.values() ?? []) {
      if (!owner || candidate.updatedAt > owner.updatedAt ||
          (candidate.updatedAt === owner.updatedAt && candidate.peer > owner.peer)) owner = candidate;
    }
    const previous = shown.get(group);
    if (!owner) {
      if (previous) onChange(group, null, {connected:false, stale:true, updatedAt:null, receivedAt:now()});
      shown.delete(group);
      groups.delete(group);
      return;
    }
    const stale = owner.ttlMs > 0 && now() - owner.updatedAt >= owner.ttlMs;
    if (previous?.owner === owner && previous.stale === stale) return;
    shown.set(group, {owner, stale});
    onChange(group, stale ? null : owner.state, {
      connected:true, stale, updatedAt:owner.updatedAt, receivedAt:owner.receivedAt
    });
  }

  const endpoint = makeEndpoint(room, options, {
    interval: 500,
    started(post) { post({type:'read'}); },
    receive(message, post) {
      const {type, group, peer, seq} = message;
      if (!validGroup(group) || typeof peer !== 'string' || peer.length > 80) return;
      const peers = groups.get(group);
      const known = peers?.get(peer);
      if (type === 'leave') {
        if (peers?.delete(peer)) display(group);
        return;
      }
      if (!Number.isSafeInteger(seq) || seq < 1) return;
      if (type === 'pulse') {
        if (!known || known.seq < seq) post({type:'read', to:peer});
        else if (known.seq === seq) known.heardAt = now();
        return;
      }
      if (type !== 'state' || !Number.isFinite(message.updatedAt) ||
          !Number.isFinite(message.ttlMs) || message.ttlMs < 0 || message.updatedAt > now() + 1500) return;
      if (known && seq <= known.seq) {
        if (seq === known.seq) known.heardAt = now();
        return;
      }
      const current = peers ?? new Map();
      if (!peers) groups.set(group, current);
      current.set(peer, {...message, receivedAt:now(), heardAt:now()});
      display(group);
    },
    tick() {
      for (const [group, peers] of groups) {
        for (const [peer, value] of peers) {
          if (now() - value.heardAt >= LEASE_MS) peers.delete(peer);
        }
        display(group);
      }
    },
    stopping() {
      groups.clear();
      for (const group of shown.keys()) display(group);
    }
  });
  return {close:endpoint.close, get available() {return endpoint.available;}};
}
