import { Vector3 } from './vendor/three/three.module.js';
import { isArmPointVisible } from './workspace-arm-landmarks.mjs';
import {mapDirection} from './workspace-map-pose.mjs';

function imagePoint(frame, index) {
  const p = frame?.landmarks?.[index];
  if (!isArmPointVisible(p)) return null;
  const aspect = Number.isFinite(frame.aspect) && frame.aspect > 0 ? frame.aspect : 1;
  return new Vector3(p.x * aspect, -p.y, 0);
}

function worldPoint(frame, index) {
  const p = frame?.worldLandmarks?.[index];
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite) ||
      (p.visibility ?? 1) < .45 || (p.presence ?? 1) < .55) return null;
  return new Vector3(p.x, -p.y, -p.z);
}

// Preserve the direction visible on camera, even if the monocular model
// misjudges depth. Depth is only taken from a plausible world-space segment.
function observedDirection(frame, start, end, metersPerImageHeight, boneLength) {
  const a = imagePoint(frame, start), b = imagePoint(frame, end);
  if (!a || !b) return null;
  const line = b.sub(a);
  const worldA = worldPoint(frame, start), worldB = worldPoint(frame, end);
  const worldLine = worldA && worldB ? worldB.sub(worldA) : null;
  const length = worldLine?.length() ?? 0;
  const measured = length >= .035 && length <= .8 ? worldLine.divideScalar(length) : null;
  const screenLength = line.length();
  if (screenLength < .012) return measured;
  line.normalize();
  if (!measured) return line;
  // A segment spanning most of its length in the image cannot also point
  // straight into the lens. Use a conservative bound for perspective.
  const projection = metersPerImageHeight && boneLength
    ? Math.min(.96, .8 * screenLength * metersPerImageHeight / boneLength) : 0;
  const maxDepth = Math.sqrt(1 - projection * projection);
  const depth = Math.max(-maxDepth, Math.min(maxDepth, measured.z));
  return line.multiplyScalar(Math.sqrt(Math.max(0, 1 - depth * depth))).setZ(depth);
}

// When a sleeve hides only the elbow, two visible endpoints still constrain
// the arm. Choose the outward elbow solution for the avatar's bone lengths.
function elbowFromWrist(frame, side, upperLength, forearmLength, metersPerImageHeight, mapped) {
  const s = 11 + side, w = 15 + side;
  const shoulder = imagePoint(frame, s);
  const wrist = imagePoint(frame, w);
  const spatial=mapped?.has(s) && mapped.has(w);
  if (!spatial && (!shoulder || !wrist || !metersPerImageHeight)) return null;
  const target = spatial ? mapped.get(w).clone().sub(mapped.get(s)) : wrist.sub(shoulder).multiplyScalar(metersPerImageHeight);
  const worldS = worldPoint(frame, s), worldW = worldPoint(frame, w);
  if (!spatial && worldS && worldW) target.z = Math.max(-.5, Math.min(.5, worldW.z - worldS.z));
  if (target.length() < .04) return null;
  const distance = Math.max(Math.abs(upperLength - forearmLength) + .001,
    Math.min(upperLength + forearmLength - .001, target.length()));
  const axis = target.normalize();
  const along = (upperLength ** 2 - forearmLength ** 2 + distance ** 2) / (2 * distance);
  const spread = Math.sqrt(Math.max(0, upperLength ** 2 - along ** 2));
  const pole = new Vector3(side === 0 ? .7 : -.7, -.75, -.35);
  pole.addScaledVector(axis, -pole.dot(axis));
  if (pole.lengthSq() < .0001) pole.set(0, 0, 1).addScaledVector(axis, -axis.z);
  const elbow = axis.clone().multiplyScalar(along).addScaledVector(pole.normalize(), spread);
  return {upper: elbow.clone().normalize(), forearm: axis.multiplyScalar(distance).sub(elbow).normalize()};
}

export function armDirections(frame, side, upperLength, forearmLength, shoulderBreadth, mappedPoints) {
  const s = 11 + side, e = 13 + side, w = 15 + side;
  const left = imagePoint(frame, 11), right = imagePoint(frame, 12);
  const span = left && right ? left.distanceTo(right) : 0;
  const scale = span > .10 ? shoulderBreadth / span : null;
  const upper = mapDirection(mappedPoints,s,e) || observedDirection(frame, s, e, scale, upperLength);
  const mappedForearm = mapDirection(mappedPoints,e,w);
  const forearm = mappedForearm || observedDirection(frame, e, w, scale, forearmLength);
  const inferred = (!upper || !forearm) && elbowFromWrist(frame, side, upperLength, forearmLength, scale, mappedPoints);
  return {
    wristInput: inferred ? (mappedPoints?.has(s)&&mappedPoints.has(w)?'map':'front') :
      mappedForearm ? 'map' : forearm ? 'front' : null,
    elbowEstimated:Boolean(inferred),
    upper: inferred?.upper || upper || null,
    forearm: inferred?.forearm || forearm || null,
    hand: observedDirection(frame, w, 19 + side)
  };
}
