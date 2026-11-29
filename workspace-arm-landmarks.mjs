// MediaPipe labels left/right from the subject's point of view. The camera
// preview mirrors these coordinates for display; the rig receives the originals.
export const armJoints = {
  left: [11, 13, 15],
  right: [12, 14, 16]
};

export function isArmPointDetected(point) {
  return Boolean(point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    (point.visibility ?? 0) >= .45 && (point.presence ?? 1) >= .55);
}

export function isArmPointVisible(point) {
  return isArmPointDetected(point) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}
