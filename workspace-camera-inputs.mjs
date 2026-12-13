import {packetArmStatus} from './workspace-pose-overlay.mjs';
import {createFusionClient} from './workspace-multiview-client.mjs?v=perf1';
import {mountAuxCamera} from './workspace-side-host.mjs?v=desk2';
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
  const armStatus=new Map();
  const wristOutput=document.getElementById('rendered-right-wrist');
  let lastWristAck=0;
  function showWrist(text){if(wristOutput)setText(wristOutput,text);}
  const ack = new Map();
  const channel = typeof BroadcastChannel==='function' ? new BroadcastChannel('desk-latency:'+room) : null;
  let session=null;
  const button=document.getElementById('latency-record'), phase=document.getElementById('latency-phase');
  const steps=['정면을 보고 두 손 내리기','오른손만 머리 위로 들기','손 내리고 책상으로 몸 숙이기','다시 바로 앉기'];
  button?.addEventListener('click',()=>{
    if(session)return;
    session={version:1,start:Date.now(),steps,stepMs:6000,inputs:[],renders:[]};
    button.disabled=true;
    const tick=()=>{
      const elapsed=Date.now()-session.start;
      if(elapsed<24000){
        phase.textContent=steps[Math.floor(elapsed/6000)]+' · '+Math.ceil((6000-elapsed%6000)/1000)+'초';
        channel?.postMessage({op:'record',epoch,until:session.start+24000});return;
      }
      clearInterval(timer);
      const href=URL.createObjectURL(new Blob([JSON.stringify(session)],{type:'application/json'}));
      const a=document.createElement('a');a.href=href;a.download='desk-motion-'+session.start+'.json';a.click();
      setTimeout(()=>URL.revokeObjectURL(href),30000);
      phase.textContent='기록 완료 · 다운로드 폴더 확인';button.disabled=false;session=null;
    };
    const timer=setInterval(tick,250);tick();
  });
  if(channel) channel.onmessage=({data})=>{
    if(data?.epoch!==epoch || !Number.isFinite(data.drawn))return;
    if(Object.hasOwn(data,'rightWrist') && Date.now()-data.drawn<1500 && data.drawn>=lastWristAck){
      lastWristAck=data.drawn;
      const wrist=data.rightWrist;
      const labels=slots.filter(slot=>wrist?.slots?.includes(slot)).map(slot=>names[slot]);
      const label=labels.join(' + ') || '카메라';
      showWrist(wrist ? label+(wrist.mode==='map'?' (공간 복원)':'')+(wrist.elbowEstimated?' · 팔꿈치 추정':'') : '손목 입력 없음');
    }
    if(session && data.pose)session.renders.push({at:data.drawn,times:data.times,pose:data.pose});
    for(const slot of slots){
      const time=data.times?.[slot], frame=histories.get(slot).get(time);
      if(frame && data.drawn>=frame.received && !(ack.get(slot)?.time >= time))ack.set(slot,{...frame,time,drawn:data.drawn});
    }
  };
  const format=n=>Number.isFinite(n)?Math.max(0,Math.round(n))+' ms':'—';
  setInterval(()=>{
    if(Date.now()-lastWristAck>=1500) showWrist('트윈 응답 대기');
    for(const slot of slots){
      const arm=armStatus.get(slot), current=arm && Date.now()-arm.time<1300;
      const row=document.getElementById('arm-status-'+slot);
      if(row)for(let i=0;i<2;i++)setText(row.cells[i+1],current?arm.status[i]:'대기');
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
      const link = document.getElementById(id);
      if (link) link.href = target.href;
    }
    for (const tab of ['workspace','angle','cooling','history']) {
      const link = document.getElementById(tab+'-tab');
      if (!link) continue;
      const url = new URL(link.href);
      url.hash = location.hash;
      url.searchParams.set('place',mode);
      link.href = url.href;
    }
  }
  function changePlace(next, updateURL) {
    const changed = next !== mode;
    if (changed || !epoch) {
      mode = next; lastWristAck=0; showWrist('트윈 응답 대기'); ack.clear(); armStatus.clear(); histories.forEach(h=>h.clear());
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
    if (!packet) { armStatus.delete(slot);fusion?.update(slot,null); return; }
    const {width,height,landmarks,sceneEpoch,capturedAt} = packet;
    if (sceneEpoch !== epoch || !Number.isFinite(capturedAt) || !Array.isArray(landmarks) ||
        landmarks.length > 33 || ![width,height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 16384) ||
        !Number.isFinite(timing?.captureAt) || !Number.isFinite(timing.uncertaintyMs)) return;
    const now = Date.now();
    if (timing.captureAt > now + 15 || now - timing.captureAt > 1500) return;
    // Every registration goes with the original capture, not whatever map pose
    // is current when the worker receives it. Never forward a map in away mode.
    armStatus.set(slot,{time:timing.captureAt,status:packetArmStatus(landmarks)});
    if(session){
      const point=i=>landmarks.find(k=>k[0]===i);
      const rise=(s,w)=>point(s)&&point(w)?point(s)[2]-point(w)[2]:null;
      const torso=[11,12,23,24].map(point);
      session.inputs.push({slot,time:timing.captureAt,received:now,ready:packet.readyMs,infer:packet.inferenceMs,
        uncertainty:timing.uncertaintyMs,timing:packet.timing,right:rise(12,16),left:rise(11,15),
        shoulderHipY:torso.every(Boolean)?(torso[2][2]+torso[3][2]-torso[0][2]-torso[1][2])/2:null});
    }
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
    fusion.update(slot,{width,height,landmarks,body:slot==='front'?null:packet.body,engine:packet.engine,inferenceMs:packet.inferenceMs},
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
