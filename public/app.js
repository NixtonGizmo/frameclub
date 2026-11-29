const $ = id => document.getElementById(id);
const roomId = new URLSearchParams(location.search).get('room');
const roomPath = '/api/rooms/' + encodeURIComponent(roomId || '');
const prefix = 'frameclub:'; 

const nameKey = prefix + 'nickname';
const pick = values => values[Math.floor(Math.random()*values.length)];
let nickname = sessionStorage.getItem(nameKey) || pick(['Blue','Moon','Sunny','Silver','Golden','Quiet']) + pick(['Fox','Bear','Owl','Panda','Wolf','Otter']) + Math.floor(100+Math.random()*900);
sessionStorage.setItem(nameKey, nickname);
const participantKey = prefix + 'participant:' + roomId;
const participant = sessionStorage.getItem(participantKey) || crypto.randomUUID();
sessionStorage.setItem(participantKey, participant);
let announced = false;
$('nickname').textContent = nickname;
$('edit-name').onclick = async () => {
  const value = prompt('Choose your username (1–24 characters)', nickname);
  if (value === null) return;
  const next = value.trim();
  if (!next || next.length > 24) return notice('Enter a name of 1–24 characters.');
  if (next === nickname) return;
  try {
    await action({action:'rename', participant, name:next});
    nickname = next;
    sessionStorage.setItem(nameKey, nickname);
    $('nickname').textContent = nickname;
  } catch (error) { notice(error.message); }
};
let personalVolume = Number(localStorage.getItem(prefix+'volume') ?? 75);
let personalMuted = sessionStorage.getItem(prefix+'muted') === 'true';
let state, media, youtube, youtubeReady, loaded, lastChat, polling = false, pending = false;
let clockOffset = 0, serverTime = 0, noticeTimer;
const video = $('video');
const join = $('join');
const setStatus = text => { $('room-status').textContent = text; };
const inviteURL = code => '/?room=' + encodeURIComponent(code);
function notice(message) {
  $('notice').hidden = false;
  $('notice').textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 3200);
}
async function api(path, body) {
  const options = body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {};
  const start = Date.now();
  const response = await fetch('https://frameclub-api.sgp.appwrite.run' + path, {...options,cache:'no-store',signal:AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined});
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed.'), {status:response.status});
  if (data.now && data.now >= serverTime) {
    serverTime = data.now;
    clockOffset = data.now - (start + Date.now()) / 2;
  }
  return data;
}
document.querySelectorAll('[data-join]').forEach(button => button.onclick = () => {
  $('join-error').textContent = '';
  join.showModal();
});
$('close').onclick = () => join.close();
document.querySelector('[data-create]').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const {code, hostKey: key} = await api('/api/rooms', {});
    localStorage.setItem(prefix + code, key);
    location.href = inviteURL(code);
  } catch (error) {
    notice(error.message);
  } finally { button.disabled = false; }
};
$('join-form').onsubmit = async event => {
  event.preventDefault();
  const input = $('code').value.trim();
  let code = input.toLowerCase();
  try { code = new URL(input, location.origin).searchParams.get('room') || code; } catch {}
  if (!/^(?:[0-9]{6}|[a-f0-9]{24})$/.test(code)) {
    $('join-error').textContent = 'Enter a valid invite link or room code.';
    return;
  }
  const button = event.currentTarget.querySelector('button.primary');
  button.disabled = true;
  try {
    await api('/api/rooms/' + code);
    location.href = inviteURL(code);
  } catch (error) {
    $('join-error').textContent = error.message;
  } finally { button.disabled = false; }
};
$('invite').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    notice('Invite link copied.');
  } catch {
    window.prompt('Copy this invite link', location.href);
  }
};
function renderChat(messages) {
  const tail = messages.at(-1)?.id;
  if (tail === lastChat) return;
  lastChat = tail;
  const list = $('messages');
  list.replaceChildren(...messages.map(message => {
    const row = document.createElement('li');
    if (message.kind === 'system') {
      row.className = 'system-message';
      row.textContent = message.text;
      return row;
    }
    const name = document.createElement('strong');
    name.textContent = message.name;
    row.append(name, document.createTextNode(message.text));
    return row;
  }));
  list.scrollTop = list.scrollHeight;
}
function youtubeAPI() {
  if (!youtubeReady) youtubeReady = new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => reject(new Error('Could not connect to YouTube.'));
    document.head.append(script);
  });
  return youtubeReady;
}
const native = {
  volume: (v,m) => {video.volume=v/100;video.muted=m;},
  time: () => video.currentTime, duration: () => video.duration,
  seek: seconds => { video.currentTime = seconds; },
  playing: () => !video.paused && !video.ended,
  play: () => video.play().catch(() => { $('play').textContent = 'Enable playback'; }),
  pause: () => video.pause(),
  mute: () => { video.muted = !video.muted; return video.muted; }
};
async function loadMedia(source, key) {
  youtube?.destroy();
  youtube = null;
  media = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  $('empty').hidden = !!source;
  video.hidden = source?.type !== 'file';
  $('youtube-box').hidden = source?.type !== 'youtube';
  $('controls').hidden = !source;
  $('fullscreen-center').hidden = !source;
  showOverlay();
  $('mute').textContent = personalMuted ? 'Unmute' : 'Mute';
  if (!source) return;
  if (source.type === 'file') {
    video.muted = personalMuted; video.volume = personalVolume/100;
    video.src = source.value;
    media = native;
    sync(true);
    return;
  }
  const YT = await youtubeAPI();
  if (key !== loaded) return;
  const mount = document.createElement('div');
  $('youtube-box').replaceChildren(mount);
  youtube = new YT.Player(mount, {
    videoId: source.value,
    playerVars: {controls:0, playsinline:1, rel:0, origin:location.origin},
    events: {
      onReady(event) {
        if (key !== loaded) return;
        const player = event.target;
        player.setVolume(personalVolume); if (personalMuted) player.mute(); else player.unMute();
        media = {
          volume: (v,m) => {player.setVolume(v);if(m)player.mute();else player.unMute();},
          time: () => player.getCurrentTime(), duration: () => player.getDuration(),
          seek: seconds => player.seekTo(seconds, true),
          playing: () => [1,3].includes(player.getPlayerState()),
          play: () => player.playVideo(), pause: () => player.pauseVideo(),
          mute: () => { if (player.isMuted()) { player.unMute(); return false; } player.mute(); return true; }
        };
        sync(true);
      },
      onError: () => setStatus('This YouTube video cannot play here. Try another link.'),
      onAutoplayBlocked: () => { $('play').textContent = 'Enable playback'; }
    }
  });
}
video.addEventListener('loadedmetadata', () => sync(true));
video.addEventListener('error', () => setStatus('This video could not be loaded. Check the link and format.'));
function sync(force = false) {
  if (!state || !media) return;
  const duration = media.duration();
  const expected = state.position + (state.playing ? Math.max(0, (Date.now() + clockOffset - state.updated)/1000) : 0);
  const target = duration ? Math.min(expected, duration) : expected;
  if (duration && Math.abs(media.time() - target) > (force ? .15 : 1.8)) media.seek(target);
  if (state.playing && (!duration || expected < duration)) {
    if (!media.playing()) media.play();
  } else if (media.playing()) media.pause();
}
function render(next) {
  if (state && next.version < state.version) return;
  const changed = state?.updated !== next.updated || state?.playing !== next.playing || state?.position !== next.position;
  state = next;
  if(typeof callUpdate==='function') callUpdate(next).catch(e=>notice(e.message));
  renderChat(next.messages);
  const key = JSON.stringify(next.video);
  if (key !== loaded) {
    loaded = key;
    loadMedia(next.video, key).catch(error => setStatus(error.message));
  } else if (!pending) sync(changed);
  if (changed && !pending) $('play').textContent = next.playing ? 'Pause' : 'Play';
}
async function poll() {
  if (polling) return;
  polling = true;
  try {
    render(await api(roomPath+'?participant='+encodeURIComponent(participant)));
    if (!announced) {
      await action({action:'join', participant, name:nickname});
      announced = true;
    }
    $('invite').disabled = false;
    if ($('room-status').dataset.connection === 'error') setStatus('');
    $('room-status').dataset.connection = 'ok';
  } catch (error) {
    setStatus(error.status === 404 ? error.message : 'Connection interrupted. Reconnecting…');
    $('room-status').dataset.connection = 'error';
    if (error.status === 404) {
      clearInterval(timer);
      $('invite').disabled = true;
      $('source-form').hidden = true;
      $('chat-form').hidden = true;
    }
  } finally { polling = false; }
}
async function action(body) {
  const payload={...body,participant,op:crypto.randomUUID()};
  let last;
  for(let i=0;i<3;i++) {
    try { const next=await api(roomPath,payload);render(next);return next; }
    catch(e){last=e;if(e.status && ![429,500,502,503,504].includes(e.status))throw e;await new Promise(r=>setTimeout(r,350*(i+1)));}
  }
  throw last;
}
$('source-form').onsubmit = async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    await action({action:'load', source:$('source').value});
    $('source').value = '';
    setStatus('');
  } catch (error) { setStatus(error.message); }
  finally { button.disabled = false; }
};
$('chat-form').onsubmit = async event => {
  event.preventDefault();
  const input = $('message');
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    await action({action:'message', text:input.value, name:nickname, participant});
    input.value = '';
  } catch (error) { notice(error.message); }
  finally { button.disabled = false; }
};
async function playback(playing, position, intent) {
  if (!announced || !media || pending) return;
  pending = true;
  try {
    if (Math.abs(media.time()-position) > .05) media.seek(position);
    if (playing) media.play(); else media.pause();
    $('play').textContent = playing ? 'Pause' : 'Play';
    const next = await action({action:'playback', playing, position, intent, videoKey:loaded});
    pending = false; render(next); sync(true);
  } catch (error) { setStatus(error.message); $('play').textContent=state.playing?'Pause':'Play'; sync(true); }
  finally { pending = false; }
}
$('play').onclick = () => {
  if (!media || pending) return;
  if (state.playing && $('play').textContent==='Enable playback') {media.play();$('play').textContent='Pause';return;}
  const time = media.time() >= media.duration() - .25 ? 0 : media.time();
  playback(!state.playing, time);
};
$('seek').onchange = () => playback(state.playing, Number($('seek').value),'seek');
function applyVolume(){
  media?.volume(personalVolume,personalMuted);
  $('volume').value=personalVolume;
  $('volume-label').textContent=personalVolume+'%';
  $('mute').textContent=personalMuted?'Unmute':'Mute';
}
$('volume').oninput=()=>{personalVolume=Number($('volume').value);personalMuted=false;localStorage.setItem(prefix+'volume',personalVolume);sessionStorage.setItem(prefix+'muted',false);applyVolume();};
$('mute').onclick=()=>{personalMuted=!personalMuted;sessionStorage.setItem(prefix+'muted',personalMuted);applyVolume();};
applyVolume();
$('sync').onclick=async()=>{try{render(await api(roomPath+'?participant='+encodeURIComponent(participant)));sync(true);notice('Synced to room');}catch(e){notice(e.message);}};
const playerShell = $('player-shell');
function fullscreenLabel(){const active=!!(document.fullscreenElement || document.webkitFullscreenElement || playerShell.classList.contains('mobile-fullscreen'));$('fullscreen').textContent=active?'Exit fullscreen':'Fullscreen';showOverlay();}
function fallbackFullscreen(active){playerShell.classList.toggle('mobile-fullscreen',active);document.body.classList.toggle('player-expanded',active);fullscreenLabel();}
$('fullscreen').onclick=async()=>{
 if(playerShell.classList.contains('mobile-fullscreen')){fallbackFullscreen(false);return;}
 try {
  if(document.fullscreenElement || document.webkitFullscreenElement){await (document.exitFullscreen || document.webkitExitFullscreen).call(document);return;}
  const request=playerShell.requestFullscreen || playerShell.webkitRequestFullscreen;
  if(request){await request.call(playerShell);fullscreenLabel();return;}
 } catch(e) { /* use full-window fallback */ }
 fallbackFullscreen(true);
};
for(const [id,delta] of [['back',-10],['forward',10]]) $(id).onclick=()=>{if(media&&state)playback(state.playing,Math.max(0,Math.min(media.duration()||86400,media.time()+delta)),delta>0?'forward':'back');};
$('stop').onclick=()=>playback(false,0,'stop');
for(const id of ['back','forward','stop']) $(id).hidden=false;
const formatTime = seconds => Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
let timer;
if (roomId) {
  $('home').hidden = true;
  $('room').hidden = false;
  document.body.classList.add('in-room'); $('room-invites').hidden=false; $('copy-code').textContent='Code: '+roomId; 
  $('source-form').hidden = false;
  $('seek').disabled = false;
  setStatus('Connecting to room…');
  timer = setInterval(poll, 1000);
  poll().then(() => { if (state && $('room-status').textContent === 'Connecting to room…') setStatus(''); });
  setInterval(() => {
    if (!media) return;
    const current = media.time() || 0;
    const length = media.duration() || 0;
    if (document.activeElement !== $('seek')) {
      $('seek').max = length || 1;
      $('seek').value = current;
    }
    $('time').value = formatTime(current);
    if (announced && !pending && state?.playing && length && current >= length - .15 && !media.playing()) playback(false, length, 'ended');
  }, 250);
}

