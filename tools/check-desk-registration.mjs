// Run build-desk-reference.py --holdouts <dir> first. All test images come from
// the public scan; they measure rendering consistency, not webcam precision.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {describeDeskFrame} from '../workspace-map-describe.mjs';
import {matchHomeMap} from '../workspace-map-match.mjs';

const folder = process.argv[2];
if (!folder) throw new Error('Pass the synthetic holdouts directory.');
const desk = new URL('../assets/desk/', import.meta.url);
const map = await readFile(new URL('room-no-chair.spz', desk));
const atlas = JSON.parse(await readFile(new URL('registration/desk-anchors.json', desk)));
const scanSha256 = createHash('sha256').update(map).digest('hex');
if (atlas.scanSha256 !== scanSha256) throw new Error('Atlas and deployed scan differ.');
const holdouts = JSON.parse(await readFile(join(folder, 'holdouts.json')));
const round = n => Number(n.toFixed(4));

async function evaluate(row, file, truth) {
  const width=row.width ?? holdouts.width, height=row.height ?? holdouts.height;
  const pixels = await readFile(join(folder, file));
  const features = describeDeskFrame(pixels, width, height);
  const result = matchHomeMap(features, atlas, {width, height});
  if (!result) return {id:row.id, matched:false};
  const displacement = Math.hypot(...result.center.map((n, i) => n - truth.cameraCenter[i]));
  const dot = truth.worldToCamera[2].slice(0,3).reduce((total, v, i) => total + v * result.projection[8+i], 0);
  return {id:row.id, matched:true, ref:result.refId, inliers:result.inliers,
    medianErrorPx:round(result.medianErrorPx), centerErrorMapUnits:round(displacement),
    forwardErrorDeg:round(Math.acos(Math.max(-1, Math.min(1, dot))) * 180/Math.PI)};
}
const source = [], shifted = [];
for (const row of holdouts.views) {
  const ref = atlas.views.find(v => v.id === row.id);
  if (ref) source.push(await evaluate(row, row.sourceFile, ref));
  shifted.push(await evaluate(row, row.file, row));
}
let aspect=[];
try {
  const rows=JSON.parse(await readFile(join(folder,'aspect-holdouts.json')));
  for (const row of rows) aspect.push(await evaluate(row,row.file,row));
} catch (error) {
  if (error.code!=='ENOENT') throw error;
}
console.log(JSON.stringify({scanSha256, referenceViews:atlas.views.length, source, shifted, aspect}, null, 2));
