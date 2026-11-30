import test from 'node:test';
import assert from 'node:assert/strict';
import { armDirections } from '../workspace-arm-retarget.mjs';

const point = (x, y, visibility = .95) => ({x, y, visibility});

function pose(leftUp, rightUp) {
  const landmarks = [];
  for (const [side, x, up] of [[0, .62, leftUp], [1, .38, rightUp]]) {
    landmarks[11 + side] = point(x, .5);
    landmarks[13 + side] = point(x, up ? .33 : .68);
    landmarks[15 + side] = point(x, up ? .16 : .86);
  }
  return {landmarks, worldLandmarks: [], aspect: 4/3};
}

const arm = (frame, side) => armDirections(frame, side, .29, .26, .35);

test('both arms track vertical motion independently using visible 2D joints alone', () => {
  for (const leftUp of [true, false]) for (const rightUp of [true, false]) {
    const frame = pose(leftUp, rightUp);
    for (const [side, up] of [[0, leftUp], [1, rightUp]]) {
      const {upper, forearm} = arm(frame, side);
      assert.ok(upper.y * (up ? 1 : -1) > .99);
      assert.ok(forearm.y * (up ? 1 : -1) > .99);
    }
  }
});

test('unreliable depth cannot overturn an elbow visibly traveling upwards', () => {
  const frame = pose(true, true);
  frame.worldLandmarks[11] = {x: .2, y: 0, z: 0};
  frame.worldLandmarks[13] = {x: .2, y: .015, z: -.29};
  assert.ok(arm(frame, 0).upper.y > .45);
});

test('a visible shoulder and wrist constrain a hidden elbow; a missing wrist cannot', () => {
  const frame = pose(true, true);
  frame.landmarks[13].visibility = .1;
  const {upper, forearm} = arm(frame, 0);
  assert.ok(upper.y * .29 + forearm.y * .26 > .32);
  frame.landmarks[15].y = -.01;
  assert.equal(arm(frame, 0).forearm, null);
  assert.ok(arm(frame, 1).forearm.y > .99);
});

test('right wrist provenance follows the vector used for the forearm', () => {
  const frame=pose(false,true);
  assert.equal(arm(frame,1).wristInput,'front');
  frame.landmarks[14]=null;
  assert.equal(arm(frame,1).elbowEstimated,true);
  frame.landmarks[16]=null;
  assert.equal(arm(frame,1).wristInput,null);
});
