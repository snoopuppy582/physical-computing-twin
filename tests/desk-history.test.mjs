import test from 'node:test';
import assert from 'node:assert/strict';
import {appendDeskCommand, appendDeskSample, deskAngleChart, deskCommandCSV, deskTemperatureChart,
  emptyDeskHistory} from '../desk-history.mjs';

const sample = (now, fields = {}) => ({
  now, simulated:false, threshold:75, cpu:null, gpu:null, duty:null, matched:null, ...fields
});
const collect = (...inputs) => inputs.reduce(appendDeskSample, emptyDeskHistory());

test('no readings means no graph or max value, and zero is a valid reading', () => {
  const empty = collect(sample(0), sample(1000, {cpu:-1, gpu:Infinity, matched:'yes', duty:105}));
  assert.equal(deskTemperatureChart(empty.samples), '');
  assert.equal(empty.cpuMax, null);
  assert.equal(empty.gpuMax, null);
  assert.deepEqual(empty.events, []);
  const live = appendDeskSample(empty, sample(2000, {gpu:0, cpu:'76'}));
  assert.equal(live.cpuMax, null);
  assert.equal(live.gpuMax, 0);
  assert.match(deskTemperatureChart(live.samples), /class="dh-gpu"><path d="M[^"]+"\/><circle/);
});

test('time at or above threshold counts each interval once, independent of fan hysteresis', () => {
  const state = collect(
    sample(0, {cpu:74, gpu:65, duty:35}),
    sample(1000, {cpu:75, gpu:80.1, duty:100}),
    sample(2140, {cpu:81, gpu:76, duty:100}),
    sample(3000, {cpu:74, gpu:73, duty:100}),
    sample(4000, {cpu:72, gpu:67, duty:35})
  );
  assert.equal(state.hotMs, 2000);
  assert.equal(state.cpuMax, 81);
  assert.equal(state.gpuMax, 80.1);
  assert.deepEqual(state.events.map(e => e.type), ['fan', 'cool', 'hot', 'fan']);
  assert.match(state.events[2].text, /GPU 80.1°C/);
});

test('a missing sensor or suspended viewer cannot invent time or a recovering temperature', () => {
  const state = collect(
    sample(0, {cpu:80, gpu:70}),
    sample(1000, {gpu:70}),
    sample(2000, {cpu:80}),
    sample(3000),
    sample(4000, {cpu:95, duty:35}),
    sample(21000, {cpu:91, duty:90}),
    sample(22000, {cpu:88})
  );
  assert.equal(state.hotMs, 1000);
  assert.ok(!state.events.some(event => ['cool', 'fan'].includes(event.type)));
  const chart = deskTemperatureChart(state.samples);
  const path = chart.match(/class="dh-cpu"><path d="([^"]*)"/)[1];
  assert.equal(path.match(/M/g).length, 4);
  assert.equal(path.match(/L/g).length, 1);
});

