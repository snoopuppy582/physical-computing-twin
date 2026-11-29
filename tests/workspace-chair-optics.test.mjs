import test from 'node:test';
import assert from 'node:assert/strict';
import {ChairOptics} from '../workspace-chair-optics.mjs';

const width = 320, height = 180;
const cx = 95, cy = 94, w = 64, h = 48;
const roi = {x: (cx - w/2) / width, y: (cy - h/2) / height, w: w / width, h: h / height};

// An asymmetric, band-limited wood-grain-like panel on a static background.
// Person and chair move independently; invalidate the selection if it is hidden.
function texture(seed) {
  let state = seed;
  const random = () => ((state = (Math.imul(state,1664525) + 1013904223) >>> 0) / 4294967296);
  const nodes = Array.from({length: 32*28}, () => random() * 210 + 15);
  return (x,y) => {
    const u = x / 3 + 3, v = y / 3 + 3;
    const i = Math.floor(u), j = Math.floor(v), fx = u-i, fy = v-j;
    return (1-fy) * ((1-fx)*nodes[j*32+i] + fx*nodes[j*32+i+1]) +
      fy * ((1-fx)*nodes[(j+1)*32+i] + fx*nodes[(j+1)*32+i+1]);
  };
}
const chair = texture(17), unrelated = texture(12345);
function frame({scale = 1, dx = 0, dy = 0, person = 0, surface = chair} = {}) {
  const data = new Uint8Array(width*height);
  data.fill(43);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x-cx-dx)/scale + w/2, v = (y-cy-dy)/scale + h/2;
    if (u >= 0 && u < w && v >= 0 && v < h) data[y*width+x] = Math.round(surface(u,v));
    if (Math.hypot(x-220, y-80) < 30+person) data[y*width+x] = 173;
  }
  return {width, height, data};
}

test('chair enlargement, reduction and pure image translation give the correct relative scale', () => {
  for (const [scale, dx, dy] of [[1.18,5,3], [.85,-4,2], [1,7,-6]]) {
    const track = new ChairOptics();
    assert.equal(track.select(frame(), roi), true);
    const result = track.track(frame({scale,dx,dy}));
    assert.ok(Number.isFinite(result.ratio), JSON.stringify(result));
    assert.ok(Math.abs(result.ratio-scale) < .025, JSON.stringify(result));
    assert.ok(Math.abs(result.center.x*width-cx-dx) < 1.5);
    assert.ok(Math.abs(result.center.y*height-cy-dy) < 1.5);
    assert.ok(result.points.length >= 4);
  }
});

test('moving the person outside the selected chair leaves the depth unchanged', () => {
  const track = new ChairOptics();
  assert.equal(track.select(frame(), roi), true);
  const result = track.track(frame({person: 36}));
  assert.ok(Math.abs(result.ratio-1) < .012);
  assert.ok(result.quality > .6);
});

test('occlusion, wrong surface and featureless patches cannot invent chair movement', () => {
  const track = new ChairOptics();
  assert.equal(track.track(frame()).reason, 'unselected');
  assert.equal(track.select(frame({surface: () => 60}), roi), false);
  assert.equal(track.select(frame(), roi, () => true), false);
  assert.equal(track.select(frame(), roi), true);
  assert.equal(track.track(frame(), () => true).ratio, null);
  assert.equal(track.track(frame({surface: () => 60})).ratio, null);
  assert.equal(track.track(frame({surface: unrelated})).ratio, null);
  assert.equal(track.track({width: 80, height: 80, data: new Uint8Array(6400)}).reason, 'size-changed');
  assert.ok(Math.abs(track.track(frame({scale: 1.1})).ratio-1.1) < .025);
});
