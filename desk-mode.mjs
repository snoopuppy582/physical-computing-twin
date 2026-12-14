// Demo scenes never join a real workspace, publish to MQTT or open a USB port.
export const integrated = document.body.classList.contains('desk-app');
export const simulated = integrated && new URL(location.href).searchParams.get('mode') === 'demo';
const sandboxRoom = simulated ? 'sim-' + crypto.randomUUID() : null;
export const localRoom = room => sandboxRoom || room;

// The two ports live in this document only. Use the same command / acknowledgement
// contract as the networked fan so the scene, not the slider, reports its output.
const ports = new EventTarget();
export function connectDemoFan({role, onState, onStatus, onCommand}) {
  const device = crypto.randomUUID();
  let seq = 0, closed = false;
  const receiveKind = role === 'viewer' ? 'command' : 'status';
  const receive = e => (onCommand || onStatus)(e.detail);
  ports.addEventListener(receiveKind, receive);
  queueMicrotask(() => { if (!closed) onState('connected'); });
  function post(kind, data) {
    if (closed) return false;
    const detail = { ...data, device, seq:++seq, t:Date.now() };
    queueMicrotask(() => {
      if (!closed) ports.dispatchEvent(new CustomEvent(kind, {detail}));
    });
    return detail;
  }
  return {
    device, get ready() { return !closed; },
    command: duty => post('command', {duty}),
    status: message => post('status', message),
    close() { closed = true; ports.removeEventListener(receiveKind, receive); }
  };
}

export function connectDemoAngle({onState, onAngle}) {
  const slider = document.getElementById('demo-angle');
  const restore = document.getElementById('demo-match');
  let reference = 15, atRest = Date.now(), ack = null;
  function emit() {
    const at = Date.now();
    const angleDeg = Number(slider.value);
    const ledGreen = Math.abs(angleDeg - reference) <= 3;
    const matched = at - atRest >= 2000 && ledGreen;
    onAngle({at, angleDeg, referenceDeg:reference, matched, stable:at - atRest >= 250,
      ledGreen, ledColor:ledGreen ? 'green' : 'red', ledOwner:'environment', ack, result:ack ? 'saved' : null});
  }
  function move() { atRest = Date.now(); emit(); }
  function returnToReference() { slider.value = reference; move(); }
  onState('connected');
  slider.addEventListener('input', move);
  restore.addEventListener('click', returnToReference);
  const timer = setInterval(emit, 200);
  emit();
  return {
    saveReference() {
      reference = Number(slider.value);
      atRest = Date.now();
      ack = crypto.randomUUID();
      return ack;
    },
    close() {
      clearInterval(timer);
      slider.removeEventListener('input', move);
      restore.removeEventListener('click', returnToReference);
    }
  };
}
