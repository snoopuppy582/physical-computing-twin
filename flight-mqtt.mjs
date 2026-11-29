import {BROKERS,topics,makeReceiver,quaternionFields,PROTOCOL_VERSION,sessionFromHash} from './flight-core.mjs?v=1011-q2';

export function cloudHostname(value){
  const host=String(value||'').trim().toLowerCase();
  return host.length<=253&&/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+emqxsl\.com$/.test(host)?host:null;
}

export function viewerSession(hash){
  const session=sessionFromHash(hash);
  const params=new URLSearchParams(hash.replace(/^#/,''));
  if(params.get('broker')==='cloud'){
    return {room:session.room||'202611300001',broker:'cloud',host:cloudHostname(params.get('host'))};
  }
  return session;
}

export function ledTopic(room) {
  return topics(room).pose.replace(/\/pose$/, '/led');
}

export function ledRgb(roll) {
  if (!Number.isInteger(roll) || Math.abs(roll) > 60) return null;
  const strength = Math.abs(roll) / 60;
  const edge = Math.round(32 * strength);
  return [roll > 0 ? edge : 0, Math.round(32 * (1 - strength)), roll < 0 ? edge : 0];
}

// Every pose crosses an actual WebSocket MQTT broker; no browser-local bus.
export function connectFlight({room,broker='emqx',cloud,role,onState=()=>{},onPose=()=>{},onLatency=()=>{},onLedAck,onLedSubscription=()=>{},mqttLib=globalThis.mqtt}) {
  if(!mqttLib?.connect)throw new Error('MQTT를 불러오지 못했습니다. 새로고침해 주세요.');
  const channel=topics(room),receiver=makeReceiver(),device=`${role}-${crypto.randomUUID().slice(0,18)}`;
  const ownCloud=broker==='cloud';
  const commandTopic=ledTopic(room), statusTopic=commandTopic+'/status';
  const enableLed=ownCloud&&role==='viewer'&&typeof onLedAck==='function';
  let pendingLed=null, statusReady=false;
  const options={clientId:`flight-${device}`,clean:true,keepalive:20,reconnectPeriod:2000,connectTimeout:9000,queueQoSZero:false,resubscribe:false};
  let url=BROKERS[broker]?.url;
  if(ownCloud){
    const host=cloudHostname(cloud?.host);
    if(!host)
      throw new Error('배포 주소의 호스트 이름만 입력해 주세요 (…emqxsl.com).');
    if(role!=='viewer'||!cloud.username?.trim()||!cloud.password)throw new Error('MQTT 사용자 이름과 비밀번호를 입력해 주세요.');
    url=`wss://${host}:8084/mqtt`;
    options.username=cloud.username.trim();options.password=cloud.password;
  }
  let ready=false,ended=false,denied=false,seq=0,pingTimer=null;const probes=new Map();
  const client=mqttLib.connect(url,options);
  function state(value){
    ready=value==='connected';
    if(!ready){pendingLed=null;statusReady=false;}
    if(!ended)onState(value);
  }
  function clearProbes(){clearInterval(pingTimer);pingTimer=null;probes.clear();onLatency(null);}
  function deny(){denied=true;clearProbes();state('denied');client.end(true);}
  client.on('connect',()=>{
    if(ended||denied)return;state('subscribing');
    const wanted=ownCloud?[channel.pose]:role==='viewer'?[channel.pose,channel.pong]:[channel.ping];
    client.subscribe(wanted,{qos:0},(err,granted)=>{
      if(ended||!client.connected)return;
      if(err||!granted?.length||granted.some(g=>g.qos>=128)){if(ownCloud)deny();else state('error');return;}
      state('connected');clearProbes();
      if(enableLed){
        client.subscribe(statusTopic,{qos:0},(error, grants)=>{
          if(ended||!ready||!client.connected)return;
          statusReady=!error&&grants?.some(g=>g.topic===statusTopic&&g.qos<128)===true;
          onLedSubscription(statusReady);
        });
      }
      if(role==='viewer'&&!ownCloud)pingTimer=setInterval(()=>{
        if(!ready||!client.connected)return;
        const id=crypto.randomUUID();probes.set(id,performance.now());
        for(const [k,t] of probes)if(performance.now()-t>5000)probes.delete(k);
        client.publish(channel.ping,JSON.stringify({id}),{qos:0,retain:false});
      },2000);
    });
  });
  client.on('message',(topic,bytes,packet)=>{
    if(ended||!ready||packet?.retain)return;
    const raw=bytes.toString();if(raw.length>1600)return;
    if(role==='viewer'&&topic===channel.pose){const pose=receiver.accept(raw);if(pose&&(!ownCloud||pose.source==='sensor'))onPose(pose);}
    else if(enableLed&&statusReady&&topic===statusTopic&&pendingLed){
      let ack;try{ack=JSON.parse(raw);}catch{return;}
      const {message, sentAt}=pendingLed;
      if(performance.now()-sentAt>5000||ack?.v!==1||ack.id!==message.id||ack.roll!==message.roll)return;
      const expected=ledRgb(message.roll);
      if(!Number.isInteger(ack.pin)||ack.pin<0||ack.pin>48||!Array.isArray(ack.rgb)||ack.rgb.length!==3||
         !expected.every((value,i)=>value===ack.rgb[i]))return;
      pendingLed=null;
      onLedAck(ack);
    }
    else if(!ownCloud&&topic===(role==='viewer'?channel.pong:channel.ping)){
      let d;try{d=JSON.parse(raw);}catch{return;}
      if(typeof d?.id!=='string'||!/^[a-f0-9-]{36}$/.test(d.id))return;
      if(role==='sender')client.publish(channel.pong,JSON.stringify({id:d.id}),{qos:0,retain:false});
      else if(probes.has(d.id)){onLatency(Math.round(performance.now()-probes.get(d.id)));probes.delete(d.id);}
    }
  });
  for(const event of ['offline','close','reconnect'])client.on(event,()=>{if(!ended&&!denied){clearProbes();state('reconnecting');}});
  client.on('error',error=>{
    if(ended||denied)return;
    if(ownCloud&&[4,5,134,135].includes(error?.code))deny();else state('error');
  });onState('connecting');
  return {
    get ready(){return ready&&client.connected&&!ended;},get topic(){return channel.pose;},
    sendLed(roll){
      if(!enableLed||!ready||!client.connected||ended||!ledRgb(roll))return false;
      const message={v:1,id:crypto.randomUUID(),roll};
      pendingLed={message,sentAt:performance.now()};
      client.publish(commandTopic,JSON.stringify(message),{qos:0,retain:false});
      return message;
    },
    send(quaternion,source='sensor'){
      if(role!=='sender'||!ready||!client.connected||ended)return false;
      const fields=quaternionFields(quaternion);if(!fields)return false;
      const message={v:PROTOCOL_VERSION,...fields,source:source==='sensor'?'sensor':'manual',device,seq:++seq,t:Date.now()};
      client.publish(channel.pose,JSON.stringify(message),{qos:0,retain:false});return message;
    },
    close(){ended=true;ready=false;clearProbes();client.end(true);}
  };
}
