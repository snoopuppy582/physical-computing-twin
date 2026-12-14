import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mountDeskUSB } from '../desk-usb.mjs';

const down = [0xa0, 1, 1, 0xa2], up = [0xa0, 2, 1, 0xa3];
const off1 = [0xa0, 1, 0, 0xa1], off2 = [0xa0, 2, 0, 0xa2];
const settle = () => new Promise(resolve => setImmediate(resolve));

// No browser, serial permissions, or hardware. The fake writer records raw bytes.
function harness(t, { supported = true, busy = false, write } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const frames = [], events = [], buttons = {};
  const port = Object.assign(new EventTarget(), {
    async open(options) {
      if (busy) throw new Error('busy');
      this.options = options;
    },
    writable: { getWriter() {
      return {
        async write(bytes) { frames.push([...bytes]); await write?.(bytes); },
        releaseLock() { port.released = true; }
      };
    } },
    async close() { assert.ok(this.released); this.closed = true; }
  });
  const serial = { async requestPort() { port.requested = true; return port; } };
  const win = Object.assign(new EventTarget(), { navigator: supported ? { serial } : {} });
  const page = Object.assign(new EventTarget(), { defaultView: win, hidden: false });
  const element = Object.assign(new EventTarget(), {
    ownerDocument: page,
    querySelector(selector) {
      assert.ok(this.innerHTML.includes(selector.slice(1, -1)));
      const key = selector.split('"')[1];
      return buttons[key] ??= new EventTarget();
    }
  });
  element.addEventListener('desk-usb-status', event => {
    assert.equal(event.bubbles, true);
    events.push(event.detail);
  });
  const panel = mountDeskUSB(element);
  t.after(() => panel.dispose());
  async function click(key) {
    const button = buttons[key];
    if (button.disabled) return;
    if (key === 'auto') button.checked = !button.checked;
    button.dispatchEvent(new Event(key === 'auto' ? 'change' : 'click'));
    await settle();
  }
  async function enable() { await click('port'); await click('enable'); }
  async function tick(ms) { t.mock.timers.tick(ms); await settle(); }
  async function sample(cpu, gpu, count = 1, extra = {}) {
    for (let i = 0; i < count; i++) {
      await tick(1000);
      panel.update({ cpu, gpu, now: Date.now(), threshold: 75, ...extra });
      await settle();
    }
  }
  function visible(value) {
    page.hidden = !value;
    page.dispatchEvent(new Event('visibilitychange'));
  }
  return { frames, buttons, events, port, win, panel, click, enable, tick, sample, visible };
}

