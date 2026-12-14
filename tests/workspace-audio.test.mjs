import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AngleReturn, createWorkspaceAudio} from '../workspace-audio.mjs';

const outside = {angleDeg:12, referenceDeg:0, matched:false, stable:true,
  ledOwner:'environment', ledGreen:false, device:'boot1', ack:null};
const green = {...outside, angleDeg:1, matched:true, ledGreen:true};
const holding = {...outside, angleDeg:2, ledGreen:true};

function observe(gate, values, at, now=at) {
  return gate.observe({...values, at}, now);
}

test('only rings on a measured return followed by the real green LED, once', () => {
  const gate = new AngleReturn();
  const incoming = [green, green, holding, green, outside, outside, holding, green, green, outside, green];
  assert.deepEqual(incoming.map((p,i) => observe(gate,p,200*i)),
    [false,false,false,false,false,false,false,true,false,false,false]);
  // An actual 2° difference crossing the ±180° seam is inside tolerance.
  assert.equal(observe(gate,{...outside,referenceDeg:-179,angleDeg:166},2400),false);
  assert.equal(observe(gate,{...outside,referenceDeg:-179,angleDeg:166},2600),false);
  assert.equal(observe(gate,{...green,referenceDeg:-179,angleDeg:179},4800),true);
});

test('reconnect, command, missing reference, other LED owner or changed boot cannot replay a match', () => {
  for (const invalid of [{angleDeg:null}, {referenceDeg:null}, {ledOwner:'flight'}, {ledOwner:'none'}]) {
    const gate = new AngleReturn();
    observe(gate,outside,100);
    assert.equal(observe(gate,{...green,...invalid},300),false);
    assert.equal(observe(gate,green,450),false);
  }
  for (const changed of [{ack:'resaved'}, {device:'boot2'}, {referenceDeg:1}]) {
    const gate = new AngleReturn();
    observe(gate,outside,100);
    assert.equal(observe(gate,{...green,...changed},300),false);
  }
  const gate = new AngleReturn();
  observe(gate,outside,100);
  gate.reset();
  assert.equal(observe(gate,green,200),false);
});

test('stale, duplicate, out-of-order and inconsistent samples never sound', () => {
  const gate = new AngleReturn();
  observe(gate,{...outside,seq:6},1000);
  assert.equal(observe(gate,{...green,seq:7},1000),false);
  assert.equal(observe(gate,{...green,seq:5},1100),false);
  assert.equal(observe(gate,{...green,seq:7},1200),false);
  assert.equal(observe(gate,green,7500),false);
  observe(gate,outside,7800);
  assert.equal(observe(gate,green,8000,15000),false);
  assert.equal(observe(gate,green,15200),false);
  for (const falseGreen of [{ledGreen:false},{matched:false},{stable:false},{angleDeg:13}]) {
    observe(gate,outside,15400);
    assert.equal(observe(gate,{...green,...falseGreen},15600),false);
    gate.reset();
  }
});

function fixture({fetchStream, rejectUnlock = false} = {}) {
  const log = {created:0, requests:0, decodes:0, closed:0, loops:[], tones:[]};
  const node = () => ({connect(){},disconnect(){}});
  const context = {
    state:'suspended', currentTime:1, destination:node(),
    async resume() {
      if (rejectUnlock) throw new Error('permission');
      this.state='running';
    },
    async close() {log.closed++; this.state='closed';},
    async decodeAudioData() {log.decodes++;return {};},
    createGain() {return {...node(),gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}}};},
    createBufferSource() {
      const src = {...node(), start(){this.playing=true;}, stop(){this.playing=false;}};
      log.loops.push(src);
      return src;
    },
    createOscillator() {
      const osc = {...node(),frequency:{},start(){},stop(at){this.stopAt=at;}};
      log.tones.push(osc);
      return osc;
    }
  };
  const response = {ok:true, async arrayBuffer(){return new ArrayBuffer(4);}};
  const engine = createWorkspaceAudio({
    createContext(){log.created++;return context;},
    fetchStream(...args){log.requests++;return fetchStream ? fetchStream(...args):Promise.resolve(response);}
  });
  return {log,engine,response};
}

test('opt-in ambience loops, mute stops immediately and unmute reuses decoded data', async () => {
  const {log, engine} = fixture();
  engine.updateAngle({...green,at:100},100);
  assert.equal(log.created,0);
  await engine.setCue(true);
  assert.equal(log.requests,0);
  await engine.setStream(true);
  assert.equal(log.loops[0].loop,true);
  assert.equal(log.loops[0].playing,true);
  engine.updateAngle({...outside,at:100},100);
  engine.updateAngle({...outside,at:300},300);
  engine.updateAngle({...holding,at:500},500);
  engine.updateAngle({...green,at:2500},2500);
  assert.deepEqual(log.tones.map(n => n.type),['sine','sine']);
  assert.ok(log.tones[1].frequency.value > log.tones[0].frequency.value);
  const muting = engine.setMuted(true);
  assert.equal(log.loops[0].playing,false);
  assert.equal(log.tones[1].stopAt,undefined);
  await muting;
  engine.updateAngle({...outside,at:500},500);
  assert.equal(engine.state.stream,true);
  await engine.setMuted(false);
  engine.updateAngle({...green,at:700},700);
  assert.equal(log.tones.length,2);
  assert.equal(log.loops[1].playing,true);
  assert.equal(log.requests,1);
  assert.equal(log.decodes,1);
  engine.dispose();
  assert.equal(log.loops[1].playing,false);
  assert.equal(log.closed,1);
});

test('turning off during a download prevents late playback', async () => {
  let resolve, signal;
  const {log, engine, response} = fixture({fetchStream:(_,opts) => {
    signal=opts.signal;
    return new Promise(done => {resolve=done;});
  }});
  const loading=engine.setStream(true);
  await Promise.resolve();
  assert.equal(engine.state.loading,true);
  await engine.setStream(false);
  assert.equal(signal.aborted,true);
  resolve(response);
  await loading;
  assert.equal(engine.state.loading,false);
  assert.equal(log.loops.length,0);
  assert.equal(log.decodes,0);
  engine.dispose();
});

test('failed fetch and blocked audio can be disabled and show actionable errors', async () => {
  const {engine,log} = fixture({fetchStream:async () => ({ok:false})});
  await engine.setStream(true);
  assert.equal(engine.state.stream,false);
  assert.match(engine.state.error,/시냇물/);
  assert.equal(log.loops.length,0);
  engine.dispose();
  const rejected=fixture({rejectUnlock:true});
  await rejected.engine.setCue(true);
  assert.equal(rejected.engine.state.cue,false);
  assert.match(rejected.engine.state.error,/확인음/);
  assert.equal(rejected.log.requests,0);
  rejected.engine.dispose();
});

test('no cue from boundary noise, a single outlier, a transit, or saving the reference', () => {
  const gate = new AngleReturn();
  for(const [i,reading] of [green, {...outside,angleDeg:4}, {...outside,angleDeg:4},green,outside,holding,green,
    outside,outside,holding,{...green,ack:'new'}, {...green,ack:'new'}].entries()) {
    assert.equal(observe(gate,reading,200*i),false);
  }
});
