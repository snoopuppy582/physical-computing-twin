// Upright corners and binary patch descriptors, shared by the atlas builder
// and the camera worker. No encoded or decoded camera pixels leave the device.
const RADIUS = 11;
const MAX_FEATURES = 190;

// Fixed, reproducible BRIEF sampling pattern. Smooth patches before comparison
// so differences in camera exposure and small splat rasterization artifacts
// do not directly become descriptor bits.
function makePattern() {
  let state = 0x74282181;
  function random() {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 4294967296;
  }
  const coordinate = () => Math.round((random() + random() - 1) * 9);
  const pattern = [];
  while (pattern.length < 128) {
    const a = [coordinate(), coordinate()], b = [coordinate(), coordinate()];
    if (Math.hypot(a[0]-b[0], a[1]-b[1]) >= 3) pattern.push([...a, ...b]);
  }
  return pattern;
}
const pattern = makePattern();

export function describeDeskFrame(gray, width, height, allowed) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || gray?.length !== width*height ||
      Math.min(width,height) < 40 || Math.max(width,height) > 1024) return [];
  const stride = width+1, area = stride*(height+1);
  const image = new Int32Array(area);
  const xx = new Float64Array(area), yy = new Float64Array(area), xy = new Float64Array(area);
  for (let y=0; y<height; y++) {
    let sum=0, sx=0, sy=0, sxy=0;
    for (let x=0; x<width; x++) {
      const at=y*width+x, i=(y+1)*stride+x+1;
      const gx=x && x+1<width ? gray[at+1]-gray[at-1] : 0;
      const gy=y && y+1<height ? gray[at+width]-gray[at-width] : 0;
      sum+=gray[at]; sx+=gx*gx; sy+=gy*gy; sxy+=gx*gy;
      image[i]=sum+image[i-stride]; xx[i]=sx+xx[i-stride];
      yy[i]=sy+yy[i-stride]; xy[i]=sxy+xy[i-stride];
    }
  }
  const rectangle = (integral, x, y, radius) => {
    const a=(y-radius)*stride+x-radius, d=radius*2+1;
    return integral[a+d*stride+d]-integral[a+d]-integral[a+d*stride]+integral[a];
  };
  const response = new Float32Array(width*height);
  for (let y=RADIUS;y<height-RADIUS;y++) for (let x=RADIUS;x<width-RADIUS;x++) {
    const a=rectangle(xx,x,y,2), b=rectangle(xy,x,y,2), c=rectangle(yy,x,y,2);
    // The smaller eigenvalue selects corners and suppresses straight edges.
    response[y*width+x]=(a+c-Math.hypot(a-c,2*b))*.5;
  }
  const corners = [];
  for (let y=RADIUS+1;y<height-RADIUS-1;y++) for (let x=RADIUS+1;x<width-RADIUS-1;x++) {
    const at=y*width+x, s=response[at];
    if (s<850 || (allowed && !allowed[at])) continue;
    if (response[at-1]>=s || response[at+1]>s || response[at-width]>=s || response[at+width]>s ||
        response[at-width-1]>=s || response[at-width+1]>=s || response[at+width-1]>s || response[at+width+1]>s) continue;
    corners.push({x,y,score:Math.round(s)});
  }
  corners.sort((a,b)=>b.score-a.score);
  const occupied = new Uint8Array(width*height), cellSize=30;
  const cellsWide=Math.ceil(width/cellSize), cells=new Uint8Array(cellsWide*Math.ceil(height/cellSize));
  const points=[];
  for (const corner of corners) {
    const {x,y}=corner, tile=Math.floor(y/cellSize)*cellsWide+Math.floor(x/cellSize);
    if (occupied[y*width+x] || cells[tile]>=8) continue;
    cells[tile]++;
    for (let row=y-4;row<=y+4;row++) occupied.fill(1,row*width+x-4,row*width+x+5);
    const d = [0,0,0,0];
    for (let bit=0;bit<128;bit++) {
      const [ax,ay,bx,by]=pattern[bit];
      if (rectangle(image,x+ax,y+ay,2)<rectangle(image,x+bx,y+by,2)) {
        const word=bit>>>5;
        d[word]=(d[word] | (1<<(bit&31))) >>> 0;
      }
    }
    points.push({...corner,d});
    if (points.length === MAX_FEATURES) break;
  }
  return points;
}