test('explicit port selection and activation precede any writing; no overlapping pulses', async t => {
  const h = harness(t);
  await h.sample(90, 90, 6);
  assert.equal(h.port.requested, undefined);
  await h.click('port');
  assert.deepEqual(h.port.options, { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' });
  assert.equal(h.buttons.plus.disabled, true);
  assert.deepEqual(h.frames, []);
  await h.click('enable');
  await h.click('plus');
  await h.click('minus');
  await h.tick(149);
  assert.deepEqual(h.frames, [off1, off2, up]);
  await h.tick(1);
  await h.click('plus');
  assert.deepEqual(h.frames, [off1, off2, up, off2]);
  assert.equal(h.events.at(-1).step, 1);
  await h.tick(450);
  await h.click('minus');
  await h.tick(150);
  assert.deepEqual(h.frames.slice(-2), [down, off1]);
  assert.equal(h.events.at(-1).step, -1);
  assert.match(h.events.at(-1).message, /수동 − 1회 전송/);
  await h.click('port');
  assert.ok(h.port.closed);
  assert.equal(h.events.at(-1).connected, false);
});

test('automatic steps wait for sustained heat, latch once and reverse only after cooling', async t => {
  const h = harness(t);
  await h.enable();
  await h.sample(80, 80, 7);
  await h.click('auto');
  assert.equal(h.events.at(-1).automatic, true);
  assert.equal(h.buttons.plus.disabled, true);
  await h.sample(70, 80, 5);
  await h.sample(70, 74);
  await h.sample(70, 75, 5);
  assert.deepEqual(h.frames, [off1, off2]);
  await h.sample(70, 75, 10);
  await h.sample(50, null, 8); // Missing hot GPU does not mean cooled GPU.
  await h.sample(50, 73, 8);
  await h.sample(50, 72, 5);
  assert.deepEqual(h.frames, [off1, off2, up, off2]);
  await h.sample(50, 72, 12);
  assert.deepEqual(h.frames, [off1, off2, up, off2, down, off1]);
});

test('a repeated sample, invalid sensor, tab suspension or changed threshold cannot complete a hold', async t => {
  const h = harness(t);
  await h.enable();
  await h.click('auto');
  await h.sample(85, null, 8, { cpuAt: Date.now() });
  await h.sample(NaN, 150, 2);
  await h.sample(80, null, 5);
  await h.sample(80, null, 2, { threshold: 79 });
  await h.tick(10000);
  await h.sample(80, null, 3, { threshold: 79 });
  h.visible(false);
  await h.sample(80, null, 10);
  h.visible(true);
  await h.sample(80, null, 6, { cpuAt: Date.now() - 100 });
  assert.deepEqual(h.frames, [off1, off2]);
  await h.sample(80, null, 6);
  assert.deepEqual(h.frames.at(-1), up);
  h.visible(false);
  await settle();
  assert.deepEqual(h.frames.at(-1), off2);
  assert.equal(h.events.at(-1).connected, true);
  h.visible(true);
  await h.sample(80, null, 8);
  assert.deepEqual(h.frames, [off1, off2, up, off2]);
});

test('stopping automatic control never sends a reverse step or repeats the previous step on resume', async t => {
  const h = harness(t);
  await h.enable();
  await h.click('auto');
  await h.sample(75, 68, 8);
  await h.click('auto');
  await h.sample(60, 60, 8);
  await h.click('auto');
  await h.sample(76, 78, 8);
  await h.sample(65, null, 8); // Second hot sensor must also cool down.
  assert.deepEqual(h.frames, [off1, off2, up, off2]);
  await h.sample(65, 65, 8);
  assert.deepEqual(h.frames.slice(-2), [down, off1]);
});

test('pagehide releases an active contact immediately and closes the port', async t => {
  const h = harness(t);
  await h.enable();
  await h.click('minus');
  h.win.dispatchEvent(new Event('pagehide'));
  await settle();
  assert.deepEqual(h.frames, [off1, off2, down, off1]);
  assert.equal(h.port.closed, true);
  assert.equal(h.events.at(-1).connected, false);
});

test('disposal before activation closes the port without transmitting any bytes', async t => {
  const h = harness(t);
  await h.click('port');
  await h.panel.dispose();
  assert.ok(h.port.closed);
  assert.deepEqual(h.frames, []);
});

test('failed activation still releases the other channel and blocks commands', async t => {
  const h = harness(t, { write(bytes) { if (bytes[1] === 1) throw new Error('release failed'); } });
  await h.enable();
  await h.click('plus');
  assert.deepEqual(h.frames, [off1, off2]);
  assert.ok(h.port.closed);
  assert.equal(h.buttons.auto.disabled, true);
});

test('a failed ON still attempts OFF, reports the error and does not retry', async t => {
  const h = harness(t, { write(bytes) { if (bytes[2]) throw new Error('write failed'); } });
  await h.enable();
  await h.click('plus');
  await h.sample(90, 90, 10);
  assert.deepEqual(h.frames, [off1, off2, up, off2]);
  assert.equal(h.port.closed, true);
  assert.match(h.events.at(-1).message, /전송 오류/);
});

test('a stalled ON queues OFF at 150ms, then times out without repeating', async t => {
  const h = harness(t, { write(bytes) { if (bytes[2]) return new Promise(() => {}); } });
  await h.enable();
  await h.click('plus');
  await h.tick(150);
  assert.deepEqual(h.frames, [off1, off2, up, off2]);
  await h.tick(850);
  assert.equal(h.port.closed, true);
  assert.equal(h.events.at(-1).connected, false);
});

test('unplugging cancels automatic control and never reconnects', async t => {
  const h = harness(t);
  await h.enable();
  await h.click('auto');
  h.port.dispatchEvent(new Event('disconnect'));
  await settle();
  await h.sample(80, 85, 12);
  assert.equal(h.events.at(-1).connected, false);
  assert.equal(h.buttons.auto.checked, false);
  assert.equal(h.frames.some(bytes => bytes[2]), false);
});

test('occupied ports do not enable real controls', async t => {
  const h = harness(t, { busy: true });
  await h.click('port');
  assert.match(h.events.at(-1).message, /연결 실패/);
  assert.equal(h.buttons.enable.disabled, true);
  assert.deepEqual(h.frames, []);
});

test('no Web Serial support leaves controls inert', t => {
  const h = harness(t, { supported: false });
  assert.equal(h.buttons.port.disabled, true);
  assert.equal(h.buttons.plus.disabled, true);
  assert.match(h.events.at(-1).message, /Chrome/);
});
