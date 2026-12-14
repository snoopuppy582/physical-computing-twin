// Serial timing stays off the rendering thread, including when the user works in another tab.
import {FanPlan, isRelay} from './desk-rpm.mjs';
import {UP_CHANNEL, DOWN_CHANNEL, pulse, releaseBoth, delay, withTimeout} from './desk-relay.mjs';
import {SAMPLE_URL} from './cooler-thermal.mjs';

const abort = new AbortController();
const {signal} = abort;
let plan, sample = null, ready = false;
let failure = '';
function publish(command) {
  if (ready && !signal.aborted) postMessage({type:'state', ...plan.state(), sample, command});
}
function update() {
  plan.sample(sample, Date.now());
  publish();
}
async function poll() {
  while (!signal.aborted) {
    try {
      const result = await fetch(SAMPLE_URL, {credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(3000)});
      if (!result.ok) throw Error('No logger');
      const {cpuC,cpuAt,gpuC,gpuAt} = await result.json();
      sample = {cpuC,cpuAt,gpuC,gpuAt};
    } catch { sample = null; }
    if (signal.aborted) return;
    update();
    await delay(500,signal);
  }
}
async function run(initial) {
  let port, opened = false, writer;
  const lost = () => {
    failure = '릴레이 연결이 끊겼습니다. 표시창을 확인하고 다시 연결하세요.';
    abort.abort();
  };
  try {
    plan = new FanPlan(initial);
    const candidates = (await navigator.serial.getPorts()).filter(isRelay);
    if (candidates.length !== 1) {
      failure = '승인된 CH340이 하나여야 합니다. 브라우저의 직렬 포트 권한을 확인하세요.';
      return;
    }
    port = candidates[0];
    if (signal.aborted) return;
    await port.open({baudRate:9600, dataBits:8, stopBits:1, parity:'none'});
    opened = true;
    port.addEventListener('disconnect',lost);
    writer = port.writable.getWriter();
    await releaseBoth(writer);
    ready = true;
    publish();
    void poll();
    while (!signal.aborted) {
      const cmd = plan.begin(Date.now());
      if (!cmd) { await delay(50,signal); continue; }
      await pulse(writer,cmd.step > 0 ? UP_CHANNEL : DOWN_CHANNEL,signal);
      if (signal.aborted) break;
      const completed = plan.complete();
      plan.sample(sample,Date.now());
      publish(completed);
      await delay(360,signal);
    }
  } catch {
    failure ||= opened ? 'USB 전송 오류입니다. 릴레이 USB를 분리하고 접점을 확인하세요.'
      : 'COM7을 열 수 없습니다. 방향키 프로그램이나 다른 제어 탭을 닫고 다시 연결하세요.';
  } finally {
    abort.abort();
    if (writer) {
      try { await releaseBoth(writer); }
      catch { failure = '접점 해제를 확인할 수 없습니다. 릴레이 USB를 분리하세요.'; }
      writer.releaseLock();
    }
    if (opened) {
      port.removeEventListener('disconnect',lost);
      await withTimeout(port.close()).catch(() => {});
    }
    postMessage({type:'closed',failure});
    close();
  }
}
self.onmessage = ({data}) => {
  if (data.type === 'stop') { abort.abort(); return; }
  if (data.type === 'start' && !plan) { void run(data.initial); return; }
  if (!ready || signal.aborted || plan.remaining) return;
  if (data.type === 'manual') plan.manual(data.step);
  if (data.type === 'auto') plan.auto();
  update();
};
