const minimumConfidence = .6;

function visible(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 &&
    Number.isFinite(point.visibility) && point.visibility >= minimumConfidence &&
    (point.presence ?? 1) >= minimumConfidence;
}

function profileObservation(poses, width, height) {
  if (poses?.length !== 1 || !Number.isFinite(width) || !Number.isFinite(height) ||
      width <= 0 || height <= 0) return null;
  const landmarks = poses[0];
  const nose = landmarks?.[0];
  if (!visible(nose)) return null;

  const ears = [landmarks[7], landmarks[8]].filter(visible);
  if (!ears.length) return null;
  // For a side profile the nose extends beyond the ears along the image x axis.
  // A front-facing or ambiguous head must not supply a forward direction.
  const facing = Math.sign(nose.x - ears[0].x);
  if (!facing || ears.some(ear => Math.sign(nose.x - ear.x) !== facing)) return null;
  const sides = [
    {eye:landmarks[2], ear:landmarks[7], shoulder:landmarks[11]},
    {eye:landmarks[5], ear:landmarks[8], shoulder:landmarks[12]}
  ].filter(({eye, ear, shoulder}) => visible(eye) && visible(ear) && visible(shoulder));
  if (!sides.length) return null;

  // When only one side is visible, reject a frontal or near-frontal view using
  // the other shoulder / eye if available, instead of trusting one ear alone.
  if (ears.length === 1) {
    const [left, right] = [landmarks[11], landmarks[12]];
    const eyePair = [landmarks[2], landmarks[5]];
    const profileShoulders = visible(left) && visible(right) &&
      Number.isFinite(left.z) && Number.isFinite(right.z) &&
      Math.abs(left.z-right.z) > 1.5 * Math.abs(left.x-right.x);
    const profileEyes = eyePair.every(visible) &&
      Math.abs(eyePair[0].x-eyePair[1].x) < .65 * Math.abs(nose.x-ears[0].x);
    if (!profileShoulders && !profileEyes) return null;
  }

  let sum = 0;
  for (const {eye, ear, shoulder} of sides) {
    const dx = (eye.x-shoulder.x)*width;
    const dy = (shoulder.y-eye.y)*height;
    const span = Math.hypot(dx,dy);
    if (span < 16 || dy <= 0 || Math.abs(nose.x-ear.x)*width < Math.max(3, span*.10)) return null;
    // Horizontal component of the shoulder-to-eye direction in the image.
    // This dimensionless ratio is invariant to uniform image scale and motion.
    sum += facing * dx / span;
  }
  return {facing, value:sum/sides.length};
}

const ACQUIRE_MS = 750, LOST_MS = 1500;
const median = values => {
  const sorted = [...values].sort((a,b) => a-b);
  const middle = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
};

export function createSidePostureTracker() {
  let baseline, facing, lastSeen, candidate, firstTime, recent, posture;
  function reset() {
    baseline=null; facing=0; lastSeen=null;
    candidate=[]; firstTime=null; recent=[]; posture='baseline';
  }
  reset();
  function sample(poses, width, height, now) {
    const observation = profileObservation(poses,width,height);
    if (!Number.isFinite(now) || (lastSeen !== null && (now<lastSeen || now-lastSeen>LOST_MS)) ||
        (observation && facing && observation.facing !== facing) || poses?.length>1) reset();
    if (!observation || !Number.isFinite(now)) {
      candidate=[]; firstTime=null; recent=[];
      return {quality:'no-pose',posture:null};
    }
    const {value} = observation;
    facing=observation.facing; lastSeen=now;
    if (baseline === null) {
      candidate.push(value);
      if (firstTime === null || Math.max(...candidate)-Math.min(...candidate)>.08) {
        firstTime=now; candidate=[value];
      }
      if (now-firstTime<ACQUIRE_MS || candidate.length<4) return {quality:'acquiring',posture:null};
      baseline=median(candidate); candidate=[];
    }
    recent.push(value);
    if (recent.length>3) recent.shift();
    const delta=median(recent)-baseline;
    const forwardLimit = posture === 'forward' ? .085 : .14;
    const backLimit = posture === 'back' ? -.085 : -.14;
    if (delta>forwardLimit) posture='forward';
    else if (delta<backLimit) posture='back';
    else posture='baseline';
    return {quality:'tracking',posture};
  }
  return {sample,reset};
}
