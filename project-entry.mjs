import {pageURL, roomFromURL} from './cooler-core.mjs?v=desk-places';
import {normalizeRoom as flightRoom} from './flight-core.mjs?v=1011-q2';
import {viewerSession} from './flight-mqtt.mjs?v=1130-led';

const archivedAssignments = new Map([
  ['7dbea86', 'week02.html'], ['04bf2cd', 'week02.html'], ['a2a1558', 'week02.html'],
  ['fbb1317', 'week03.html'], ['9cfb0d1', 'week03.html']
]);
const views = new Set(['workspace', 'angle', 'cooling', 'history']);
const flightRevisions = new Set(['7837f16', '1db9b8a', 'ecbaa2c', '3080e7d', 'a83a2c2']);

/** Past LMS links used the site root for several different assignments. */
export function projectEntryURL(href) {
  const source = new URL(href);
  const params = new URLSearchParams(source.hash.slice(1));
  for (const key of ['room', 'broker', 'host', 'demo']) {
    if (!params.has(key) && source.searchParams.has(key)) params.set(key, source.searchParams.get(key));
  }
  const view = source.searchParams.get('view');
  const room = params.get('room');
  const version = source.searchParams.get('v');
  const flightLink = flightRoom(room) || ['emqx', 'cloud'].includes(params.get('broker')) || params.get('demo') === 'led';
  if (views.has(view) || source.searchParams.get('mode') === 'demo') {
    const desk = new URL(pageURL(href, 'cooler.html', roomFromURL(href)));
    if (views.has(view)) desk.searchParams.set('view', view);
    if (source.searchParams.get('mode') === 'demo') desk.searchParams.set('mode', 'demo');
    return desk.href;
  }
  if (room && !flightLink) return pageURL(href, 'cooler.html', roomFromURL(href));
  if (!flightLink && archivedAssignments.has(version)) return new URL(archivedAssignments.get(version), href).href;
  if (!flightLink && !flightRevisions.has(version) && !/^(?:1011|1130)-[\w-]+$/.test(version ?? '')) {
    return pageURL(href, 'cooler.html', roomFromURL(href));
  }

  const url = new URL('flight.html', href);
  const session = viewerSession(params.toString());
  const target = new URLSearchParams();
  if (session.room) target.set('room', session.room);
  if (flightLink) target.set('broker', session.broker);
  if (session.host) target.set('host', session.host);
  if (params.get('demo') === 'led' && session.broker === 'cloud') target.set('demo', 'led');
  if (version && /^(?:[\da-f]{7}|\d{4}-[\w-]{1,12})$/i.test(version)) url.searchParams.set('v', version);
  url.hash = target.toString();
  return url.href;
}
