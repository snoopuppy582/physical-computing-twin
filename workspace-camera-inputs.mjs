import {createFusionClient} from './workspace-multiview-client.mjs';
import {mountAuxCamera} from './workspace-side-host.mjs?v=ergonomics1';
import {pageURL} from './cooler-core.mjs';

const slots = ['front', 'side', 'oblique'];
const names = {front:'정면', side:'측면', oblique:'사선'};
const validMode = value => value === 'home' || value === 'away';
const empty = mode => ({mode, observed:0, slots:[], localized:0, coverage:0, paired:0, joints:[], updatedAt:null});

export function mountCameraInputs(room, publish, {onSidePosture} = {}) {
  const inputs = document.getElementById('multiview-inputs');
  const synchronized = document.getElementById('multiview-status');
  const spatial = document.getElementById('map-tracking-status');
  const placeRadios = document.querySelectorAll('input[name="workspace-place"]');
  const storeKey = 'desk-twin.place.v1.' + room;
  const connected = new Set();
  let mode, epoch, latest, fusion = null, suspended = false;
  let helpers = [];

  const histories = new Map(slots.map(slot=>[slot,new Map()]));
  const ack = new Map();
  const channel = typeof BroadcastChannel==='function' ? new BroadcastChannel('desk-latency:'+room) : null;
  if(channel) channel.onmessage=({data})=>{
    if(data?.epoch!==epoch || !Number.isFinite(data.drawn))return;
    for(const slot of slots){
      const time=data.times?.[slot], frame=histories.get(slot).get(time);
      if(frame && data.drawn>=frame.received && !(ack.get(slot)?.time >= time))ack.set(slot,{...frame,time,drawn:data.drawn});
    }
  };
  const format=n=>Number.isFinite(n)?Math.max(0,Math.round(n))+' ms':'—';
  setInterval(()=>{
    for(const slot of slots){
      const el=document.getElementById('latency-'+slot);
      if(!el)continue;
      const history=histories.get(slot), last=Array.from(history.values()).at(-1);
      const a=ack.get(slot), matched=a && Date.now()-a.time<1800;
      const f=matched?a:last;
      const values=f && Date.now()-f.time<1800 ?
        [format(f.ready),format(f.infer),format(f.received-f.time-f.ready),matched?format(a.drawn-a.received):'—',matched?format(a.drawn-a.time):'—'] : Array(5).fill('—');
      values.forEach((v,i)=>setText(el.cells[i+1],v));
    }
  },350);
  function readMode() {
    const query = new URL(location.href).searchParams.get('place');
    if (validMode(query)) return query;
    try { return localStorage.getItem(storeKey) === 'away' ? 'away' : 'home'; }
    catch { return 'home'; }
  }
  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }
  function render() {
    const seen = latest.slots.map(slot => names[slot]).filter(Boolean);
    setText(inputs, latest.observed + '/3대 관측' + (seen.length ? ' · ' + seen.join(', ') : ''));
    inputs.dataset.activeCount = String(connected.size);
    inputs.dataset.visibleCount = String(latest.observed);
    setText(synchronized, latest.paired ? '여러 시점에서 관절 ' + latest.paired + '개 관측' :
      latest.observed >= 2 ? '같은 시각의 공통 관절 대기' : '두 시점 이상 대기');
    synchronized.dataset.paired = String(latest.paired);
    spatial.dataset.mode = mode;
    spatial.dataset.state = mode === 'away' ? 'off' : latest.localized ? 'localized' : 'waiting';
    let mapStatus = '카메라 대기';
    if (mode === 'away') mapStatus = '사용 안 함';
    else if (latest.localized === 1) mapStatus = '스캔과 일치한 카메라 1대 · 두 번째 시점 대기';
    else if (latest.localized >= 2) {
      const progress = latest.joints.length ? '복원 관절 ' + latest.joints.length + '개' : '공통 관절 대기';
      mapStatus = '스캔과 일치한 카메라 ' + latest.localized + '대 · ' + progress;
    } else if (latest.observed) mapStatus = '위치 확인 중 · 스캔한 책상 모서리가 보이게 해 주세요';
    setText(spatial, mapStatus);
  }
  function refreshLinks() {
    for (const id of ['viewer-link','brand-link']) {
      const target = new URL(pageURL(location.href,'cooler.html',room));
      target.searchParams.set('place',mode);
      document.getElementById(id).href = target.href;
    }
    for (const tab of ['workspace','angle','cooling']) {
      const link = document.getElementById(tab+'-tab');
      const url = new URL(link.href);
      url.hash = location.hash;
      url.searchParams.set('place',mode);
      link.href = url.href;
    }
  }
  function changePlace(next, updateURL) {
    const changed = next !== mode;
    if (changed || !epoch) {
      mode = next; ack.clear(); histories.forEach(h=>h.clear());
      epoch = crypto.randomUUID();
      fusion?.close(); fusion = null;
      latest = empty(mode);
      for (const slot of slots) {
        inputs.dataset[slot+'Frames'] = '0';
        delete inputs.dataset[slot+'Ms'];
      }
      if (!suspended) publish('multiview',latest,{ttlMs:1800});
    }
    for (const radio of placeRadios) radio.checked = radio.value === mode;
    if (updateURL) {
      const url = new URL(location.href);
      url.searchParams.set('place', mode);
      history.replaceState(history.state,'',url);
    }
    try { localStorage.setItem(storeKey,mode); } catch {}
    if (!suspended) publish('location',{mode,sceneEpoch:epoch},{ttlMs:0});
    refreshLinks();
    helpers.forEach(input => input.syncPlace());
    render();
  }
  const getWorkspacePlace = () => ({mode,epoch});

  function onConnection(slot, active) {
    if (active) connected.add(slot); else connected.delete(slot);
    render();
  }
  function onObservation(slot, packet, timing) {
    if (suspended) return;
    if (!packet) { fusion?.update(slot,null); return; }
    const {width,height,landmarks,sceneEpoch,capturedAt} = packet;
    if (sceneEpoch !== epoch || !Number.isFinite(capturedAt) || !Array.isArray(landmarks) ||
        landmarks.length > 33 || ![width,height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 16384) ||
        !Number.isFinite(timing?.captureAt) || !Number.isFinite(timing.uncertaintyMs)) return;
    const now = Date.now();
    if (timing.captureAt > now + 15 || now - timing.captureAt > 1500) return;
    // Every registration goes with the original capture, not whatever map pose
    // is current when the worker receives it. Never forward a map in away mode.
    const history=histories.get(slot);
    history.set(timing.captureAt,{time:timing.captureAt,received:now,ready:packet.readyMs,infer:packet.inferenceMs});
    if(history.size>60)history.delete(history.keys().next().value);
    const reported = mode === 'home' ? packet.camera : null;
    const camera = reported && Number.isFinite(reported.ageMs) && reported.ageMs >= 0 &&
      now - timing.captureAt + reported.ageMs < 1800
        ? {...reported, aspect:reported.aspect ?? width/height, mappedAt:timing.captureAt - reported.ageMs,
          validUntil:timing.captureAt - reported.ageMs + 1800}
        : null;
    if (!fusion) {
      const binding = epoch;
      fusion = createFusionClient(result => {
        if (suspended || binding !== epoch || result.mode !== mode) return;
        latest = result;
        render();
        publish('multiview',result,{ttlMs:1800});
      });
      fusion.setMode(mode);
    }
    inputs.dataset[slot+'Frames'] = String(Number(inputs.dataset[slot+'Frames'])+1);
    if (Number.isFinite(packet.inferenceMs)) inputs.dataset[slot+'Ms'] = String(Math.round(packet.inferenceMs));
    // Browsers without exposure timestamps give the time a frame was displayed
    // or read. Allow for this sampling delay in addition to the network clock.
    const captureMargin = packet.timing === 'capture' ? 0 : packet.timing === 'presentation' ? 17 : 32;
    fusion.update(slot,{width,height,landmarks,engine:packet.engine,inferenceMs:packet.inferenceMs},
      {captureAt:timing.captureAt,uncertaintyMs:timing.uncertaintyMs+captureMargin,camera});
  }
  changePlace(readMode(),false);
  helpers = ['side','oblique'].map(slot => mountAuxCamera(room,slot,{getWorkspacePlace,onObservation,onConnection,onSidePosture}));
  for (const radio of placeRadios) radio.addEventListener('change', () => {if (radio.checked) changePlace(radio.value,true);});
  window.addEventListener('storage', event => {
    if (!suspended && event.key === storeKey && validMode(event.newValue) && event.newValue !== mode)
      changePlace(event.newValue,true);
  });
  window.addEventListener('workspacecontrolready',refreshLinks);
  return {
    getWorkspacePlace,
    frontObservation(packet) {
      if (!packet) {onObservation('front',null,null); return;}
      onObservation('front',packet,{captureAt:packet.capturedAt,uncertaintyMs:0});
    },
    frontConnection(active) {
      onConnection('front',active);
      if (!active) onObservation('front',null,null);
    },
    routeChanged() {
      const next = readMode();
      if (next !== mode) changePlace(next,false);
      else refreshLinks();
    },
    suspend() {
      suspended = true;
      epoch = null;
      helpers.forEach(input => input.reset());
      fusion?.close(); fusion = null;
      connected.clear();
    },
    restore() {
      suspended = false;
      changePlace(readMode(),false);
    }
  };
}