// Audio-only mesh: explicit invitations, session-scoped signaling, ICE recovery.
let inCall=false, joining=false, callSession=null, callId=null, callTimer=null, micTrack=null, declined=null, callBusy=false, callDirty=false, ending=false, heartbeatBusy=false;
const peers=new Map();
const defaultIceServers=[{urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun1.l.google.com:19302'}];
let iceServers=[...defaultIceServers];
async function refreshIce(){try{const config=await api(roomPath+'/ice?participant='+encodeURIComponent(participant));iceServers=[...defaultIceServers,...(config.iceServers||[])];}catch(e){console.warn('TURN config unavailable',e);}}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function callButtons(){
 $('call-join').disabled=inCall||joining;
 $('call-mic').disabled=!inCall; $('call-leave').disabled=!inCall&&!joining;
 $('call-mic').textContent=micTrack?.enabled?'Mic on':'Mic off';
 $('call-join').textContent=joining?'Connecting…':inCall?'In call':state?.callInvite?'Join call':'☎ Call';
}
function closePeer(id){const p=peers.get(id);if(!p)return;peers.delete(id);p.pc.onconnectionstatechange=null;p.pc.close();p.element.remove();}
function updateCallStatus(){
 if(!inCall)return;
 const connected=[...peers.values()].filter(p=>p.pc.connectionState==='connected'||p.pc.iceConnectionState==='connected'||p.pc.iceConnectionState==='completed').length;
 const total=Object.keys(state?.calls||{}).filter(id=>id!==participant).length;
 const blocked=[...peers.values()].some(p=>p.blocked);
 $('enable-call-audio').hidden=!blocked;
 $('call-status').textContent=blocked?'Tap Enable audio to hear the call.':connected?`Connected to ${connected} of ${total} participant(s)`:total?'Connecting audio… (retrying if needed)':'Waiting for someone to join…';
}
function makePeer(id,session){
 const pc=new RTCPeerConnection({iceServers});
 const element=document.createElement('audio');element.autoplay=true;element.playsInline=true;
 const stream=new MediaStream();element.srcObject=stream;$('call-videos').append(element);
 const p={pc,element,session,generation:null,handled:null,started:Date.now(),blocked:false,working:false};peers.set(id,p);
 if(micTrack)pc.addTrack(micTrack);
 else pc.addTransceiver('audio',{direction:'sendrecv'});
 pc.ontrack=e=>{if(!stream.getTracks().some(t=>t.id===e.track.id))stream.addTrack(e.track);element.play().then(()=>{p.blocked=false;updateCallStatus();}).catch(()=>{p.blocked=true;updateCallStatus();});};
 pc.onconnectionstatechange=()=>{updateCallStatus();if(['failed','disconnected'].includes(pc.connectionState))p.failedAt ||=Date.now();else p.failedAt=null;};
 return p;
}
async function gather(pc){
 if(pc.iceGatheringState==='complete')return;
 await new Promise(resolve=>{let timer;const done=()=>{clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',check);resolve();};const check=()=>{if(pc.iceGatheringState==='complete')done();};pc.addEventListener('icegatheringstatechange',check);timer=setTimeout(done,5000);check();});
}
async function callAction(mode,extra={}){return action({action:'call',mode,session:callSession,callId,...extra});}
async function sendDescription(id,p){
 await gather(p.pc);
 if(!inCall||peers.get(id)!==p)return;
 const d=p.pc.localDescription;
 await callAction('signal',{to:id,toSession:p.session,generation:p.generation,description:{type:d.type,sdp:d.sdp}});
}
async function offer(id,p){
 if(p.working)return;p.working=true;
 try{p.generation=crypto.randomUUID();await p.pc.setLocalDescription(await p.pc.createOffer());await sendDescription(id,p);}
 finally{p.working=false;}
}
async function reconcileCall(next){
 const members=next.calls||{}, invite=next.callInvite;
 const active=Object.keys(members).filter(id=>id!==participant);
 const incoming=!inCall&&!joining&&active.length&&invite&&invite.id!==declined;
 $('incoming-call').hidden=!incoming;
 if(incoming)$('caller-name').textContent=invite.name+' started an audio call';
 callButtons();
 if(!inCall||joining||ending)return;
 if(!invite||invite.id!==callId||members[participant]?.session!==callSession){await recoverCall();return;}
 for(const [id,p] of peers)if(!members[id]||members[id].session!==p.session)closePeer(id);
 for(const id of active){
   let p=peers.get(id);
   const incomingSignal=(next.signals||[]).find(s=>s.from===id&&s.toSession===callSession&&s.fromSession===members[id].session);
   try{
    if(participant<id){
      if(p&&!p.working&&(p.failedAt&&Date.now()-p.failedAt>5000||!['connected','completed'].includes(p.pc.iceConnectionState)&&Date.now()-p.started>18000)){closePeer(id);p=null;}
      if(!p){p=makePeer(id,members[id].session);await offer(id,p);}
      if(incomingSignal?.description.type==='answer'&&incomingSignal.generation===p.generation&&p.handled!==incomingSignal.id){await p.pc.setRemoteDescription(incomingSignal.description);p.handled=incomingSignal.id;}
    }else if(incomingSignal?.description.type==='offer'){
      if(!p||p.generation!==incomingSignal.generation){closePeer(id);p=makePeer(id,members[id].session);p.generation=incomingSignal.generation;await p.pc.setRemoteDescription(incomingSignal.description);await p.pc.setLocalDescription(await p.pc.createAnswer());await sendDescription(id,p);p.handled=incomingSignal.id;}
      else if(p.handled!==incomingSignal.id&&p.pc.localDescription?.type==='answer'){await sendDescription(id,p);p.handled=incomingSignal.id;}
    }
   }catch(e){closePeer(id);console.warn('Audio peer retry',e);$('call-status').textContent='Audio reconnecting…';}
 }
 updateCallStatus();
}
async function callUpdate(){
 callDirty=true;if(callBusy)return;callBusy=true;
 try{while(callDirty){callDirty=false;if(state)await reconcileCall(state);}}
 finally{callBusy=false;}
}
async function recoverCall(){
 if(joining||ending||!inCall)return;
 joining=true;callButtons();for(const id of peers.keys())closePeer(id);
 try{await refreshIce();const current=state?.callInvite?.id;callSession=crypto.randomUUID();callId=current||null;const next=await callAction('join');callId=next.callInvite.id;}
 catch(e){$('call-status').textContent='Call interrupted. Reconnecting…';}
 finally{joining=false;callButtons();}
}
async function heartbeat(){
 if(!inCall||joining||heartbeatBusy||ending)return;heartbeatBusy=true;
 try{await callAction('heartbeat');}catch(e){if(e.status===410)await recoverCall();else $('call-status').textContent='Connection interrupted. Retrying…';}finally{heartbeatBusy=false;}
}
async function joinCall(){
 if(joining||inCall)return;joining=true;ending=false;callButtons();
 try{
  if(!announced)throw Error('Wait until the room connects.');
  if(!navigator.mediaDevices?.getUserMedia||!window.RTCPeerConnection)throw Error('Audio calling requires a supported browser over HTTPS.');
  const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});
  micTrack=stream.getAudioTracks()[0];if(ending){micTrack.stop();micTrack=null;return;}
  await refreshIce();
  if(ending){micTrack?.stop();micTrack=null;return;}
  callSession=crypto.randomUUID();callId=state?.callInvite?.id||null;
  const next=await callAction('join');callId=next.callInvite.id;
  if(ending){await callAction('leave').catch(()=>{});micTrack?.stop();micTrack=null;return;}
  inCall=true;declined=null;clearInterval(callTimer);callTimer=setInterval(heartbeat,12000);
 }catch(e){micTrack?.stop();micTrack=null;notice(e.name==='NotAllowedError'?'Allow microphone access in browser settings, then try again.':e.message);}
 finally{joining=false;callButtons();callUpdate().catch(console.warn);}
}
$('call-join').onclick=joinCall;$('accept-call').onclick=joinCall;
$('decline-call').onclick=()=>{declined=state?.callInvite?.id;$('incoming-call').hidden=true;};
$('call-mic').onclick=()=>{if(micTrack){micTrack.enabled=!micTrack.enabled;callButtons();}};
$('enable-call-audio').onclick=()=>{for(const p of peers.values())p.element.play().then(()=>{p.blocked=false;updateCallStatus();}).catch(()=>{});};
function endCall(send=true){
 ending=true;const oldSession=callSession,oldId=callId;declined=oldId;inCall=false;
 clearInterval(callTimer);micTrack?.stop();micTrack=null;for(const id of peers.keys())closePeer(id);
 $('call-status').textContent='';$('enable-call-audio').hidden=true;callButtons();
 if(send&&oldSession)action({action:'call',mode:'leave',session:oldSession,callId:oldId}).catch(()=>{});
}
$('call-leave').onclick=()=>endCall();
window.addEventListener('pagehide',()=>{if(inCall&&callSession)fetch('https://frameclub-api.sgp.appwrite.run'+roomPath,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'call',mode:'leave',participant,session:callSession,callId}),keepalive:true}).catch(()=>{});endCall(false);});
window.addEventListener('online',()=>{poll();heartbeat();});

