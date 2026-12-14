import {liveTemperatures} from './cooler-thermal.mjs';

export const CH340 = {usbVendorId:0x1a86, usbProductId:0x7523};
export const isRelay = port => {
  const info = port.getInfo();
  return info.usbVendorId === CH340.usbVendorId && info.usbProductId === CH340.usbProductId;
};
export const MIN = 300, MAX = 3500, STEP = 100, HOME_COUNT = (MAX - MIN) / STEP;
export const validRPM = n => Number.isInteger(n) && n >= MIN && n <= MAX && n % STEP === 0;
// Adapted from Noctua's example duty curve. The extra 80 °C point is interpolated.
export const CURVE = [[0,700],[40,1400],[55,2100],[70,2500],[80,3000],[90,3500]];
const MARGIN = 3, WAIT = 5000, MAX_GAP = 3500;
const limit = rpm => Math.max(MIN, Math.min(MAX, rpm));
const band = temp => CURVE.findLastIndex(([start]) => temp >= start);

export class FanPlan {
  constructor(initial, demo = false) {
    if (initial !== null && !validRPM(initial)) throw RangeError('RPM');
    this.demo = demo;
    this.rpm = this.target = initial;
    this.remaining = initial === null ? HOME_COUNT : 0;
    this.automatic = true;
    this.pending = this.level = this.stamp = this.inFlight = null;
    this.cpuOK = false;
  }
  sample(data, now) {
    const {cpu} = liveTemperatures(data, now);
    const at = data?.cpuAt;
    this.cpuOK = cpu !== null && now - at <= MAX_GAP;
    if (!this.cpuOK || !this.automatic || this.remaining) {
      this.level = this.pending = this.stamp = null;
      if (this.automatic && !this.remaining) this.target = null;
      return;
    }
    if (at === this.stamp) return;
    if (this.stamp !== null && (at < this.stamp || at - this.stamp > MAX_GAP)) this.pending = null;
    this.stamp = at;
    let next = band(cpu);
    if (this.level !== null && next < this.level) next = Math.min(this.level, CURVE.findLastIndex(([start]) => cpu > start - MARGIN));
    if (next === this.level) {
      this.pending = null;
      return;
    }
    if (this.level !== null && cpu < 90) {
      const sign = Math.sign(next - this.level);
      if (this.pending?.sign !== sign) this.pending = {sign, at, next};
      // Only take the steps supported by every sample in the hold window.
      this.pending.next = sign > 0 ? Math.min(next,this.pending.next) : Math.max(next,this.pending.next);
      if (at - this.pending.at < WAIT) return;
      next = this.pending.next;
    }
    this.level = next;
    this.pending = null;
    this.target = CURVE[next][1];
    if (this.demo) this.rpm = this.target;
  }
  manual(step = 0) {
    if (this.remaining || ![-1,0,1].includes(step)) return;
    if (this.automatic) this.target = this.rpm + (this.inFlight?.step || 0) * STEP;
    this.automatic = false;
    this.level = this.pending = this.stamp = null;
    this.target = limit(this.target + step * STEP);
    if (this.demo) this.rpm = this.target;
  }
  auto() {
    if (!this.automatic) {
      this.automatic = true;
      this.target = this.level = this.pending = this.stamp = null;
    }
  }
  begin(now) {
    if (this.inFlight || this.demo) return null;
    if (this.automatic && !this.remaining && (this.stamp === null || now - this.stamp > MAX_GAP)) return null;
    const step = this.remaining ? 1 : this.target === null ? 0 : Math.sign(this.target - this.rpm);
    if (!step) return null;
    return this.inFlight = {step, automatic:this.automatic, homing:Boolean(this.remaining)};
  }
  complete() {
    const cmd = this.inFlight;
    this.inFlight = null;
    if (cmd.homing) {
      if (--this.remaining === 0) this.rpm = this.target = MAX;
    } else this.rpm = limit(this.rpm + cmd.step * STEP);
    return cmd;
  }
  state() {
    return {rpm:this.rpm, target:this.target, automatic:this.automatic, remaining:this.remaining,
      cpuOK:this.cpuOK, waiting:Boolean(this.pending)};
  }
}
