// Both spans are lengths measured in the image. Their ratios coincide when
// a person and a chair change apparent size by the same amount.
const STILL_BAND = Math.log(1.08);
const FULL_LEAN = Math.log(1.23);

function validEyeSpan(span) {
  return Number.isFinite(span) && span >= 0.018 && span <= 1;
}

// Signed, unitless upper-body animation cue for frames with hidden hips.
// The chair tracker supplies an independent scale from a user-selected patch.
export function seatedLeanCue(reading) {
  if (!reading?.calibrated || !reading.fresh) return null;
  const {faceSpan, referenceFaceSpan, chairRatio} = reading;
  if (!validEyeSpan(faceSpan) || !validEyeSpan(referenceFaceSpan) ||
      !Number.isFinite(chairRatio) || chairRatio <= 0) return null;

  const chairGrowth = Math.log(chairRatio);
  const relativeGrowth = Math.log(faceSpan / referenceFaceSpan) - chairGrowth;
  // A face usually sits closer to the camera than the backrest. Both can
  // translate together yet scale slightly differently as they approach.
  const noiseBand = STILL_BAND + 0.35 * Math.abs(chairGrowth);
  const excess = Math.abs(relativeGrowth) - noiseBand;
  if (excess <= 0) return 0;
  return Math.sign(relativeGrowth) * Math.min(1, excess / FULL_LEAN);
}
