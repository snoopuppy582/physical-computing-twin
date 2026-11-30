function inFrame(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}

function confidence(point) {
  if (!inFrame(point)) return 0;
  const visibility = point.visibility, presence = point.presence ?? 1;
  if (!Number.isFinite(visibility) || !Number.isFinite(presence)) return 0;
  return Math.min(visibility, presence);
}

// Side-on, the near eye is observable even when the far eye disappears.
// MediaPipe's normalized z decreases toward the camera. Use depth only to
// choose between two similarly reliable detections, never to measure cm.
export function selectSideEye(poses) {
  if (!Array.isArray(poses) || poses.length !== 1 || !Array.isArray(poses[0])) return null;
  const face = poses[0];
  const supported = (eye, ear) => confidence(eye) >= .6 &&
    Math.max(confidence(face[0]), confidence(ear)) >= .6;
  const eyes = [face[2], face[5]].filter((eye, i) => supported(eye, face[7 + i]));
  if (!eyes.length) return null;
  let chosen = eyes[0];
  if (eyes.length === 2) {
    const other = eyes[1], delta = confidence(other) - confidence(chosen);
    if (Math.abs(delta) <= .1 && Number.isFinite(chosen.z) && Number.isFinite(other.z) && chosen.z !== other.z) {
      chosen = other.z < chosen.z ? other : chosen;
    } else if (delta > 0) {
      chosen = other;
    }
  }
  return {x: chosen.x, y: chosen.y};
}

function pixelLength(a, b, width, height) {
  if (!inFrame(a) || !inFrame(b) || !Number.isFinite(width) || !Number.isFinite(height) ||
      width <= 0 || height <= 0) return null;
  return Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
}

export function referenceCmPerPixel(points, width, height, lengthCm) {
  if (!Array.isArray(points) || !Number.isFinite(lengthCm) || lengthCm < 5 || lengthCm > 100) return null;
  const pixels = pixelLength(points[0], points[1], width, height);
  // A very short reference amplifies each click's error over the whole image.
  if (pixels === null || pixels < Math.max(24, .04 * Math.max(width, height))) return null;
  return lengthCm / pixels;
}

export function sideDistanceCm(eye, screen, cmPerPixel, width, height) {
  if (!Number.isFinite(cmPerPixel) || cmPerPixel <= 0) return null;
  const pixels = pixelLength(eye, screen, width, height);
  if (pixels === null) return null;
  const cm = pixels * cmPerPixel;
  return cm <= 300 ? cm : null;
}
