const left = '#57f2bf', right = '#ffc75e', neutral = '#fff';
const chains = [
  [neutral,[7,2,0,5,8]], [neutral,[11,12]], [neutral,[23,24]],
  [left,[11,13,15]], [right,[12,14,16]], [left,[11,23,25,27,29,31,27]],
  [right,[12,24,26,28,30,32,28]], [left,[15,19]], [right,[16,20]]
];

function visible(p) {
  return p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
    p.x>=0 && p.x<=1 && p.y>=0 && p.y<=1;
}
function confidence(p) {
  return visible(p) ? Math.min(p.visibility ?? 0,p.presence ?? 1) : 0;
}
function level(score) {
  return score>=.55?'포착':score>=.35?'약함':'놓침';
}
export function rightArmStatus(points) {
  return [14,16].map(i=>level(confidence(points?.[i])));
}
export function packetArmStatus(landmarks) {
  return [14,16].map(i=>level(landmarks.find(p=>p[0]===i)?.[3] ?? 0));
}
export function showArmStatus(node,status) {
  const text='오른쪽 팔꿈치 '+status[0]+'　/　손목 '+status[1];
  if(node.textContent!==text)node.textContent=text;
}
export function drawBody(ctx,w,h,points,mirror=false) {
  if(!points)return;
  const dot=i=>{
    const p=points[i];
    return confidence(p)>=.35 ? [(mirror?1-p.x:p.x)*w,p.y*h] : null;
  };
  ctx.save();
  const unit=w/640;
  ctx.lineCap='round'; ctx.lineJoin='round';
  const nodes=new Map();
  for(const [color,indices] of chains){
    let prev=null;
    for(const i of indices){
      const xy=dot(i);
      if(xy){
        nodes.set(i,color);
        if(prev){
          ctx.setLineDash(confidence(points[i])<.55 || confidence(points[prev.i])<.55 ? [4*unit,5*unit]:[]);
          ctx.beginPath();ctx.moveTo(...prev.xy);ctx.lineTo(...xy);
          ctx.strokeStyle='#152320';ctx.lineWidth=5*unit;ctx.stroke();
          ctx.strokeStyle=color;ctx.lineWidth=2.6*unit;ctx.stroke();
        }
      }
      prev=xy?{xy,i}:null;
    }
  }
  ctx.setLineDash([]);
  for(const [i,color] of nodes){
    const [x,y]=dot(i),radius=(i===14||i===16?6:3)*unit;
    ctx.beginPath();
    if(i===16)ctx.rect(x-radius,y-radius,radius*2,radius*2);
    else ctx.arc(x,y,radius,0,Math.PI*2);
    ctx.fillStyle=confidence(points[i])>=.55?color:'#333';
    ctx.fill();ctx.strokeStyle=confidence(points[i])>=.55?'#17211b':color;ctx.lineWidth=1.8*unit;ctx.stroke();
  }
  ctx.restore();
}
