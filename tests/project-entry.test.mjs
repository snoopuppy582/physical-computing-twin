import assert from 'node:assert/strict';
import test from 'node:test';
import {projectEntryURL} from '../project-entry.mjs';

const site = 'https://example.test/physical-computing-twin/';
const route = suffix => projectEntryURL(site + suffix).slice(site.length);

test('home opens the twin viewer; explicit control links keep their room and selected tab', () => {
  assert.equal(route(''), 'cooler.html#room=moon-2026-proposal');
  assert.equal(route('?v=dc55dd0'), 'cooler.html#room=moon-2026-proposal');
  assert.equal(route('index.html#room=study-room'), 'cooler.html#room=study-room');
  for (const view of ['workspace', 'angle', 'cooling', 'history']) {
    assert.equal(route('?view=' + view + '&room=study-room'), 'cooler.html?view=' + view + '#room=study-room');
  }
  assert.equal(route('?mode=demo&view=history&place=home#room=study-room'),
    'cooler.html?place=home&view=history&mode=demo#room=study-room');
  assert.equal(route('?v=0133f20#room=moon-2026-proposal'), 'cooler.html#room=moon-2026-proposal');
});

test('old root revisions reopen the original assignment', () => {
  assert.equal(route('?v=a2a1558'), 'week02.html');
  assert.equal(route('?v=fbb1317'), 'week03.html');
  assert.equal(route('?v=9cfb0d1'), 'week03.html');
  assert.equal(route('?v=1011-q2'), 'flight.html?v=1011-q2');
  assert.equal(route('?v=1db9b8a'), 'flight.html?v=1db9b8a');
});

test('only the desk and its controls receive the selected capture location', () => {
  assert.equal(route('?place=away#room=study-room'), 'cooler.html?place=away#room=study-room');
  const control = new URL(route('?view=workspace&place=away#room=study-room'), 'https://desk.test/');
  assert.equal(control.pathname, '/cooler.html');
  assert.equal(control.searchParams.get('place'), 'away');
  assert.equal(control.searchParams.get('view'), 'workspace');
  assert.equal(route('?place=elsewhere#room=study-room'), 'cooler.html#room=study-room');
  assert.equal(route('?v=fbb1317&place=away'), 'week03.html');
});

test('flight sessions keep their MQTT modes and validated broker host', () => {
  assert.equal(route('?v=1011-q2#room=7d26f06316fb&broker=emqx'), 'flight.html?v=1011-q2#room=7d26f06316fb&broker=emqx');
  assert.equal(route('?v=9cfb0d1#room=7d26f06316fb'), 'flight.html?v=9cfb0d1#room=7d26f06316fb&broker=emqx');
  assert.equal(route('index.html#room=202611300001&broker=cloud&host=class.example.emqxsl.com&demo=led&password=example'),
    'flight.html#room=202611300001&broker=cloud&host=class.example.emqxsl.com&demo=led');
  assert.equal(route('?broker=cloud&host=elsewhere.test&token=example'), 'flight.html#room=202611300001&broker=cloud');
});
