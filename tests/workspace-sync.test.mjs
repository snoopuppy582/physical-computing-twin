import assert from 'node:assert/strict';
import test from 'node:test';
import {createWorkspaceReceiver, createWorkspaceSender} from '../workspace-sync.mjs';

// Every tab has its own page lifecycle and channel objects. A channel never
// delivers its own posts, and delivery is queued like browser message events.
function browser() {
  let now = 1_800_000_000_000;
  const channels = new Set();
  const delivery = [];
  const intervals = new Set();

  function flush() {
    while (delivery.length) delivery.shift()();
  }
  function advance(ms) {
    const end = now + ms;
    while (intervals.size) {
      const next = Math.min(...Array.from(intervals, timer => timer.at));
      if (next > end) break;
      now = next;
      for (const timer of [...intervals]) {
        if (timer.at !== next) continue;
        timer.at += timer.period;
        timer.fn();
        flush();
      }
    }
    now = end;
    flush();
  }
  function tab() {
    const lifecycle = new EventTarget();
    const instance = {online: true};
    function openChannel(name) {
      const channel = new EventTarget();
      Object.assign(channel, {
        name, instance,
        postMessage(message) {
          if (!instance.online) return;
          for (const peer of channels) {
            if (peer === channel || peer.name !== name || !peer.instance.online) continue;
            const data = structuredClone(message);
            delivery.push(() => {
              if (!channels.has(peer) || !peer.instance.online) return;
              const event = new MessageEvent('message', {data});
              peer.dispatchEvent(event);
              peer.onmessage?.(event);
            });
          }
        },
        close() {channels.delete(channel);}
      });
      channels.add(channel);
      return channel;
    }
    function page(type) {
      const event = new Event(type);
      Object.defineProperty(event, 'persisted', {value: true});
      lifecycle.dispatchEvent(event);
      flush();
    }
    Object.assign(instance, {
      page,
      options: {
        now: () => now, lifecycle, openChannel,
        setInterval(fn, period) {
          const timer = {fn, period, at: now + period};
          intervals.add(timer);
          return timer;
        },
        clearInterval(timer) {intervals.delete(timer);}
      }
    });
    return instance;
  }
  function view(room, instance = tab()) {
    const groups = new Map();
    const api = createWorkspaceReceiver(room, (group, state, meta) => {
      groups.set(group, {state, meta});
    }, instance.options);
    flush();
    return {groups, api, tab: instance};
  }
  function sender(room, group, instance = tab()) {
    const api = createWorkspaceSender(room, group, instance.options);
    flush();
    return api;
  }
  return {advance, flush, now: () => now, sender, tab, view};
}

test('publishers reuse one port per room and can close independently before a replay', t => {
  const b = browser(), panel = b.tab();
  const {openChannel, ...options} = panel.options;
  let opened = 0;
  t.mock.method(globalThis,'BroadcastChannel', function(name) {
    opened++;
    return openChannel(name);
  });
  const pose = createWorkspaceSender('port-test','pose',options);
  const angle = createWorkspaceSender('port-test','angle',options);
  const other = createWorkspaceSender('different-room','pose',options);
  assert.equal(opened,2);
  pose.publish({x:7});
  angle.publish({degrees:45});
  other.publish({x:100});
  angle.close();
  const viewer = b.view('port-test');
  assert.deepEqual(viewer.groups.get('pose').state,{x:7});
  assert.equal(viewer.groups.has('angle'),false);
  pose.close();
  other.close();
  b.flush();
  viewer.api.close();
  const reopened = createWorkspaceSender('port-test','pose',options);
  assert.equal(opened,3);
  reopened.close();
});

test('a late viewer receives the current snapshot with its original measurement time', () => {
  const b = browser(), source = b.sender('room-a', 'angle');
  const measured = b.now(), reading = {angleDeg: 15, at: measured};
  source.publish(reading);
  b.advance(4500);
  const {groups} = b.view('room-a');
  assert.deepEqual(groups.get('angle').state, reading);
  assert.equal(groups.get('angle').meta.updatedAt, measured);
  assert.equal(groups.get('angle').meta.connected, true);
  b.advance(5000);
  assert.equal(groups.get('angle').state, null);
  assert.equal(groups.get('angle').meta.stale, true);
  assert.equal(groups.get('angle').meta.connected, true);
  const late = b.view('room-a');
  assert.equal(late.groups.get('angle').state, null);
  assert.equal(late.groups.get('angle').meta.stale, true);
});

