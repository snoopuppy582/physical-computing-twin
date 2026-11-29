import assert from 'node:assert/strict';
import test from 'node:test';
import {connectLocalLid, normalizeLid} from '../workspace-lid.mjs';

test('accepts fresh binary switch samples and rejects unknown or stale observations', () => {
  const now = 21000;
  for (const state of ['open', 'closed']) {
    assert.deepEqual(normalizeLid({state, at: now - 100, extra: 'x'}, now), {state, at: now - 100});
  }
  for (const sample of [null, {state: null, at: null}, {state: 'open', at: 0},
    {state: 'open', at: '21000'}, {state: 'closed', at: now - 6001},
    {state: 'open', at: now + 1501}, {state: 'tilted', at: now}]) {
    assert.equal(normalizeLid(sample, now), null);
  }
});

test('polls loopback and clears its state on close', async () => {
  const observation = {state: 'open', at: Date.now()};
  let observed;
  const received = new Promise(resolve => { observed = resolve; });
  const events = [];
  const client = connectLocalLid({onLid: sample => { events.push(sample); observed(sample); },
    fetcher: async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:47831/lid');
      assert.equal(options.credentials, 'omit');
      return {ok: true, json: async () => observation};
    }});
  try { assert.deepEqual(await received, observation); }
  finally { client.close(); client.close(); }
  assert.deepEqual(events, [observation, null]);
});

test('does not deliver an in-flight result after closing', async () => {
  const events = [];
  let respond, signal;
  const client = connectLocalLid({onLid: value => events.push(value), fetcher: (_url, options) => {
    signal = options.signal;
    return new Promise(resolve => { respond = resolve; });
  }});
  client.close();
  assert.equal(signal.aborted, true);
  respond({ok: true, json: async () => ({state: 'open', at: Date.now()})});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, [null]);
});
