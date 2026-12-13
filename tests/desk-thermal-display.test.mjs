import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeskDevice} from '../workspace-desk-device.mjs';

test('MSI temperature screen uses fresh values, honours GPU heat and only redraws changes', t => {
  const labels = [];
  const ctx = {
    fillRect() {},
    createLinearGradient: () => ({addColorStop() {}}),
    fillText(text) { labels.push([text, this.fillStyle]); }
  };
  const old = globalThis.document;
  globalThis.document = {createElement: () => ({getContext: () => ctx})};
  t.after(() => {
    if (old === undefined) delete globalThis.document;
    else globalThis.document = old;
  });
  const device = createDeskDevice();
  const panel = device.hinge.getObjectByName('v10-thermal-display');
  assert.ok(panel);
  const update = input => {
    labels.length = 0;
    const changed = device.setTemperatures(input);
    return {changed, values: labels.map(([v]) => v), accent:labels[0]?.[1]};
  };
  const sample = {cpu:62,gpu:53,threshold:75};
  const cool = update(sample);
  assert.ok(cool.values.includes('62') && cool.values.includes('53°C'));
  assert.equal(update(sample).changed, false);
  const hot = update({...sample,gpu:75});
  assert.notEqual(hot.accent,cool.accent);
  assert.equal(update({...sample,cpu:101}).accent, hot.accent);
  const lost = update({cpu:null,gpu:null,threshold:75});
  assert.ok(lost.values.includes('—'));
  assert.notEqual(lost.accent,hot.accent);
  assert.equal(device.fanDuty,0);
  device.dispose();
  assert.equal(panel.parent,null);
  assert.equal(update(sample).changed,false);
});
