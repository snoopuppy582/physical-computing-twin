import {validRPM, MAX} from './desk-rpm.mjs';
import {SAMPLE_FRESH_MS} from './cooler-thermal.mjs';

const WINDOW_MS = 60_000;
// The viewer samples once a second. Never bridge a suspended tab or a missing reading.
const MAX_GAP_MS = 2_500;
const SENSORS = ['cpu', 'gpu'];
const bounded = (value, limit) => Number.isFinite(value) && value >= 0 && value <= limit ? value : null;
const inclination = value => Number.isFinite(value) && Math.abs(value) <= 180 ? value : null;
const temperature = value => value === null ? '—' : `${Math.round(value * 10) / 10}°C`;
const degrees = value => value === null ? '—' : `${Math.round(value * 10) / 10}°`;
const time = ms => new Date(ms).toTimeString().slice(0, 8);
const validTime = ms => Number.isSafeInteger(ms) && ms >= 0 && ms <= 8.64e15;
const sourceTime = (at, now, maxAge) => validTime(at) && now - at <= maxAge && at <= now + 1000;

export function emptyDeskHistory(simulated = null) {
  return {
    simulated, samples:[], events:[], cpuMax:null, gpuMax:null, hotMs:0,
    cpu:{count:0, mean:null, at:null}, gpu:{count:0, mean:null, at:null},
    angle:{count:0, mean:null, at:null, sin:0, cos:0, exits:0, returns:0, phase:null, hadReference:false},
    fan:{points:[],weighted:0,ms:0,maxMs:0,changes:0,seen:false},
    commands:[], manual:0, automatic:0
  };
}

// Polling the viewer twice before the MSI logger writes again must not give
// that reading twice the weight in a session average.
function thermalReading(summary, value, at, now) {
  value = bounded(value, 140);
  if (value === null || !sourceTime(at, now, SAMPLE_FRESH_MS) || (summary.at !== null && at < summary.at)) {
    return {value:null, summary};
  }
  if (at === summary.at) return {value:summary.value, summary};
  const count = summary.count + 1;
  const mean = summary.mean === null ? value : summary.mean + (value - summary.mean) / count;
  return {value, summary:{at, value, count, mean}};
}

function updateInclination(summary, previous, current) {
  const {angleDeg, referenceDeg, angleAt, matched} = current;
  if (angleDeg === null) return {...summary, phase:null};
  // Circular means keep readings either side of +/-180 degrees together.
  const radians = angleDeg * Math.PI / 180;
  const sin = summary.sin + Math.sin(radians), cos = summary.cos + Math.cos(radians);
  const mean = Math.hypot(sin, cos) < (summary.count + 1) * 1e-9 ? null : Math.atan2(sin, cos) * 180 / Math.PI;
  const continuous = previous?.angleDeg != null && referenceDeg !== null &&
    previous.referenceDeg === referenceDeg && angleAt - previous.angleAt <= MAX_GAP_MS;
  const before = continuous ? summary.phase : null;
  // A recovered angle is still waiting for the board's 2 s hold. During the
  // wait "matched = false" alone is not evidence of leaving the saved range.
  const outside = referenceDeg !== null && Math.abs((angleDeg - referenceDeg + 540) % 360 - 180) >= 5;
  const phase = matched === null ? null : outside ? 'out' : matched ? 'in' : before;
  return {
    count:summary.count + 1, at:angleAt, sin, cos, mean, phase,
    hadReference:summary.hadReference || referenceDeg !== null,
    exits:summary.exits + Number(before === 'in' && phase === 'out'),
    returns:summary.returns + Number(before === 'out' && phase === 'in')
  };
}

// Consume the controller updates separately. At ~510 ms per step, polling
// the one-second temperature log would skip intermediate settings.
export function appendDeskFan(history,{now,simulated,rpm,target}) {
  if (!validTime(now) || typeof simulated !== 'boolean') return history;
  if (history.simulated !== simulated) history=emptyDeskHistory(simulated);
  const fan=history.fan, last=fan.points.at(-1);
  if (last && now<last.now) return history;
  const point={now,rpm:validRPM(rpm)?rpm:null,target:validRPM(target)?target:null};
  const near=last && now-last.now<=MAX_GAP_MS;
  const dt=near && last.rpm!==null && point.rpm!==null ? now-last.now : 0;
  const changed=near && last.target!==null && point.target!==null && last.target!==point.target;
  const points=fan.points.filter(s=>now-s.now<=WINDOW_MS && s.now<now);
  points.push(point);
  return {...history,fan:{points,seen:fan.seen || point.rpm!==null || point.target!==null,
    ms:fan.ms+dt,weighted:fan.weighted+(dt?last.rpm*dt:0),
    maxMs:fan.maxMs+(last?.rpm===MAX?dt:0),changes:fan.changes+Number(!!changed)}};
}

