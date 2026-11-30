const regions = [
  {key:'back', name:'허리', measure:'몸통 기울기 · 측면'},
  {key:'neck', name:'목', measure:'어깨에 대한 머리 위치 · 측면'},
  {key:'wrist', name:'손목', measure:'아래팔과 손등 방향 · 정면'}
];

function sameCapture(sample, context) {
  return (context?.mode === 'home' || context?.mode === 'away') &&
    typeof context.sceneEpoch === 'string' && context.sceneEpoch.length > 0 &&
    sample?.mode === context.mode && sample.sceneEpoch === context.sceneEpoch;
}

function fresh(time, now, limit) {
  return Number.isFinite(time) && Number.isFinite(now) && time <= now + 30 && now - time < limit;
}

function sideReading(region, side, now) {
  const waiting = ['waiting', '측면 카메라 대기'];
  if (!side) return waiting;
  if (!fresh(side.at, now, 3500)) return ['waiting', '새 관측 대기'];
  const torso = region === 'back';
  const quality = torso ? side.torsoQuality : side.quality;
  const posture = torso ? side.torsoPosture : side.posture;
  if (quality === 'acquiring') return ['acquiring', '기준 자세 잡는 중'];
  if (quality === 'off') return waiting;
  if (quality === 'tracking') {
    if (posture === 'baseline') return ['baseline', '기준과 비슷'];
    if (posture === 'forward') return ['forward', torso ? '앞으로 기울어짐' : '앞으로 이동'];
    if (posture === 'back') return ['back', torso ? '뒤로 기울어짐' : '뒤로 이동'];
  }
  return ['unseen', torso ? '어깨·골반 관측 대기' : '옆얼굴·어깨 관측 대기'];
}

export function ergonomicReadings(context, now = Date.now()) {
  const side = sameCapture(context?.side, context) ? context.side : null;
  const metrics = sameCapture(context?.metrics, context) ? context.metrics : null;
  let wrist = ['waiting', '정면 카메라 대기'];
  if (metrics) {
    wrist = ['unseen', '아래팔·손등 관측 대기'];
    if (Number.isFinite(metrics.observedAt) && !fresh(metrics.observedAt, now, 2500)) {
      wrist = ['waiting', '새 관측 대기'];
    } else if (Number.isFinite(metrics.observedAt) &&
        (context.hand === 'left' || context.hand === 'right') && metrics.wristHand === context.hand) {
      if (metrics.wristAlignment === 'aligned') wrist = ['aligned', '방향이 이어짐'];
      if (metrics.wristAlignment === 'bent') wrist = ['bent', '방향이 꺾여 보임'];
    }
  }
  return {back:sideReading('back', side, now), neck:sideReading('neck', side, now), wrist};
}

export function mountErgonomics(container) {
  const list = document.createElement('dl');
  list.className = 'ergonomic-readings';
  const rows = regions.map(({key, name, measure}) => {
    const row = document.createElement('div');
    row.dataset.region = key;
    const term = document.createElement('dt');
    term.textContent = name;
    const caption = document.createElement('small');
    caption.textContent = measure;
    term.append(caption);
    const reading = document.createElement('dd');
    reading.dataset.reading = '';
    row.append(term, reading);
    list.append(row);
    return {key, row, reading};
  });
  container.replaceChildren(list);
  function update(context, now) {
    const values = ergonomicReadings(context, now);
    for (const {key, row, reading} of rows) {
      const [state, label] = values[key];
      if (row.dataset.state !== state) row.dataset.state = state;
      if (reading.textContent !== label) reading.textContent = label;
    }
    return values;
  }
  update(null);
  return update;
}
