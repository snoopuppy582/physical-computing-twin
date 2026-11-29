import test from 'node:test';
import assert from 'node:assert/strict';
import { seatedLeanCue } from '../workspace-seated-lean.mjs';

// Pinhole projection. Baseline eye and backrest depths deliberately differ.
function reading(eyeDepth, chairDepth) {
  const referenceFaceSpan = 0.12;
  return {calibrated: true, fresh: true, referenceFaceSpan,
    faceSpan: referenceFaceSpan * 0.65 / eyeDepth, chairRatio: 0.85 / chairDepth};
}

test('upper-body approach produces a bounded signed cue with a stationary chair', () => {
  assert.ok(seatedLeanCue(reading(0.52, 0.85)) > 0.6);
  assert.ok(seatedLeanCue(reading(0.80, 0.85)) < -0.5);
  assert.equal(seatedLeanCue(reading(0.35, 0.85)), 1);
  assert.equal(seatedLeanCue(reading(1.12, 0.85)), -1);
});

test('a chair rolling in either direction with an upright rider yields zero torso cue', () => {
  for (const translation of [-0.16, -0.10, 0, 0.10, 0.16]) {
    assert.equal(seatedLeanCue(reading(0.65 + translation, 0.85 + translation)), 0);
  }
});

test('a rider leaning independently while rolling still produces the corresponding cue', () => {
  assert.ok(seatedLeanCue(reading(0.65 - 0.06 - 0.13, 0.85 - 0.06)) > 0.6);
  assert.ok(seatedLeanCue(reading(0.65 + 0.06 + 0.16, 0.85 + 0.06)) < -0.5);
});

test('small uncorrelated drift stays neutral and occlusion does not retain a previous lean', () => {
  assert.equal(seatedLeanCue(reading(0.65 / 1.035, 0.85 / 0.975)), 0);
  const leaned = reading(0.50, 0.85);
  assert.ok(seatedLeanCue(leaned) > 0);
  for (const invalid of [null, {...leaned, fresh: false}, {...leaned, calibrated: false},
    {...leaned, chairRatio: NaN}, {...leaned, chairRatio: 0}, {...leaned, faceSpan: 0.005},
    {...leaned, referenceFaceSpan: null}]) assert.equal(seatedLeanCue(invalid), null);
  assert.equal(seatedLeanCue(reading(0.65, 0.85)), 0);
});
