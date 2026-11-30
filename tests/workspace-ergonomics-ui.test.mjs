import test from 'node:test';
import assert from 'node:assert/strict';
import {ergonomicReadings} from '../workspace-ergonomics-ui.mjs';

const now = 50000;
const scene = {mode:'home', sceneEpoch:'session-one'};
const neckOnly = {...scene, at:now, quality:'tracking', posture:'forward', torsoQuality:'no-pose'};
const right = {...scene, observedAt:now, wristHand:'right', wristAlignment:'aligned'};

test('neck, back and selected wrist can be observed independently', () => {
  const values = ergonomicReadings({...scene, side:neckOnly, metrics:right, hand:'right'}, now);
  assert.equal(values.neck[0], 'forward');
  assert.equal(values.back[0], 'unseen');
  assert.equal(values.wrist[0], 'aligned');
  const noNeck = {...neckOnly, quality:'acquiring', torsoQuality:'tracking', torsoPosture:'back'};
  const changed = ergonomicReadings({...scene, side:noNeck, metrics:right, hand:'left'}, now);
  assert.equal(changed.neck[0], 'acquiring');
  assert.equal(changed.back[0], 'back');
  assert.equal(changed.wrist[0], 'unseen');
});

test('old, mismatched and unmapped sessions never produce an observation', () => {
  for (const context of [{mode:'away', sceneEpoch:'session-one'}, {...scene,sceneEpoch:'session-two'}, {}]) {
    const values = ergonomicReadings({...context, side:neckOnly, metrics:right, hand:'right'}, now);
    assert.deepEqual(Object.values(values).map(v => v[0]), ['waiting', 'waiting', 'waiting']);
  }
  const current = {...scene, side:neckOnly, metrics:right, hand:'right'};
  const afterWrist = ergonomicReadings(current, now + 2500);
  assert.equal(afterWrist.neck[0], 'forward');
  assert.equal(afterWrist.wrist[0], 'waiting');
  const afterSide = ergonomicReadings(current, now + 3500);
  assert.equal(afterSide.neck[0], 'waiting');
});

test('missing hand points or region-specific status cannot be replaced with another signal', () => {
  const values = ergonomicReadings({...scene, side:{...neckOnly,torsoPosture:'baseline'},
    metrics:{...right,wristAlignment:null,lateral:0,height:0}, hand:'right'}, now);
  assert.equal(values.back[0], 'unseen');
  assert.equal(values.wrist[0], 'unseen');
  const empty = ergonomicReadings(null, now);
  assert.equal(empty.neck[0], 'waiting');
});
