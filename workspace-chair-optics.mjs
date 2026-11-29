// A fixed reference patch on a visible, rigid part of the chair. All matching
// uses chair texture from the first frame, so a newly exposed surface cannot
// become the reference after an occlusion.
const R = 3;
const OFFSETS = [];
for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) OFFSETS.push([x, y]);
const COUNT = OFFSETS.length;

function validImage(gray) {
  return gray && Number.isInteger(gray.width) && Number.isInteger(gray.height) &&
    gray.width > 0 && gray.height > 0 && gray.data?.length === gray.width * gray.height;
}

function covered(x, y, radius, exclude) {
  if (!exclude) return false;
  for (const dy of [-radius, 0, radius]) for (const dx of [-radius, 0, radius]) {
    if (exclude(x + dx, y + dy)) return true;
  }
  return false;
}

function cornerScore(gray, x, y) {
  const {width, data} = gray;
  let xx = 0, xy = 0, yy = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const i = (y + dy) * width + x + dx;
    const gx = data[i + 1] - data[i - 1], gy = data[i + width] - data[i - width];
    xx += gx * gx;
    xy += gx * gy;
    yy += gy * gy;
  }
  return (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 50;
}

function template(gray, x, y) {
  const values = OFFSETS.map(([dx, dy]) => gray.data[(y + dy) * gray.width + x + dx]);
  const mean = values.reduce((a, b) => a + b, 0) / COUNT;
  const centered = values.map(value => value - mean);
  const energy = Math.sqrt(centered.reduce((total, v) => total + v * v, 0));
  if (energy < Math.sqrt(COUNT) * 7) return null;
  return Float32Array.from(centered, v => v / energy);
}

function distributed(points, roi) {
  if (points.length < 4) return false;
  const xs = points.map(p => (p.x - roi.x) / roi.w);
  const ys = points.map(p => (p.y - roi.y) / roi.h);
  const n = points.length;
  const mx = xs.reduce((a,b) => a+b, 0) / n, my = ys.reduce((a,b) => a+b, 0) / n;
  let xx = 0, xy = 0, yy = 0;
  for (let i = 0; i < n; i++) {
    xx += (xs[i] - mx) ** 2;
    xy += (xs[i] - mx) * (ys[i] - my);
    yy += (ys[i] - my) ** 2;
  }
  return Math.max(...xs) - Math.min(...xs) > .35 && Math.max(...ys) - Math.min(...ys) > .35 &&
    (xx * yy - xy * xy) / (n * n) > .00035;
}

function project(fit, p) {
  return {x: fit.a * p.x - fit.b * p.y + fit.tx, y: fit.b * p.x + fit.a * p.y + fit.ty};
}

function fitSimilarity(matches) {
  let cx = 0, cy = 0, nx = 0, ny = 0;
  for (const {base, x, y} of matches) { cx += base.x; cy += base.y; nx += x; ny += y; }
  cx /= matches.length; cy /= matches.length; nx /= matches.length; ny /= matches.length;
  let dot = 0, cross = 0, norm = 0;
  for (const {base, x, y} of matches) {
    const ux = base.x - cx, uy = base.y - cy;
    dot += ux * (x - nx) + uy * (y - ny);
    cross += ux * (y - ny) - uy * (x - nx);
    norm += ux * ux + uy * uy;
  }
  if (norm < 1) return null;
  const a = dot / norm, b = cross / norm;
  return {a, b, tx: nx - a * cx + b * cy, ty: ny - b * cx - a * cy};
}

function matchAnchor(gray, base, guess, scaledOffsets, radius, padding, exclude) {
  const {data, width, height} = gray;
  const gx = Math.round(guess.x), gy = Math.round(guess.y);
  const xmin = Math.max(padding, gx - radius), ymin = Math.max(padding, gy - radius);
  const xmax = Math.min(width - padding - 1, gx + radius), ymax = Math.min(height - padding - 1, gy + radius);
  if (xmin > xmax || ymin > ymax) return null;
  const length = xmax - xmin + 1;
  const scores = new Float32Array(length * (ymax - ymin + 1));
  let best = -1, bx = 0, by = 0;
  for (let y = ymin; y <= ymax; y++) for (let x = xmin; x <= xmax; x++) {
    const index = y * width + x;
    let maxScore = -1;
    for (const offsets of scaledOffsets) {
      let sum = 0, square = 0, dot = 0;
      for (let k = 0; k < COUNT; k++) {
        const v = data[index + offsets[k]];
        sum += v; square += v * v; dot += v * base.pattern[k];
      }
      const energy = square - sum * sum / COUNT;
      if (energy > COUNT * 20) maxScore = Math.max(maxScore, dot / Math.sqrt(energy));
    }
    scores[(y - ymin) * length + x - xmin] = maxScore;
    if (maxScore > best) { best = maxScore; bx = x; by = y; }
  }
  if (best < .76 || covered(bx, by, padding, exclude)) return null;
  for (let y = ymin; y <= ymax; y++) for (let x = xmin; x <= xmax; x++) {
    if (Math.abs(x - bx) <= 2 && Math.abs(y - by) <= 2) continue;
    if (scores[(y - ymin) * length + x - xmin] > best - .035) return null;
  }
  return {base, x: bx, y: by, score: best};
}