// A completed serial write proves a button request, not an RPM change.
export function appendDeskCommand(history, {step, automatic}, at = Date.now()) {
  if (history.simulated !== false || !validTime(at) || typeof automatic !== 'boolean' ||
      (step !== 1 && step !== -1)) return history;
  const mode = automatic ? 'automatic' : 'manual';
  const event = {at, type:'usb', text:`실물 USB · ${automatic ? '자동' : '수동'} ${step > 0 ? '+' : '−'} 1회 전송`};
  return {...history, [mode]:history[mode] + 1, commands:[...history.commands, {at, step, automatic}],
    events:[event, ...history.events].slice(0, 6)};
}

export function deskCommandCSV(history) {
  return ['at,step,automatic', ...history.commands.map(({at, step, automatic}) =>
    `${at},${step},${automatic}`)].join('\r\n') + '\r\n';
}

function above(sample, key) {
  return sample.threshold !== null && sample[key] !== null && sample[key] >= sample.threshold;
}

function eventChanges(previous, current, simulated) {
  const changes = [];
  const add = (type, text) => changes.push({at:current.now, type, text});
  const hot = SENSORS.filter(key => above(current, key));
  const wasHot = previous ? SENSORS.filter(key => above(previous, key)) : [];
  if (previous?.threshold != null && current.threshold !== null && previous.threshold !== current.threshold) {
    add('threshold', `기준 온도 ${previous.threshold} → ${temperature(current.threshold)}`);
  } else if (hot.length && !wasHot.length) {
    const key = (current.gpu ?? -1) > (current.cpu ?? -1) ? 'gpu' : 'cpu';
    add('hot', `${key.toUpperCase()} ${temperature(current[key])} · 기준 이상`);
  } else if (!hot.length && wasHot.length && current.threshold !== null &&
      wasHot.every(key => current[key] !== null)) {
    add('cool', '온도가 기준 아래로 내려감');
  }
  if (previous?.duty != null && current.duty !== null && previous.duty !== current.duty) {
    add('fan', previous.rpm && current.rpm ?
      `${simulated ? '모의' : '추정'} 팬 ${previous.rpm} → ${current.rpm} RPM` : `팬 ${previous.duty}% → ${current.duty}%`);
  }
  if (current.matched && !previous?.matched) add('match', '화면 각도 일치');
  if (previous?.matched && current.matched === false && current.referenceDeg === previous.referenceDeg) {
    add('unmatch', '화면 각도 일치 해제');
  }
  return changes;
}

export function appendDeskSample(history, input) {
  const {now, simulated} = input;
  if (!validTime(now) || typeof simulated !== 'boolean') return history;
  if (history.simulated !== simulated) history = emptyDeskHistory(simulated);
  const last = history.samples.at(-1);
  if (last && now <= last.now) return history;
  const previous = last && now - last.now <= MAX_GAP_MS ? last : null;
  const {cpuAt = now, gpuAt = now, angleAt = now} = input;
  const cpu = thermalReading(history.cpu, input.cpu, cpuAt, now);
  const gpu = thermalReading(history.gpu, input.gpu, gpuAt, now);
  const newAngle = sourceTime(angleAt, now, MAX_GAP_MS) &&
    (history.angle.at === null || angleAt > history.angle.at);
  const angleDeg = newAngle ? inclination(input.angleDeg) : null;
  const referenceDeg = angleDeg === null ? null : inclination(input.referenceDeg);
  const hasMatch = referenceDeg !== null || !('angleDeg' in input);
  const current = {
    now, cpu:cpu.value, gpu:gpu.value, angleDeg, referenceDeg, angleAt:angleDeg === null ? null : angleAt,
    threshold:bounded(input.threshold, 140), duty:bounded(input.duty, 100), rpm:bounded(input.rpm, 3500),
    matched:hasMatch && typeof input.matched === 'boolean' ? input.matched : null
  };
  // Count the previous reading up to this tick only if the same sensor is still fresh.
  // CPU and GPU can both be hot, but each interval counts once.
  const count = previous && current.threshold !== null &&
    SENSORS.some(key => above(previous, key) && current[key] !== null);
  const changes = eventChanges(previous, current, simulated);
  const peak = (before, value) => value === null ? before : Math.max(before ?? value, value);
  return {
    ...history, cpu:cpu.summary, gpu:gpu.summary,
    angle:updateInclination(history.angle, previous, current),
    samples:[...history.samples.filter(sample => now - sample.now <= WINDOW_MS), current],
    events:changes.length ? [...changes, ...history.events].slice(0, 6) : history.events,
    cpuMax:peak(history.cpuMax, current.cpu), gpuMax:peak(history.gpuMax, current.gpu),
    hotMs:history.hotMs + (count ? now - previous.now : 0)
  };
}