test('a single fresh sensor keeps the interval valid, with threshold changes applied from their tick', () => {
  const state = collect(
    sample(0, {gpu:77}),
    sample(1000, {gpu:77, threshold:80}),
    sample(2000, {gpu:77, threshold:80}),
    sample(3000, {gpu:77, threshold:76}),
    sample(4000, {gpu:77, threshold:76})
  );
  assert.equal(state.hotMs, 2000);
  assert.deepEqual(state.events.map(event => event.type), ['threshold', 'threshold', 'hot']);
  assert.match(deskTemperatureChart(state.samples), /class="dh-threshold"><path d="M[^"]*H[^"]*V/);
});

test('fan and angle events only appear on changes, including a real zero duty', () => {
  const state = collect(
    sample(0, {matched:false, duty:0}),
    sample(1000, {matched:true, duty:35}),
    sample(2000, {matched:true, duty:35}),
    sample(3000, {matched:false, duty:0}),
    sample(4000)
  );
  assert.deepEqual(state.events.map(e => e.type), ['fan', 'unmatch', 'fan', 'match']);
  assert.match(state.events[0].text, /35% → 0%/);
  assert.equal(deskTemperatureChart(state.samples), '');
});

test('rolling graph and event limits do not reset session peaks or duration', () => {
  const samples = Array.from({length:125}, (_, n) => sample(n * 1000, {cpu:n ? 75 : 90, matched:n % 2 === 0}));
  const state = collect(...samples);
  assert.equal(state.samples.length, 61);
  assert.equal(state.samples[0].now, 64000);
  assert.equal(state.hotMs, 124000);
  assert.equal(state.cpuMax, 90);
  assert.equal(state.events.length, 6);
  assert.equal(state.events[0].at, 124000);
  assert.equal(appendDeskSample(state, sample(124000, {cpu:100})), state);
  assert.equal(appendDeskSample(state, sample(123000, {cpu:100})), state);
});

test('live and simulated temperatures, durations and events stay in separate sessions', () => {
  const live = collect(sample(0, {cpu:95, matched:true}), sample(1000, {cpu:80}));
  const demo = appendDeskSample(live, sample(2000, {simulated:true, gpu:50}));
  assert.deepEqual(demo, collect(sample(2000, {simulated:true, gpu:50})));
  const resumed = appendDeskSample(demo, sample(3000));
  assert.deepEqual(resumed, collect(sample(3000)));
});

const tilt = (now, angleDeg, matched = false, referenceDeg = 10, angleAt = now) =>
  sample(now, {angleDeg, angleAt, matched, referenceDeg});

test('thermal means weight each source timestamp once and never mix the two sensors', () => {
  const history = collect(
    sample(1000, {cpu:80, cpuAt:850, gpu:54, gpuAt:890}),
    sample(2000, {cpu:80, cpuAt:850, gpu:55, gpuAt:1900}),
    sample(3100, {cpu:70, cpuAt:2900, gpu:99, gpuAt:900}),
    sample(4000, {cpu:89, cpuAt:null, gpu:99, gpuAt:7000}),
    sample(13000, {cpu:140, cpuAt:3000})
  );
  assert.equal(history.cpu.mean, 75);
  assert.equal(history.cpu.count, 2);
  assert.equal(history.cpuMax, 80);
  assert.equal(history.gpu.mean, 54.5);
  assert.equal(history.gpu.count, 2);
  assert.equal(history.gpuMax, 55);
  assert.equal(history.samples.at(-1).cpu, null);
});

test('angle is recorded before a reference exists and the first hold is not a return', () => {
  const history = collect(tilt(0, -10, false, null), tilt(1000, 0, false, null),
    tilt(2000, 10), tilt(3000, 10), tilt(4000, 10, true));
  assert.equal(history.samples[0].angleDeg, -10);
  assert.equal(history.samples[1].angleDeg, 0);
  assert.equal(history.samples[0].referenceDeg, null);
  assert.equal(history.angle.count, 5);
  assert.equal(history.angle.returns, 0);
  assert.equal(history.angle.exits, 0);
  assert.match(deskAngleChart(history.samples), /class="dh-referenceDeg"><path d="M[^"]*H[^"]*V/);
});

test('count an excursion only beyond the tolerance and return only after the board confirms', () => {
  const away = collect(
    tilt(0, 10, true), tilt(1000, 13, false), tilt(2000, 13.1), tilt(3000, 16),
    tilt(4000, 10), tilt(5000, 12), tilt(6000, 15), tilt(7000, 10)
  );
  assert.equal(away.angle.exits, 1);
  assert.equal(away.angle.returns, 0);
  const returned = appendDeskSample(away, tilt(8000, 10, true));
  assert.equal(returned.angle.exits, 1);
  assert.equal(returned.angle.returns, 1);
  assert.equal(appendDeskSample(returned, tilt(9000, 10, true)).angle.returns, 1);
});

test('stale or missing angles, new references and pauses never invent a return or exit', () => {
  const history = collect(
    tilt(1000, 17), tilt(2000, 10, true, 10, 1000), tilt(3000, 10, true),
    tilt(4000, 25, false, 20), tilt(5000, 10, true), tilt(6000, null),
    tilt(7000, 20), tilt(11000, 10, true), tilt(12000, -181), tilt(13000, 200),
    tilt(14000, 10, true, 10, 11100), tilt(15000, 25, false, 10, 16100)
  );
  assert.equal(history.angle.count, 6);
  assert.equal(history.angle.returns, 0);
  assert.equal(history.angle.exits, 0);
  assert.equal(history.samples[1].angleDeg, null);
  assert.equal(history.samples[1].matched, null);
  assert.equal(history.samples[1].referenceDeg, null);
  const chart = deskAngleChart(history.samples);
  assert.doesNotMatch(chart, /NaN|Infinity/);
  const path = chart.match(/class="dh-angleDeg"><path d="([^"]*)"/)[1];
  assert.equal(path.match(/M/g).length, 4);
  assert.equal(path.match(/L/g).length, 2);
  assert.equal(deskAngleChart(collect(sample(0), tilt(1000, null)).samples), '');
});

test('signed angles use a circular mean and never draw across the +/-180 wrap', () => {
  const history = collect(tilt(0, 179, true, 180), tilt(1000, -179, true, 180));
  assert.ok(Math.abs(Math.abs(history.angle.mean) - 180) < 1e-9);
  assert.equal(history.angle.exits, 0);
  const chart = deskAngleChart(history.samples);
  assert.doesNotMatch(chart, /NaN|Infinity/);
  assert.match(chart, /class="dh-angleDeg"><path d="M[^"]*M/);
  assert.equal(collect(tilt(0, -90), tilt(1000, 90)).angle.mean, null);
});

test('the graph rolls while the session angle and USB history retain older samples', () => {
  let state = collect(tilt(0, 10, true), tilt(1000, 20));
  const csv = ['at,step,automatic'];
  for (let i = 0; i < 10; i++) {
    const step = i % 2 ? -1 : 1, automatic = i < 7;
    state = appendDeskCommand(state, {step, automatic}, 2000 + i);
    csv.push(`${2000 + i},${step},${automatic}`);
  }
  state = appendDeskSample(state, tilt(65000, 0, false, null));
  assert.equal(state.samples.length, 1);
  assert.equal(state.angle.count, 3);
  assert.ok(Math.abs(state.angle.mean - 10) < 1e-9);
  assert.equal(state.angle.exits, 1);
  assert.equal(state.events.length, 6);
  assert.equal(state.manual, 3);
  assert.equal(state.automatic, 7);
  assert.equal(deskCommandCSV(state), csv.join('\r\n') + '\r\n');
  for (const invalid of [{step:0, automatic:true}, {step:1}, {step:null, automatic:false}, {step:1, automatic:'false'}]) {
    assert.equal(appendDeskCommand(state, invalid, 66000), state);
  }
  const demo = appendDeskSample(state, sample(67000, {simulated:true}));
  assert.equal(appendDeskCommand(demo, {step:1, automatic:true}), demo);
  assert.equal(deskCommandCSV(demo), 'at,step,automatic\r\n');
  assert.equal(demo.angle.count, 0);
  assert.equal(demo.angle.exits, 0);
  assert.equal(demo.automatic, 0);
  assert.equal(demo.manual, 0);
  assert.equal(deskCommandCSV(emptyDeskHistory(false)), 'at,step,automatic\r\n');
});
