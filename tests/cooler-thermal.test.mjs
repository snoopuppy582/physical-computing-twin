import assert from 'node:assert/strict';
import {test} from 'node:test';
import {automaticDuty, liveTemperatures, SAMPLE_FRESH_MS, validThreshold} from '../cooler-thermal.mjs';

const now = 100000;

test('display only fresh numeric samples, independently for CPU and GPU', () => {
  const values = {cpuC: 85, cpuAt: now, gpuC: 42, gpuAt: now - SAMPLE_FRESH_MS - 1};
  assert.deepEqual(liveTemperatures(values, now), {cpu: 85, gpu: null, lastAt: now});
  assert.deepEqual(liveTemperatures(values, now + SAMPLE_FRESH_MS + 1), {cpu: null, gpu: null, lastAt: 0});
  assert.deepEqual(liveTemperatures(null, now), {cpu: null, gpu: null, lastAt: 0});
  for (const cpuC of [null, '0', NaN, Infinity, -1, 300]) {
    assert.equal(liveTemperatures({...values, cpuC}, now).cpu, null);
  }
  for (const cpuAt of [null, now + 60000, '1234', now - 10000]) {
    assert.equal(liveTemperatures({...values, cpuAt}, now).cpu, null);
  }
});

test('hotter available sensor raises the output; lowering takes a three-degree margin', () => {
  const duty = (cpu, gpu, previous = null) => automaticDuty({cpu, gpu}, 75, previous);
  assert.equal(duty(74, 70), 35);
  assert.equal(duty(70, 75, 35), 100);
  assert.equal(duty(73, 70, 100), 100);
  assert.equal(duty(72, null, 100), 35);
  assert.equal(duty(null, 76, 35), 100);
  assert.equal(duty(null, null, 100), null);
  assert.equal(automaticDuty({cpu: 80, gpu: 61}, 90, 100), 35);
  assert.equal(automaticDuty({cpu: 70, gpu: 61}, 65, 35), 100);
});

test('stored thresholds must be whole degrees in the slider range', () => {
  for (const t of [40, 75, 95]) assert.equal(validThreshold(t), true);
  for (const t of [0, 39, 96, NaN, 60.5]) assert.equal(validThreshold(t), false);
});
