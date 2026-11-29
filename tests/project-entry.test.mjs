import assert from 'node:assert/strict';
import test from 'node:test';
import {projectEntryURL} from '../project-entry.mjs';

const site = 'https://example.test/physical-computing-twin/';
const route = suffix => projectEntryURL(site + suffix).slice(site.length);

test('project home and workspace links keep their room and chosen panel', () => {
  assert.equal(route(''), 'twin-control.html?view=workspace#room=moon-2026-proposal');
  assert.equal(route('index.html#room=study-room'), 'twin-control.html?view=workspace#room=study-room');
  assert.equal(route('?view=angle&room=study-room'), 'twin-control.html?view=angle#room=study-room');
  assert.equal(route('?v=0133f20#room=moon-2026-proposal'), 'twin-control.html?view=workspace#room=moon-2026-proposal');
});

test('old root revisions reopen the original assignment', () => {
  assert.equal(route('?v=a2a1558'), 'week02.html');
  assert.equal(route('?v=fbb1317'), 'week03.html');
  assert.equal(route('?v=9cfb0d1'), 'week03.html');
  assert.equal(route('?v=1011-q2'), 'flight.html?v=1011-q2');
});

test('flight sessions keep their MQTT modes and validated broker host', () => {
  assert.equal(route('?v=1011-q2#room=7d26f06316fb&broker=emqx'), 'flight.html?v=1011-q2#room=7d26f06316fb&broker=emqx');
  assert.equal(route('?v=9cfb0d1#room=7d26f06316fb'), 'flight.html?v=9cfb0d1#room=7d26f06316fb&broker=emqx');
  assert.equal(route('index.html#room=202611300001&broker=cloud&host=class.example.emqxsl.com&demo=led&password=example'),
    'flight.html#room=202611300001&broker=cloud&host=class.example.emqxsl.com&demo=led');
  assert.equal(route('?broker=cloud&host=elsewhere.test&token=example'), 'flight.html#room=202611300001&broker=cloud');
});
