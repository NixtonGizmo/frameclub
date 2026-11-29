import test from 'node:test';
import assert from 'node:assert/strict';
import {roomAPI} from '../backend/src/room-api.mjs';
const rows=new Map();
const store={async create(code,hostKey,state){rows.set(code,{hostKey,state,version:0});},async read(code){return structuredClone(rows.get(code));},async update(code,v,state){if(rows.get(code).version!==v)return false;rows.set(code,{...rows.get(code),version:v+1,state:structuredClone(state)});return true;}};
const origin='https://frameclub.test';
async function request(path,body){const r=await roomAPI(new Request(origin+path,body?{method:'POST',body:JSON.stringify(body)}:{}),store);return {status:r.status,data:await r.json()};}
test('shared playback, chat, invitation, session scoped signaling, leave and retry',async()=>{
 const {data:{code}}=await request('/api/rooms',{});assert.match(code,/^\d{6}$/);
 const path='/api/rooms/'+code;const a=crypto.randomUUID(),b=crypto.randomUUID(),sa=crypto.randomUUID(),sb=crypto.randomUUID();
 const post=(id,body)=>request(path,{participant:id,...body});
 assert.equal((await post(a,{action:'load',source:'https://youtu.be/abcdefghijk'})).status,403);
 await Promise.all([post(a,{action:'join',name:'A'}),post(b,{action:'join',name:'B'})]);
 assert.equal((await post(b,{action:'load',source:'https://youtu.be/abcdefghijk'})).status,200);
 const played=await post(b,{action:'playback',playing:true,position:0,op:'same'});assert.equal(played.data.playing,true);
 const skipped=await post(a,{action:'playback',playing:true,position:10,intent:'forward'});assert.match(skipped.data.messages.at(-1).text,/A skipped forward 10 seconds/);
 const paused=await post(b,{action:'playback',playing:false,position:10});assert.equal(paused.data.playing,false);
 assert.equal((await post(b,{action:'playback',playing:true,position:0,op:'same'})).data.playing,false);
 const started=await post(a,{action:'call',mode:'join',session:sa});const callId=started.data.callInvite.id;
 const joined=await post(b,{action:'call',mode:'join',session:sb,callId});assert.equal(Object.keys(joined.data.calls).length,2);
 const desc={type:'offer',sdp:'v=0\r\n'};assert.equal((await post(a,{action:'call',mode:'signal',session:sa,callId,to:b,toSession:sb,generation:'one',description:desc})).status,200);
 const forB=await request(path+'?participant='+b);assert.equal(forB.data.signals.length,1);assert.equal((await request(path+'?participant='+a)).data.signals.length,0);
 assert.equal((await post(b,{action:'call',mode:'heartbeat',session:crypto.randomUUID(),callId})).status,410);
 await post(a,{action:'call',mode:'leave',session:sa,callId});const left=await post(b,{action:'call',mode:'leave',session:sb,callId});assert.equal(left.data.callInvite,null);assert.deepEqual(left.data.signals,[]);
});