export class ChairOptics {
  select(gray, roi, exclude = null) {
    this.anchors = null;
    if (!validImage(gray) || !roi || ![roi.x, roi.y, roi.w, roi.h].every(Number.isFinite)) return false;
    const {width, height} = gray;
    const x0 = Math.max(0, Math.round(roi.x * width)), y0 = Math.max(0, Math.round(roi.y * height));
    const x1 = Math.min(width, Math.round((roi.x + roi.w) * width)), y1 = Math.min(height, Math.round((roi.y + roi.h) * height));
    const w = x1 - x0, h = y1 - y0;
    if (w < 22 || h < 22) return false;
    const cells = [];
    for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
      const xStart = Math.max(x0 + R, Math.floor(x0 + col * w / 4));
      const yStart = Math.max(y0 + R, Math.floor(y0 + row * h / 3));
      const xEnd = Math.min(x1 - R, Math.floor(x0 + (col + 1) * w / 4));
      const yEnd = Math.min(y1 - R, Math.floor(y0 + (row + 1) * h / 3));
      let choice = null;
      for (let y = yStart; y < yEnd; y += 2) for (let x = xStart; x < xEnd; x += 2) {
        const score = cornerScore(gray, x, y);
        if (score < 28 || (choice && choice.score >= score) || covered(x, y, R, exclude)) continue;
        const pattern = template(gray, x, y);
        if (pattern) choice = {x, y, score, pattern};
      }
      if (choice) cells.push(choice);
    }
    const anchors = [];
    for (const c of cells.sort((a,b) => b.score - a.score)) {
      if (anchors.every(p => Math.hypot(c.x - p.x, c.y - p.y) > 5)) anchors.push(c);
    }
    this.roi = {x: x0, y: y0, w, h};
    if (!distributed(anchors, this.roi)) return false;
    this.anchors = anchors;
    this.width = width;
    this.height = height;
    this.last = {a: 1, b: 0, tx: 0, ty: 0};
    return true;
  }

  track(gray, exclude = null) {
    if (!this.anchors) return {ratio: null, reason: 'unselected'};
    if (!validImage(gray) || gray.width !== this.width || gray.height !== this.height) return {ratio: null, reason: 'size-changed'};
    const {width, height} = gray;
    const previousScale = Math.hypot(this.last.a, this.last.b);
    const variants = [.86, 1, 1.18].map(factor => OFFSETS.map(([dx, dy]) => {
      const px = Math.round(factor * (this.last.a * dx - this.last.b * dy));
      const py = Math.round(factor * (this.last.b * dx + this.last.a * dy));
      return py * width + px;
    }));
    const scaledOffsets = variants.filter((v,i) => !variants.slice(0,i).some(other => other.every((k,j) => k === v[j])));
    const padding = Math.ceil(1.18 * R * (Math.abs(this.last.a) + Math.abs(this.last.b))) + 1;
    const radius = Math.min(15, Math.max(9, Math.round(Math.max(this.roi.w, this.roi.h) * .18)));
    const matches = this.anchors.map(base => matchAnchor(
      gray, base, project(this.last, base), scaledOffsets, radius, padding, exclude
    )).filter(Boolean);
    if (matches.length < 4) return {ratio: null, reason: 'lost'};
    const tolerance = Math.max(1.7, Math.min(3, .027 * Math.max(this.roi.w, this.roi.h)));
    let best = [], bestError = Infinity;
    for (let i = 0; i < matches.length; i++) for (let j = i + 1; j < matches.length; j++) {
      if (Math.hypot(matches[i].base.x - matches[j].base.x, matches[i].base.y - matches[j].base.y) < 9) continue;
      const fit = fitSimilarity([matches[i], matches[j]]);
      if (!fit) continue;
      const ratio = Math.hypot(fit.a, fit.b);
      if (ratio < .53 || ratio > 1.9 || ratio / previousScale < .72 || ratio / previousScale > 1.38 || Math.abs(Math.atan2(fit.b, fit.a)) > .42) continue;
      const inliers = [];
      let error = 0;
      for (const m of matches) {
        const p = project(fit, m.base);
        const d = Math.hypot(p.x - m.x, p.y - m.y);
        if (d <= tolerance) { inliers.push(m); error += d; }
      }
      if (inliers.length > best.length || (inliers.length === best.length && error < bestError)) {
        best = inliers; bestError = error;
      }
    }
    if (best.length < Math.max(4, Math.ceil(this.anchors.length * .42), Math.ceil(matches.length * .55)) ||
        !distributed(best.map(m => m.base), this.roi)) return {ratio: null, reason: 'ambiguous'};
    const fit = fitSimilarity(best);
    this.last = fit;
    const center = project(fit, {x: this.roi.x + this.roi.w / 2, y: this.roi.y + this.roi.h / 2});
    return {
      ratio: Math.hypot(fit.a, fit.b),
      center: {x: center.x / width, y: center.y / height},
      quality: best.reduce((sum, m) => sum + m.score, 0) / this.anchors.length,
      points: best.map(m => ({x: m.x / width, y: m.y / height}))
    };
  }
}
