import {readFileSync} from 'node:fs';
import {describeDeskFrame} from '../workspace-map-describe.mjs';

const [file, width, height, mask] = process.argv.slice(2);
process.stdout.write(JSON.stringify(describeDeskFrame(readFileSync(file), Number(width), Number(height),
  mask ? readFileSync(mask) : null)));
