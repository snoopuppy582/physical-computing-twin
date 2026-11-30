const minimumConfidence = .6;

function visible(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 &&
    Number.isFinite(point.visibility) && point.visibility >= minimumConfidence &&
    (point.presence ?? 1) >= minimumConfidence;
}

function profileDirection(landmarks, width) {
  const nose = landmarks?.[0];
  if (!visible(nose)) return null;

  const ears = [landmarks[7], landmarks[8]].filter(visible);
  if (!ears.length) return null;
  // For a side profile the nose extends beyond the ears along the image x axis.
  // A front-facing or ambiguous head must not supply a forward direction.
  const facing = Math.sign(nose.x - ears[0].x);
  if (!facing || ears.some(ear => Math.sign(nose.x - ear.x) !== facing)) return null;
  if (ears.some(ear => Math.abs(nose.x-ear.x)*width < 4)) return null;
  const [left, right] = [landmarks[11], landmarks[12]];
  const twoShoulders = visible(left) && visible(right);
  if (twoShoulders && !(Math.abs(left.z-right.z) > Math.max(.01, 1.5 * Math.abs(left.x-right.x)))) return null;
  if (ears.length === 1) {
    const eyePair = [landmarks[2], landmarks[5]];
    const ear = ears[0], depth = Math.abs(nose.z - ear.z), span = Math.abs(nose.x - ear.x);
    const profileEyes = eyePair.every(visible) && Math.abs(eyePair[0].x-eyePair[1].x) < .65 * span;
    const eye = visible(landmarks[7]) ? eyePair[0] : eyePair[1];
    const eyeOffset = visible(eye) ? (eye.x - ear.x) * facing : 0;
    const nearFace = !eyePair.every(visible) && depth < 1.15 * span &&
      eyeOffset > .35 * span && eyeOffset < 1.15 * span;
    if (!profileEyes && !nearFace) return null;
  }
  return facing;
}

function profileObservation(poses, width, height) {
  if (poses?.length !== 1 || !Number.isFinite(width) || !Number.isFinite(height) ||
      width <= 0 || height <= 0) return null;
  const landmarks = poses[0];
  const facing = profileDirection(landmarks,width);
  if (!facing) return null;
  const nose = landmarks[0];
  const sides = [
    {key:'left', eye:landmarks[2], ear:landmarks[7], shoulder:landmarks[11]},
    {key:'right', eye:landmarks[5], ear:landmarks[8], shoulder:landmarks[12]}
  ].filter(({eye, ear, shoulder}) => visible(eye) && visible(ear) && visible(shoulder));
  if (!sides.length) return null;

  let sum = 0;
  for (const {ear, shoulder} of sides) {
    const dx = (ear.x-shoulder.x)*width;
    const dy = (shoulder.y-ear.y)*height;
    const span = Math.hypot(dx,dy);
    if (span < 16 || dy <= 0 || Math.abs(nose.x-ear.x)*width < Math.max(3, span*.10)) return null;
    // Horizontal component of the shoulder-to-ear direction in the image.
    // This dimensionless ratio is invariant to uniform image scale and motion.
    sum += facing * dx / span;
  }
  return {facing, source:sides.map(side=>side.key).join('-'), value:sum/sides.length};
}

const ACQUIRE_MS = 750, LOST_MS = 1500;
const median = values => {
  const sorted = [...values].sort((a,b) => a-b);
  const middle = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
};

function createReferenceTracker(observe) {
  let baseline, facing, source, lastSeen, candidate, firstTime, recent, posture;
  function reset() {
    baseline=null; facing=0; source=null; lastSeen=null;
    candidate=[]; firstTime=null; recent=[]; posture='baseline';
  }
  reset();
  function sample(poses, width, height, now) {
    const observation = observe(poses,width,height);
    if (!Number.isFinite(now) || (lastSeen !== null && (now<=lastSeen || now-lastSeen>LOST_MS)) ||
        (observation && source && (observation.source !== source || observation.facing !== facing)) ||
        poses?.length>1) reset();
    if (!observation || !Number.isFinite(now)) {
      candidate=[]; firstTime=null; recent=[];
      return {quality:'no-pose',posture:null};
    }
    const {value} = observation;
    facing=observation.facing; source=observation.source; lastSeen=now;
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

export const createSidePostureTracker = () => createReferenceTracker(profileObservation);

// The side image shows trunk inclination, not lumbar curvature or backrest
// contact. Use matching shoulder/hip pairs; if the set of visible pairs changes,
// acquire a new reference before comparing its direction.
export function createTorsoPostureTracker() {
  let lastFacing = null, lastSource = null, lastProfileAt = null;
  let frameTime = null;
  function clearOrientation() { lastFacing = lastSource = lastProfileAt = null; }
  const tracker = createReferenceTracker((poses, width, height) => {
    if (poses?.length !== 1 || !Number.isFinite(width) || !Number.isFinite(height) ||
        width <= 0 || height <= 0) return null;
    const lm = poses[0];
    const [ls, rs, lh, rh] = [11, 12, 23, 24].map(index => lm?.[index]);
    const pairs = [{key:'left',s:ls,h:lh},{key:'right',s:rs,h:rh}]
      .filter(pair=>visible(pair.s) && visible(pair.h));
    if (!pairs.length) return null;
    const up = pairs.reduce((sum,pair)=>sum + pair.h.y - pair.s.y,0) * height / pairs.length;
    const sideways = pairs.reduce((sum,pair)=>sum + pair.s.x - pair.h.x,0) * width / pairs.length;
    if (up < Math.max(32, height * .09)) return null;
    const bothShoulders = visible(ls) && visible(rs);
    if (bothShoulders && (!(Math.abs(ls.z-rs.z) > Math.max(.01, 1.5 * Math.abs(ls.x-rs.x))) ||
        Math.abs(ls.x-rs.x)*width > .34*up)) { clearOrientation(); tracker.reset(); return null; }
    if (visible(lh) && visible(rh) && Math.abs(lh.x-rh.x)*width > .34*up) {
      clearOrientation(); tracker.reset(); return null;
    }
    const source = pairs.map(pair=>pair.key).join('-') + (bothShoulders ? Math.sign(ls.z-rs.z) : '');
    if (source !== lastSource) clearOrientation();
    // The sign of "forward" comes from an observed side profile. A briefly
    // obscured face can keep its direction only while the body still faces
    // the same way. Camera coordinates are never assumed to be mirrored.
    const facing = profileDirection(lm,width);
    if (facing) { lastFacing = facing; lastSource = source; lastProfileAt = frameTime; }
    if (lastProfileAt === null || frameTime - lastProfileAt > LOST_MS) return null;
    return {source, facing:lastFacing, value:lastFacing * sideways / Math.hypot(sideways, up)};
  });
  function reset() { clearOrientation(); tracker.reset(); frameTime = null; }
  return {reset, sample(poses, width, height, now) {
    if (!Number.isFinite(now) || (frameTime !== null && (now <= frameTime || now - frameTime > LOST_MS)) ||
        poses?.length > 1) reset();
    frameTime = now;
    return tracker.sample(poses, width, height, now);
  }};
}