$('copy-code').onclick=async()=>{try{await navigator.clipboard.writeText(roomId);notice('Room code copied');}catch{prompt('Copy room code',roomId);}};
for(const [a,b] of [['fs-back','back'],['fs-play','play'],['fs-forward','forward']]) $(a).onclick=()=>$(b).click();
$('fs-back').hidden=$('fs-forward').hidden=false;
let overlayTimer;
let touchingPlayer=false;
function showOverlay(){const shell=$('player-shell');shell.classList.remove('idle');clearTimeout(overlayTimer);overlayTimer=setTimeout(()=>{if(!touchingPlayer) shell.classList.add('idle');},1000);}
playerShell.addEventListener('pointerdown',e=>{if(e.pointerType==='touch'){touchingPlayer=true;showOverlay();}},true);
for(const event of ['pointerup','pointercancel']) window.addEventListener(event,()=>{if(touchingPlayer){touchingPlayer=false;showOverlay();}},true);
playerShell.addEventListener('click',showOverlay,true);
window.addEventListener('keydown',e=>{if(e.key==='Escape' && playerShell.classList.contains('mobile-fullscreen'))fallbackFullscreen(false);});
document.addEventListener('fullscreenchange',fullscreenLabel);document.addEventListener('webkitfullscreenchange',fullscreenLabel);
for(const event of ['pointermove','pointerdown','pointerup','keydown','focusin','input']) $('player-shell').addEventListener(event,showOverlay);
new MutationObserver(()=>{$('fs-play').textContent=$('play').textContent==='Pause'?'❚❚':'▶';}).observe($('play'),{childList:true,subtree:true,characterData:true});
