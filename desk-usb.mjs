import { DEFAULT_THRESHOLD, RELEASE_MARGIN, liveTemperatures, validThreshold } from './cooler-thermal.mjs';

const PRESS_MS = 150;
const HOLD_MS = 5000;
const MAX_GAP_MS = 3500;
const FAILED = 'USB 전송 오류 · 접점 상태를 확인할 수 없습니다. 릴레이 USB를 분리해 주세요.';

async function withTimeout(operation) {
  let timeout;
  try {
    await Promise.race([operation, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('USB timeout')), 1000);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

// LCUS-2 binary frames match desktop/cooler/lcus2_test.py. CH1 = +, CH2 = −.
async function send(writer, channel, on = false) {
  const state = Number(on);
  const frame = Uint8Array.of(0xa0, channel, state, 0xa0 + channel + state);
  return withTimeout(writer.write(frame));
}

async function releaseBoth(writer) {
  try { await send(writer, 1); }
  finally { await send(writer, 2); }
}

function delay(ms, signal) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function pulse(writer, channel, signal) {
  if (signal.aborted) return;
  const down = send(writer, channel, true);
  try {
    // Queue OFF even if ON is still pending when the timer expires or the tab hides.
    const hold = delay(PRESS_MS, signal);
    await Promise.race([hold, down.then(() => hold)]);
  } finally {
    await send(writer, channel);
  }
  await down;
}

// Remember which hot sensor(s) caused the up-step. Losing one must not look
// like a cooldown. Only a new, sustained reading can trigger another contact.
function automaticSteps() {
  let boostedBy = [], pending = null, last = null, resumeAt = -Infinity;
  function pause(now) {
    pending = last = null;
    resumeAt = now;
  }
  function next({ cpu, gpu, now, cpuAt = now, gpuAt = now, threshold }) {
    if (!Number.isFinite(now) || !validThreshold(threshold)) {
      pending = null;
      return null;
    }
    if (last !== null && (now < last || now - last > MAX_GAP_MS)) pause(now);
    last = now;
    const temps = liveTemperatures({ cpuC: cpu, gpuC: gpu, cpuAt, gpuAt }, now);
    const times = { cpu: cpuAt, gpu: gpuAt };
    const live = ['cpu', 'gpu'].filter(key => temps[key] !== null && times[key] >= resumeAt);
    const hot = live.filter(key => temps[key] >= threshold);
    const raised = boostedBy.length > 0;
    if (raised) {
      for (const key of hot) if (!boostedBy.includes(key)) boostedBy.push(key);
    }
    if (!live.length || boostedBy.some(key => !live.includes(key))) {
      pending = null;
      return 'waiting';
    }
    if (raised ? live.some(key => temps[key] > threshold - RELEASE_MARGIN) : !hot.length) {
      pending = null;
      return null;
    }
    const sources = raised ? live : hot;
    const stamp = Math.min(...sources.map(key => times[key]));
    if (!pending || pending.threshold !== threshold || pending.keys !== sources.join()) {
      pending = { since: now, threshold, stamp, keys: sources.join() };
    }
    if (now - pending.since < HOLD_MS || stamp - pending.stamp < HOLD_MS) return null;
    pending = null;
    boostedBy = raised ? [] : hot;
    return raised ? 2 : 1;
  }
  return { pause, next };
}

export function mountDeskUSB(element) {
  const page = element.ownerDocument;
  const win = page.defaultView;
  const serial = win.navigator.serial;
  const events = new AbortController();
  const options = { signal: events.signal };
  let session = null, limit = DEFAULT_THRESHOLD, steps = automaticSteps();
  element.innerHTML = `
    <div class="desk-usb-panel">
      <p>실물 쿨러용 LCUS-2 포트만 선택하세요. CH1은 +, CH2는 −입니다. 풍속과 RPM은 쿨러에서 확인하세요.</p>
      <div class="desk-usb-row">
        <button type="button" data-usb="port">USB 포트 선택</button>
        <button type="button" data-usb="enable" disabled>실물 제어 켜기</button>
      </div>
      <div class="desk-usb-row">
        <button type="button" data-usb="minus" disabled>− 한 단계 내리기</button>
        <button type="button" data-usb="plus" disabled>+ 한 단계 올리기</button>
      </div>
      <label><input data-usb="auto" type="checkbox" autocomplete="off" disabled> 노트북 온도로 실물 자동 조절</label>
      <p data-usb="rules"></p>
      <p role="status" data-usb="state"></p>
    </div>`;
  const get = key => element.querySelector(`[data-usb="${key}"]`);
  const port = get('port'), enable = get('enable'), auto = get('auto');
  const plus = get('plus'), minus = get('minus'), state = get('state');

  function showRules() {
    const seconds = HOLD_MS / 1000;
    get('rules').textContent = `CPU와 GPU 중 높은 온도가 ${limit} °C 이상으로 ${seconds}초간 유지되면 +를 한 번, 이후 ${limit - RELEASE_MARGIN} °C 이하로 ${seconds}초간 유지되면 −를 한 번 보냅니다. 탭이 숨겨지면 안전을 위해 제어를 잠시 멈춥니다.`;
  }
  function render(message, step = null) {
    const connected = Boolean(session?.writer && !session.closing);
    const automatic = Boolean(connected && session.automatic);
    const ready = connected && !session.pending && !page.hidden;
    port.disabled = !serial || Boolean(session && !connected);
    port.textContent = connected ? '연결 해제' : 'USB 포트 선택';
    enable.disabled = !ready || session.enabled;
    enable.textContent = session?.enabled ? '실물 제어 켜짐' : '실물 제어 켜기';
    auto.disabled = !ready || !session.enabled;
    auto.checked = automatic;
    plus.disabled = minus.disabled = auto.disabled || automatic;
    if (message === undefined) return;
    state.textContent = message;
    element.dispatchEvent(new CustomEvent('desk-usb-status', {
      bubbles: true, detail: { connected, automatic, message, step }
    }));
  }

  async function close(message = 'USB 연결 해제 · 실물 제어 꺼짐') {
    const current = session;
    if (!current || current.closing) return;
    current.closing = true;
    current.abort?.abort();
    current.port?.removeEventListener('disconnect', unplugged);
    render('USB 연결 해제 중');
    try {
      if (current.pending) await current.pending;
      else if (current.enabled) await releaseBoth(current.writer);
    } catch { message = FAILED; }
    try {
      current.writer?.releaseLock();
      if (current.port) await withTimeout(current.port.close());
    }
    catch { message = 'USB 연결 상태를 확인할 수 없습니다. 릴레이 USB를 분리해 주세요.'; }
    session = null;
    render(message);
  }
  function unplugged() { void close('USB 연결이 끊겼습니다. 릴레이 상태를 확인해 주세요.'); }
  async function choose() {
    if (session) return close();
    if (!serial || page.hidden) return;
    const current = session = { enabled: false, automatic: false };
    render('LCUS-2 포트를 선택하세요.');
    try {
      const selected = await serial.requestPort();
      if (session !== current || current.closing) return;
      await selected.open({ baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' });
      if (session !== current || current.closing) return await selected.close();
      current.port = selected;
      selected.addEventListener('disconnect', unplugged);
      current.writer = selected.writable.getWriter();
      steps = automaticSteps();
      render('USB 연결됨 · 실물 제어 꺼짐');
    } catch (error) {
      if (session === current) await close(error.name === 'NotFoundError' ?
        '포트 선택을 취소했습니다.' : '연결 실패 · 포트와 다른 앱의 사용 여부를 확인하세요.');
    }
  }

  async function run(channel) {
    const current = session;
    if (!current?.writer || current.pending || current.closing || page.hidden) return;
    if (channel ? !current.enabled : current.enabled) return;
    const abort = current.abort = new AbortController();
    current.pending = channel ? pulse(current.writer, channel, abort.signal) : releaseBoth(current.writer);
    render();
    try {
      await current.pending;
      if (current.closing) return;
      if (!channel) {
        current.enabled = true;
        render('두 채널에 OFF 전송 · 수동 제어 준비');
      } else if (!abort.signal.aborted) {
        render(`${current.automatic ? '자동' : '수동'} ${channel === 1 ? '+' : '−'} 1회 전송 · 쿨러 표시를 확인하세요.`, channel === 1 ? 1 : -1);
        await delay(450, abort.signal);
      }
    } catch {
      void close(FAILED);
    } finally {
      current.pending = null;
      current.abort = null;
      render();
    }
  }
  function manual(channel) {
    if (session?.automatic || plus.disabled) return;
    steps = automaticSteps();
    void run(channel);
  }
  function update(reading) {
    if (validThreshold(reading.threshold) && limit !== reading.threshold) {
      limit = reading.threshold;
      showRules();
    }
    if (!session?.automatic || session.pending || session.closing || page.hidden) return;
    const action = steps.next(reading);
    if (action === 'waiting') {
      if (!session.waiting) render('자동 일시 정지 · 새 온도 측정을 기다립니다.');
      session.waiting = true;
      return;
    }
    if (session.waiting) render('자동 조절 중 · 새 온도를 받았습니다.');
    session.waiting = false;
    if (action) void run(action);
  }
  port.addEventListener('click', choose, options);
  enable.addEventListener('click', () => run(0), options);
  minus.addEventListener('click', () => manual(2), options);
  plus.addEventListener('click', () => manual(1), options);
  auto.addEventListener('change', () => {
    if (auto.disabled) return;
    session.automatic = auto.checked;
    session.waiting = auto.checked;
    steps.pause(Date.now());
    render(auto.checked ? '자동 조절 켜짐 · 새 온도 측정 대기' : '자동 조절 꺼짐 · 수동 제어 준비');
  }, options);
  page.addEventListener('visibilitychange', () => {
    if (!session?.writer || session.closing) return;
    steps.pause(Date.now());
    session.waiting = session.automatic;
    if (page.hidden) {
      session.abort?.abort();
      render('탭 숨김 · USB 제어 일시 정지');
    } else {
      render(session.automatic ? '자동 조절 · 새 온도 측정 대기' :
        session.enabled ? '수동 제어 준비 · 쿨러 표시를 확인하세요.' : 'USB 연결됨 · 실물 제어 꺼짐');
    }
  }, options);
  win.addEventListener('pagehide', () => close(), options);
  showRules();
  render(serial ? 'USB 미연결 · 실물 제어 꺼짐' : 'USB 제어는 PC용 Chrome 또는 Edge에서 HTTPS나 localhost로 열어 주세요.');
  return { update, dispose() { events.abort(); return close(); } };
}
