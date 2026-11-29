export const SAMPLE_URL = 'http://127.0.0.1:47831/temperatures';
export const SAMPLE_FRESH_MS = 9000;
export const DEFAULT_THRESHOLD = 75;
export const RELEASE_MARGIN = 3;

export function validThreshold(value) {
  return Number.isInteger(value) && value >= 40 && value <= 95;
}

function liveTemperature(value, at, now) {
  if (!Number.isFinite(value) || value < 0 || value > 140 || !Number.isSafeInteger(at)) return null;
  return now - at <= SAMPLE_FRESH_MS && at <= now + 1000 ? value : null;
}

export function liveTemperatures(sample, now = Date.now()) {
  const cpu = liveTemperature(sample?.cpuC, sample?.cpuAt, now);
  const gpu = liveTemperature(sample?.gpuC, sample?.gpuAt, now);
  const lastAt = Math.max(cpu === null ? 0 : sample.cpuAt, gpu === null ? 0 : sample.gpuAt);
  return { cpu, gpu, lastAt };
}

// No fresh sensor means there is no automatic output to request.
export function automaticDuty({cpu, gpu}, threshold, previousDuty) {
  if (cpu === null && gpu === null) return null;
  const hottest = Math.max(cpu ?? -Infinity, gpu ?? -Infinity);
  if (hottest >= threshold) return 100;
  if (previousDuty === 100 && hottest > threshold - RELEASE_MARGIN) return 100;
  return 35;
}
