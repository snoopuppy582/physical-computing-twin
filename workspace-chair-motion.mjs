// A visual scale ratio describes relative depth in a fixed webcam view.
// Scene displacement is a bounded animation gain, not a real-world measurement.
export class ChairMotion {
  constructor() {
    this.reference = null;
    this.samples = [];
    this.offsetZ = 0;
  }
  calibrate(faceSpan, angle) {
    this.reference = {faceSpan: Number.isFinite(faceSpan) ? faceSpan : null,
      angle: Number.isFinite(angle) ? angle : null};
    this.samples = [];
    this.offsetZ = 0;
  }
  observe(ratio, faceSpan, angle, now) {
    const ref = this.reference;
    if (!ref) return {state:'unconfigured', fresh:false, calibrated:false, offsetZ:null};
    const movingScreen = ref.angle !== null && (!Number.isFinite(angle) || Math.abs(angle - ref.angle) > 3);
    if (movingScreen || !Number.isFinite(ratio) || ratio < .53 || ratio > 1.9) {
      this.samples.length = 0;
      return {state: movingScreen ? 'camera-moved' : 'lost', fresh: false, calibrated: true, offsetZ:this.offsetZ};
    }
    const previous = this.samples.at(-1);
    if (previous && (now-previous.at > 2100 || now <= previous.at)) this.samples = [];
    this.samples.push({at:now, log:Math.log(ratio)});
    this.samples = this.samples.filter(s=>now-s.at <= 3500).slice(-6);
    if (this.samples.length < 2 || this.samples.length === 2 &&
        Math.abs(this.samples[0].log - this.samples[1].log) > .12) {
      return {state:'acquiring', fresh:false, calibrated:true, offsetZ:this.offsetZ};
    }
    let weight = 0, sum = 0;
    for (const sample of this.samples) {
      const w = Math.exp(-.5 * ((now-sample.at)/285) ** 2);
      sum += sample.log * w;
      weight += w;
    }
    const log = sum / weight;
    const threshold = this.offsetZ === 0 ? .045 : .027;
    this.offsetZ = Math.abs(log) <= threshold ? 0 : Math.max(-.18, Math.min(.18, log * .72));
    const faceCloser = this.offsetZ === 0 && Number.isFinite(ref.faceSpan) &&
      Number.isFinite(faceSpan) && faceSpan > ref.faceSpan * 1.13;
    const state = this.offsetZ > 0 ? 'nearer' : this.offsetZ < 0 ? 'farther' : faceCloser ? 'body-only' : 'stationary';
    return {state, fresh:true, calibrated:true, chairRatio:Math.exp(log), offsetZ:this.offsetZ,
      referenceFaceSpan:ref.faceSpan, faceSpan};
  }
}

// Exclude visible person landmarks from chair features. Below a clipped torso,
// keep the area between the two shoulders masked even when no hips are visible.
export function personExclusion(poses, width, height) {
  const shapes=[];
  for (const pose of poses ?? []) {
    const pt = i => {
      const p=pose?.[i];
      return p && (p.visibility ?? 1) > .4 && (p.presence ?? 1) > .45 && Number.isFinite(p.x) && Number.isFinite(p.y) &&
        p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 ? {x:p.x*width,y:p.y*height} : null;
    };
    const l=pt(11), r=pt(12), nose=pt(0);
    const shoulderSpan = l && r ? Math.max(16,Math.hypot(l.x-r.x,l.y-r.y)) : width*.25;
    if (nose) {
      const rx=shoulderSpan*.37, ry=shoulderSpan*.54;
      shapes.push((x,y)=>((x-nose.x)/rx)**2 + ((y-nose.y)/ry)**2 < 1);
    }
    if (l && r) {
      const lh=pt(23), rh=pt(24), pad=shoulderSpan*.045;
      const outer=[l.x,r.x,...[lh,rh].filter(Boolean).map(p=>p.x)];
      const left=Math.min(...outer)-pad, right=Math.max(...outer)+pad;
      const top=Math.min(l.y,r.y)-shoulderSpan*.12, bottom=lh&&rh ? Math.max(lh.y,rh.y)+pad : height;
      shapes.push((x,y)=>x>=left&&x<=right&&y>=top&&y<=bottom);
    }
    for (const [a,b] of [[11,13],[13,15],[12,14],[14,16]]) {
      const p=pt(a), q=pt(b);
      if (!p||!q) continue;
      const dx=q.x-p.x, dy=q.y-p.y, length=dx*dx+dy*dy || 1;
      const radius=shoulderSpan*.105;
      shapes.push((x,y)=>{
        const t=Math.max(0,Math.min(1,((x-p.x)*dx+(y-p.y)*dy)/length));
        return (x-p.x-t*dx)**2+(y-p.y-t*dy)**2 < radius**2;
      });
    }
  }
  return (x,y)=>shapes.some(hit=>hit(x,y));
}