test('a new viewer cannot inherit unpublished mutations of reused camera landmarks', () => {
  const b = browser(), camera = b.sender('room-a', 'pose');
  const frame = {landmarks: [{x: .2, y: .3, z: -.4}]};
  camera.publish(frame);
  frame.landmarks[0].x = .9;
  const v = b.view('room-a');
  assert.equal(v.groups.get('pose').state.landmarks[0].x, .2);
  camera.publish(frame);
  b.flush();
  assert.equal(v.groups.get('pose').state.landmarks[0].x, .9);
});

test('room and sensor group isolations hold while a publisher clears a stopped input', () => {
  const b = browser();
  const camera = b.sender('room-a', 'vision'), temps = b.sender('room-a', 'thermal');
  const otherRoom = b.sender('room-b', 'vision');
  const a = b.view('room-a'), other = b.view('room-b');
  camera.publish({camera: true});
  temps.publish({cpu: 70});
  otherRoom.publish({camera: false});
  b.flush();
  assert.deepEqual(a.groups.get('vision').state, {camera:true});
  assert.deepEqual(a.groups.get('thermal').state, {cpu:70});
  assert.deepEqual(other.groups.get('vision').state, {camera:false});
  assert.equal(other.groups.get('thermal')?.state ?? null, null);
  camera.clear();
  b.flush();
  assert.equal(a.groups.get('vision').state, null);
  assert.equal(a.groups.get('thermal').state.cpu, 70);
  assert.equal(b.view('room-a').groups.get('vision')?.state ?? null, null);
});

test('control tabs use the most recent actual publication, never an older heartbeat', () => {
  const b = browser();
  const a = b.sender('room-a', 'angle'), c = b.sender('room-a', 'angle');
  const v = b.view('room-a');
  a.publish({angleDeg: 8});
  b.advance(101);
  c.publish({angleDeg: 20});
  b.advance(4100);
  assert.equal(v.groups.get('angle').state.angleDeg, 20);
  assert.equal(b.view('room-a').groups.get('angle').state.angleDeg, 20);
  a.publish({angleDeg: 35});
  b.flush();
  assert.equal(v.groups.get('angle').state.angleDeg, 35);
  a.close();
  b.flush();
  assert.notEqual(v.groups.get('angle')?.state?.angleDeg, 35);
  c.close();
  b.flush();
  assert.equal(v.groups.get('angle').state, null);
});

test('a silently closed controller expires without requiring another published sample', () => {
  const b = browser(), tab = b.tab();
  const source = b.sender('room-a', 'angle', tab), v = b.view('room-a');
  source.publish({angleDeg: -3});
  b.flush();
  assert.equal(v.groups.get('angle').state.angleDeg, -3);
  tab.online = false;
  b.advance(12500);
  const {state, meta} = v.groups.get('angle');
  assert.equal(state, null);
  assert.equal(meta.connected, false);
});

test('a recent settings change survives measurement expiry without refreshing the pose', () => {
  const b = browser();
  const pose = b.sender('room-a', 'pose'), settings = b.sender('room-a', 'audio');
  const v = b.view('room-a');
  pose.publish({frame: 1});
  settings.publish({muted: true});
  b.advance(4500);
  assert.equal(v.groups.get('pose').state, null);
  assert.equal(v.groups.get('pose').meta.stale, true);
  assert.equal(v.groups.get('audio').state.muted, true);
  settings.publish({muted: false});
  b.flush();
  assert.equal(v.groups.get('pose').state, null);
  pose.publish({frame: 2});
  b.flush();
  assert.deepEqual(v.groups.get('pose').state, {frame: 2});
});

test('a bfcache-restored viewer requests state again; a restored source waits for new inputs', () => {
  const b = browser(), tab = b.tab();
  const source = b.sender('room-a', 'vision', tab), v = b.view('room-a');
  source.publish({frame: 1});
  b.flush();
  v.tab.page('pagehide');
  source.publish({frame: 2});
  b.advance(50);
  v.tab.page('pageshow');
  assert.equal(v.groups.get('vision').state.frame, 2);
  tab.page('pagehide');
  assert.equal(v.groups.get('vision').state, null);
  tab.page('pageshow');
  assert.equal(v.groups.get('vision').state, null);
  source.publish({frame: 3});
  b.flush();
  assert.equal(v.groups.get('vision').state.frame, 3);
  source.close();
  v.api.close();
});
