import {simulated} from './desk-mode.mjs';
import {isRelay,CH340,validRPM,CURVE,FanPlan,HOME_COUNT} from './desk-rpm.mjs';
import {liveTemperatures} from './cooler-thermal.mjs';

const $ = id => document.getElementById(id);
const connect = $('sensor-connect'), input = $('initial-rpm');
const modes = [...document.querySelectorAll('[name=fan-mode]')];
const buttons = [...document.querySelectorAll('[data-step]')];
const simulator = simulated ? new FanPlan(3500,true) : null;
const empty = {automatic:true,rpm:null,target:null,remaining:0};
let state = empty, worker, timer, busy = false, stopping = false;
const format = n => n == null ? '—' : n.toLocaleString('en-US');
for (const [i,[t,rpm]] of CURVE.entries()) {
  const row = $('curve-body').insertRow();
  row.insertCell().textContent = i === 0 ? '40°C 미만' : i === CURVE.length-1 ? t + '°C 이상' : t + ' ~ ' + (CURVE[i+1][0]-1) + '°C';
  row.insertCell().textContent = format(rpm);
}
function render(next, message = '') {
  state = next;
  const {rpm,target,automatic,remaining,cpuOK,waiting,sample,command} = next;
  const enabled = rpm !== null && !stopping;
  const active = simulated || Boolean(worker);
  connect.disabled = busy || stopping;
  connect.textContent = stopping ? '접점 해제 중…' : busy ? '포트 확인 중…' : worker ? '연결 해제' : '노트북 온도와 쿨링패드 연결';
  $('rpm-entry').hidden = active;
  $('sample-detail').textContent = active ? 'LCUS-2 · CH1 낮추기 / CH2 높이기' :
    '비워 두면 + 버튼을 32회 눌러 3,500 RPM에 맞춘 뒤 자동 조절합니다.';
  $('sample-state').textContent = simulated ? '시뮬레이션' : stopping ? '종료 중' : !active ? '연결 대기' :
    remaining ? '동기화 중' : !enabled ? '연결 중' : cpuOK ? '연결됨' : 'CPU 대기';
  document.querySelector('.control-mode').disabled = !enabled;
  for (const button of buttons) button.disabled = !enabled;
  for (const mode of modes) mode.checked = mode.value === (automatic ? 'auto' : 'manual');
  $('rpm-value').textContent = format(rpm);
  $('target-value').textContent = format(remaining ? 3500 : target);
  $('mode-note').textContent = message || (remaining ? '최고 속도 동기화 중 · ' + (HOME_COUNT-remaining) + ' / ' + HOME_COUNT :
    !enabled ? '' : !automatic ? '수동 유지 중 · 자동을 누르면 온도에 맞춥니다.' :
    !cpuOK ? 'CPU 온도를 받을 때까지 자동 조절을 보류합니다. MSI 기록기를 확인하세요.' :
    waiting ? '온도 변화가 유지되는지 확인 중입니다.' :
    rpm === target ? '현재 온도에 맞는 단계입니다.' : '목표까지 100 RPM씩 조절 중입니다.');
  const {cpu} = liveTemperatures(sample);
  $('cpu-rule').textContent = cpu === null ? 'CPU 온도 기준' : 'CPU ' + cpu + '°C';
  for (const [i,row] of [...$('curve-body').rows].entries()) row.classList.toggle('current',automatic && CURVE[i][1] === target);
  document.dispatchEvent(new CustomEvent('desk-cooling', {detail:{rpm,target:remaining ? 3500 : target,command,
    thermal:{...sample,mode:automatic?'auto':'manual',threshold:90}}}));
}
function simulate() {
  const now = Date.now(), cpuC = Number($('demo-heat').value);
  $('demo-heat-value').textContent = cpuC + '°C';
  const sample = {cpuC,gpuC:cpuC-9,cpuAt:now,gpuAt:now};
  simulator.sample(sample,now);
  render({...simulator.state(),sample});
}
function send(type,step = 0) {
  if (state.rpm === null || stopping) return;
  if (simulated) {
    if (type === 'manual') simulator.manual(step);
    else simulator.auto();
    simulate();
  } else worker?.postMessage({type,step});
}
for (const button of buttons) button.onclick = () => send('manual', Number(button.dataset.step));
for (const mode of modes) mode.onchange = () => send(mode.value);
let nextRepeat = 0;
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing ||
      $('cooling-panel').hidden || state.rpm === null || stopping ||
      e.target.closest('textarea,select,input:not([name=fan-mode]),[contenteditable=true]')) return;
  const step = {ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[e.key];
  if (!step) return;
  e.preventDefault();
  if (e.repeat && performance.now() < nextRepeat) return;
  nextRepeat = performance.now()+520;
  send('manual',step);
});
function finish(reason) {
  worker?.terminate();
  worker = null;
  stopping = busy = false;
  input.value = '';
  render(empty,reason);
}
function stop() {
  if (!worker || stopping) return;
  stopping = true;
  worker.postMessage({type:'stop'});
  render({...state,command:null},'전송을 멈추고 두 접점을 해제합니다.');
}
connect.onclick = async () => {
  if (simulated || busy || stopping) return;
  if (worker) return stop();
  const initial = input.value === '' ? null : input.valueAsNumber;
  if (!input.reportValidity() || (initial !== null && !validRPM(initial))) return;
  if (!navigator.serial) return render(empty,'이 브라우저에서는 USB 제어를 지원하지 않습니다. Chrome이나 Edge에서 열어 주세요.');
  busy = true;
  render(empty);
  try {
    const allowed = (await navigator.serial.getPorts()).filter(isRelay);
    if (!allowed.length) {
      const selected = await navigator.serial.requestPort({filters:[CH340]});
      if (!isRelay(selected)) throw Error('wrong port');
    }
    worker = new Worker(new URL('./desk-cooling-worker.mjs',import.meta.url),{type:'module'});
    worker.onmessage = ({data}) => {
      if (data.type === 'closed') return finish(data.failure || '연결을 해제했습니다.');
      if (!stopping) render(data);
    };
    worker.onerror = () => finish('제어 모듈 오류입니다. 릴레이 USB를 분리하고 페이지를 다시 열어 주세요.');
    busy = false;
    render(empty);
    worker.postMessage({type:'start',initial});
  } catch (error) {
    finish(error.name === 'NotFoundError' ? '포트 선택을 취소했습니다.' : 'CH340 포트 권한과 연결을 확인하세요.');
  }
};
if (simulated) {
  $('fan-caption').textContent = '모의 팬';
  $('rpm-label').textContent = '모의 설정';
  $('demo-heat').oninput = simulate;
  for (const preset of document.querySelectorAll('[data-heat]')) preset.onclick = () => {
    $('demo-heat').value = preset.dataset.heat;
    simulate();
  };
  timer = setInterval(simulate,400);
  simulate();
} else render(empty);
window.addEventListener('workspacecontrolready', () => simulated ? simulate() : render({...state,command:null}));
window.addEventListener('beforeunload', e => {
  if (worker && !stopping) { e.preventDefault(); e.returnValue = true; }
});
window.addEventListener('pagehide', () => { clearInterval(timer); stop(); });
window.addEventListener('pageshow', e => {
  if (e.persisted && simulated) timer = setInterval(simulate,400);
});
