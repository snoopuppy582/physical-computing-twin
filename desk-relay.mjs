const PRESS_MS = 150;
const DOWN_CHANNEL = 1;
const UP_CHANNEL = 2;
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

// LCUS-2 binary frames match desktop/cooler/lcus2_test.py.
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

export {UP_CHANNEL, DOWN_CHANNEL, releaseBoth, delay, pulse, withTimeout};