function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  const pad = value => String(value).padStart(2, '0');
  return `${seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : ''}${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

// A separate path segment for each continuous run keeps gaps visible. One-off
// readings still get a dot, even if they are followed by missing data.
function series(samples, key, x, y) {
  let path = '', dots = '', previous = null;
  const stepped = ['threshold','referenceDeg','rpm','target'].includes(key);
  for (const sample of samples) {
    if (!Number.isFinite(sample[key])) {
      previous = null;
      continue;
    }
    const px = x(sample.now), py = y(sample[key]);
    const connected = previous && sample.now - previous.now <= MAX_GAP_MS &&
      (!key.endsWith('Deg') || (sample.angleAt - previous.angleAt <= MAX_GAP_MS &&
        Math.abs(sample[key] - previous[key]) <= 180));
    path += !connected ? `M${px} ${py}` : stepped ? `H${px}V${py}` : `L${px} ${py}`;
    if (!connected || (!stepped && sample === samples.at(-1))) {
      dots += `<circle cx="${px}" cy="${py}" r="2.6"/>`;
    }
    previous = sample;
  }
  return `<g class="dh-${key}"><path d="${path}"/>${dots}</g>`;
}

function chart(samples, channels, low, step) {
  const end = samples.at(-1).now;
  const x = ms => (334 - (end - ms) / WINDOW_MS * 296).toFixed(1);
  const y = value => (83 - (value - low) / step * 24).toFixed(1);
  let grid = '';
  for (let i = 0; i <= 3; i++) {
    const tick = low + step * i, tickTime = end - (3 - i) * WINDOW_MS / 3;
    grid += `<line x1="38" x2="334" y1="${y(tick)}" y2="${y(tick)}"/>
      <text x="30" y="${y(tick)}" dy="4" text-anchor="end">${tick}</text>
      <text x="${x(tickTime)}" y="105" text-anchor="${i === 3 ? 'end' : 'middle'}">${time(tickTime)}</text>`;
  }
  return grid + channels.map(key => series(samples, key, x, y)).join('');
}

export function deskTemperatureChart(samples) {
  const readings = samples.flatMap(({cpu, gpu}) => [cpu, gpu]).filter(Number.isFinite);
  if (!readings.length) return '';
  readings.push(...samples.map(sample => sample.threshold).filter(Number.isFinite));
  const low = Math.max(0, Math.floor((Math.min(...readings) - 4) / 10) * 10);
  const step = Math.max(10, Math.ceil((Math.max(...readings) + 4 - low) / 15) * 5);
  return chart(samples, ['threshold', ...SENSORS], low, step);
}

export function deskFanChart(points,now=points.at(-1)?.now) {
  const recent=points.filter(p=>now-p.now<=WINDOW_MS);
  if (!recent.some(p=>p.rpm!==null || p.target!==null)) return '';
  if (recent.at(-1).now<now) recent.push({now,rpm:null,target:null});
  return chart(recent,['rpm','target'],0,1200);
}

export function deskAngleChart(samples) {
  const readings = samples.map(s => s.angleDeg).filter(Number.isFinite);
  if (!readings.length) return '';
  readings.push(...samples.map(s => s.referenceDeg).filter(Number.isFinite));
  const min = Math.min(...readings) - 1, max = Math.max(...readings) + 1;
  const step = [2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 200]
    .find(size => (Math.floor(min / size) + 3) * size >= max);
  return chart(samples, ['angleDeg', 'referenceDeg'], Math.floor(min / step) * step, step);
}

export function mountDeskHistory(element) {
  let history = emptyDeskHistory();
  const root = document.createElement('div');
  root.className = 'desk-history-content';
  root.innerHTML = `
    <div class="dh-head">
      <h2>세션 기록</h2><span data-mode></span>
      <button type="button" data-reset>기록 지우기</button>
    </div>
    <div class="dh-caption"><h3>온도 변화</h3><span>최근 1분</span></div>
    <div class="dh-legend">
      <span class="dh-cpu">CPU <b data-cpu></b></span>
      <span class="dh-gpu">GPU <b data-gpu></b></span>
      <span class="dh-threshold">기준 <b data-threshold></b></span>
    </div>
    <div class="dh-chart" data-temperatures>
      <svg viewBox="0 0 344 112" role="img" aria-label="최근 1분의 CPU와 GPU 온도 및 기준 온도"></svg>
      <p>온도 데이터가 들어오면 그래프가 표시됩니다.</p>
    </div>
    <dl aria-label="세션 온도 통계">
      <div><dt>CPU 최고</dt><dd data-peak-cpu></dd><dd>평균 <b data-mean-cpu></b></dd></div>
      <div><dt>GPU 최고</dt><dd data-peak-gpu></dd><dd>평균 <b data-mean-gpu></b></dd></div>
      <div><dt>기준 이상</dt><dd data-duration></dd><dd>누적 시간</dd></div>
    </dl>
    <div class="dh-caption dh-divider"><h3>팬 설정 (RPM)</h3><span>최근 1분</span></div>
    <div class="dh-legend">
      <span class="dh-rpm"><span data-rpm-label></span> <b data-current-rpm></b></span>
      <span class="dh-target">목표 <b data-target-rpm></b></span>
    </div>
    <div class="dh-chart" data-fan-chart>
      <svg viewBox="0 0 344 112" role="img" aria-label="최근 1분의 팬 설정과 목표 RPM"></svg>
      <p>냉각 탭에서 연결하면 팬 설정을 기록합니다.</p>
    </div>
    <dl aria-label="세션 팬 통계">
      <div><dt>평균 설정</dt><dd data-mean-rpm></dd><dd>RPM</dd></div>
      <div><dt>최대 유지</dt><dd data-max-time></dd><dd>3,500 RPM</dd></div>
      <div><dt>목표 변경</dt><dd data-target-count></dd><dd>자동 + 수동</dd></div>
    </dl>
    <p class="dh-fan-info" data-fan-info></p>
    <div class="dh-caption dh-divider"><h3>화면 경사</h3><span>최근 1분</span></div>
    <div class="dh-legend">
      <span class="dh-angleDeg"><span data-angle-source></span> <b data-angle></b></span>
      <span class="dh-referenceDeg">저장한 기준 <b data-reference></b></span>
    </div>
    <div class="dh-chart" data-inclination>
      <svg viewBox="0 0 344 112" role="img" aria-label="최근 1분의 화면 경사와 저장한 기준각"></svg>
      <p>화면 경사가 들어오면 그래프가 표시됩니다.</p>
    </div>
    <dl aria-label="세션 경사 통계">
      <div><dt>평균 경사</dt><dd data-mean-angle></dd></div>
      <div><dt>기준 이탈</dt><dd data-exits></dd></div>
      <div><dt>기준 복귀</dt><dd data-returns></dd></div>
    </dl>
    <section class="dh-divider" data-usb-log hidden>
      <div class="dh-caption">
        <h3>USB 명령 전송</h3>
        <button type="button" data-export aria-label="전체 세션 USB 명령 CSV 저장">CSV 저장</button>
      </div>
      <p class="dh-commands">수동 <b data-manual></b> · 자동 <b data-automatic></b></p>
    </section>
    <details class="dh-note">
      <summary>세션 통계 계산 방법</summary>
      <p>그래프는 최근 1분, 통계는 기록을 시작하거나 지운 뒤부터 집계합니다. 같은 시각의 측정값은 평균에 한 번만 반영합니다.</p>
      <p>CPU와 GPU 중 하나라도 기준 이상이면 시간을 더합니다. 동시에 넘어도 한 번만 셉니다.</p>
      <p>기준에 맞춘 뒤 5° 이상 벗어나면 이탈로 셉니다. 범위 밖에서 다시 ±3° 안으로 돌아와 2초간 유지하면 복귀로 셉니다. 측정이 끊기거나 기준이 바뀐 구간은 이어 세지 않습니다.</p>
      <p>평균 설정은 각 설정을 유지한 시간으로 가중합니다. 동기화 중이거나 2.5초 넘게 기록이 끊긴 구간은 제외합니다. 첫 목표와 연결 직후의 값은 변경 횟수에서 뺍니다.</p>
      <p data-usb-note>USB 전송은 버튼 누르기를 요청한 횟수입니다. 실제 풍속은 쿨링패드에서 확인하세요.</p>
    </details>
    <div class="dh-caption dh-divider"><h3>최근 변화</h3><span>최대 6건</span></div>
    <ol></ol>
    <p class="dh-empty">온도, 팬 설정, 화면 각도가 바뀌면 여기에 표시됩니다.</p>`;
  const get = selector => root.querySelector(selector);
  const button = get('[data-reset]'), exportButton = get('[data-export]'), list = get('ol');
  const display = (name, text) => { get(`[data-${name}]`).textContent = text; };
  function draw(container, markup) {
    const svg = container.querySelector('svg');
    svg.innerHTML = markup;
    svg.toggleAttribute('hidden', !markup);
    container.querySelector('p').hidden = !!markup;
  }
  function render(previousEvents) {
    const last = history.samples.at(-1);
    const hasData = history.cpuMax !== null || history.gpuMax !== null;
    button.disabled = !history.fan.seen && !hasData && !history.angle.count && !history.events.length;
    display('mode', history.simulated === null ? '' : history.simulated ? '시뮬레이션' : '실시간');
    for (const key of SENSORS) {
      display(key, temperature(last?.[key] ?? null));
      display('mean-' + key, temperature(history[key].mean));
    }
    display('threshold', temperature(last?.threshold ?? null));
    display('peak-cpu', temperature(history.cpuMax));
    display('peak-gpu', temperature(history.gpuMax));
    display('duration', hasData ? duration(history.hotMs) : '—');
    display('angle-source', history.simulated ? '모의 경사' : 'IMU 경사');
    display('angle', degrees(last?.angleDeg ?? null));
    display('reference', degrees(last?.referenceDeg ?? null));
    display('mean-angle', degrees(history.angle.mean));
    for (const key of ['exits', 'returns']) {
      display(key, history.angle.hadReference ? history.angle[key] + '회' : '—');
    }
    const live = history.simulated === false;
    get('[data-usb-log]').hidden = get('[data-usb-note]').hidden = !live;
    exportButton.disabled = !history.commands.length;
    display('manual', history.manual + '회');
    display('automatic', history.automatic + '회');
    draw(get('[data-temperatures]'), deskTemperatureChart(history.samples));
    const fan=history.fan, point=fan.points.at(-1);
    const rpmText=n=>Number.isFinite(n)?Math.round(n).toLocaleString('ko-KR'):'—';
    display('rpm-label',history.simulated?'모의 설정':'추정 설정');
    display('current-rpm',rpmText(point?.rpm));
    display('target-rpm',rpmText(point?.target));
    display('mean-rpm',fan.ms?rpmText(fan.weighted/fan.ms):'—');
    display('max-time',fan.ms?duration(fan.maxMs):'—');
    display('target-count',fan.seen?fan.changes+'회':'—');
    display('fan-info',history.simulated?'모의 설정은 목표와 바로 일치해 두 선이 겹칩니다.':
      'USB 명령으로 추정한 설정값입니다. 실제 회전수는 측정하지 않습니다.');
    draw(get('[data-fan-chart]'),deskFanChart(fan.points,Math.max(last?.now??0,point?.now??0)));
    draw(get('[data-inclination]'), deskAngleChart(history.samples));
    if (history.events === previousEvents) return;
    list.replaceChildren(...history.events.map(event => {
      const row = document.createElement('li');
      row.dataset.type = event.type;
      const stamp = document.createElement('time');
      stamp.dateTime = new Date(event.at).toISOString();
      stamp.textContent = time(event.at);
      row.append(event.text, stamp);
      return row;
    }));
    get('.dh-empty').hidden = !!history.events.length;
  }
  function exportCommands() {
    if (!history.commands.length) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([deskCommandCSV(history)], {type:'text/csv;charset=utf-8'}));
    link.download = `desk-usb-${history.commands[0].at}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  function reset() {
    history = emptyDeskHistory(history.simulated);
    render();
  }
  function apply(next) {
    if (next === history) return;
    const previousEvents = history.events;
    history = next;
    render(previousEvents);
  }
  function dispose() {
    button.removeEventListener('click', reset);
    exportButton.removeEventListener('click', exportCommands);
    root.remove();
  }
  button.addEventListener('click', reset);
  exportButton.addEventListener('click', exportCommands);
  render();
  element.replaceChildren(root);
  return {update:input => apply(appendDeskSample(history, input)),
    // The regular one-second render also refreshes these higher-rate samples.
    recordFan:input => { history=appendDeskFan(history,input); },
    recordUSB:command => apply(appendDeskCommand(history, command)), reset, dispose};
}
