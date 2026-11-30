// Pose Landmarker indexes the index finger and pinky on each hand. The vector
// to their midpoint is a coarse direction in the image, not a clinical angle.
const handJoints = {left:[13, 15, 19, 17], right:[14, 16, 20, 18]};

function visible(p) {
  return p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) &&
    p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 &&
    p.visibility >= .65 && (p.presence ?? 1) >= .65;
}

export function palmMidpoint(landmarks, hand) {
  const [, , index, pinky] = handJoints[hand];
  const a = landmarks[index], b = landmarks[pinky];
  return {x:(a.x + b.x) / 2, y:(a.y + b.y) / 2, z:(a.z + b.z) / 2};
}

function projectedWrist(landmarks, hand, width, height) {
  if (!Object.hasOwn(handJoints, hand) || !(width > 0 && height > 0)) return null;
  const points = handJoints[hand].map(index => landmarks?.[index]);
  if (!points.every(visible)) return null;
  const [elbow, wrist] = points, center = palmMidpoint(landmarks, hand);
  const ax = (wrist.x - elbow.x) * width, ay = (wrist.y - elbow.y) * height;
  const bx = (center.x - wrist.x) * width, by = (center.y - wrist.y) * height;
  const forearm = Math.hypot(ax, ay), palm = Math.hypot(bx, by);
  const forearmDepth = Math.abs(wrist.z - elbow.z) * width;
  const palmDepth = Math.abs(center.z - wrist.z) * width;
  // When the arm points into the lens or the hand occupies very few pixels,
  // a small landmark error can reverse the apparent direction of the hand.
  if (forearm < 20 || palm < 9 || palm < .18 * forearm || palm > forearm ||
      forearmDepth > forearm || palmDepth > palm) return null;
  // This split only labels the visible image alignment. Its tolerance and the
  // persistence window below are display parameters, not ergonomic limits.
  const cosine = (ax * bx + ay * by) / (forearm * palm);
  return cosine >= Math.cos(25 * Math.PI / 180) ? 'aligned' : 'bent';
}

export function createWristAlignmentTracker() {
  let candidate, start, count, previous, previousHand;
  function reset() { candidate = previous = previousHand = null; count = 0; }
  reset();
  return {reset, sample(landmarks, hand, width, height, now) {
    const value = projectedWrist(landmarks, hand, width, height);
    if (!value || !Number.isFinite(now)) { reset(); return null; }
    if (previous === null || now <= previous || now - previous > 1000 ||
        hand !== previousHand || value !== candidate) {
      candidate = value; start = now; count = 0;
    }
    previous = now; previousHand = hand; count++;
    return count >= 3 && now - start >= 180 ? value : null;
  }};
}
