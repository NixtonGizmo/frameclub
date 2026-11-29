const $ = id => document.getElementById(id);
const roomId = new URLSearchParams(location.search).get('room');
const roomPath = '/api/rooms/' + encodeURIComponent(roomId || '');
const prefix = 'frameclub:'; 
const hostKey = roomId && localStorage.getItem(prefix + roomId);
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
  const response = await fetch('https://frameclub-api.sgp.appwrite.run' + path, options);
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
      onAutoplayBlocked: () => { if (!hostKey) $('play').textContent = 'Enable playback'; }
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
  if (changed && !pending) $('play').textContent = hostKey ? (next.playing ? 'Pause' : 'Play') : 'Enable playback';
}
async function poll() {
  if (polling) return;
  polling = true;
  try {
    render(await api(roomPath));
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
  render(await api(roomPath, {...body, participant, hostKey}));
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
  if (!hostKey || !media || pending) return;
  pending = true;
  try {
    if (Math.abs(media.time()-position) > .05) media.seek(position);
    if (playing) media.play(); else media.pause();
    $('play').textContent = playing ? 'Pause' : 'Play';
    const next = await api(roomPath, {action:'playback', playing, position, intent, participant, hostKey});
    pending = false; render(next); sync(true);
  } catch (error) { setStatus(error.message); $('play').textContent=state.playing?'Pause':'Play'; sync(true); }
  finally { pending = false; }
}
$('play').onclick = () => {
  if (!media || pending) return;
  if (!hostKey) { if (state.playing) media.play(); else notice('Only the host can change room playback'); return; }
  const time = media.time() >= media.duration() - .25 ? 0 : media.time();
  playback(!state.playing, time);
};
$('seek').onchange = () => playback(state.playing, Number($('seek').value));
function applyVolume(){
  media?.volume(personalVolume,personalMuted);
  $('volume').value=personalVolume;
  $('volume-label').textContent=personalVolume+'%';
  $('mute').textContent=personalMuted?'Unmute':'Mute';
}
$('volume').oninput=()=>{personalVolume=Number($('volume').value);personalMuted=false;localStorage.setItem(prefix+'volume',personalVolume);sessionStorage.setItem(prefix+'muted',false);applyVolume();};
$('mute').onclick=()=>{personalMuted=!personalMuted;sessionStorage.setItem(prefix+'muted',personalMuted);applyVolume();};
applyVolume();
$('sync').onclick=async()=>{try{render(await api(roomPath));sync(true);notice('Synced to room');}catch(e){notice(e.message);}};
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
for(const id of ['back','forward','stop']) $(id).hidden=!hostKey;
const formatTime = seconds => Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
let timer;
if (roomId) {
  $('home').hidden = true;
  $('room').hidden = false;
  document.body.classList.add('in-room'); $('room-invites').hidden=false; $('copy-code').textContent='Code: '+roomId; 
  $('source-form').hidden = !hostKey;
  $('seek').disabled = !hostKey;
  setStatus('Connecting to room…');
  timer = setInterval(poll, 1500);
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
    if (hostKey && !pending && state.playing && length && current >= length - .15 && !media.playing()) playback(false, length);
  }, 250);
}

// Small invite-only WebRTC mesh. Media is never enabled automatically.
let inCall=false, callBusy=false, callTimer, micTrack, declined, joining=false;
const peers=new Map(), seenSignals=new Set();
const iceServers=[{urls:'stun:stun.l.google.com:19302'}];
async function signal(to,data){await action({action:'call',to,signal:data});}
function closePeer(id){const p=peers.get(id);if(p){p.pc.close();p.element.remove();peers.delete(id);}}
function makePeer(id){
 const pc=new RTCPeerConnection({iceServers});
 const element=document.createElement('audio');element.autoplay=true;element.playsInline=true;element.controls=false;
 const stream=new MediaStream();element.srcObject=stream;$('call-videos').append(element);
 const audio=pc.addTransceiver('audio',{direction:'sendrecv'}).sender;
 const p={pc,element,audio,queue:[]};peers.set(id,p);
 audio.replaceTrack(micTrack||null);
 pc.ontrack=e=>{stream.addTrack(e.track);element.play().catch(()=>{});};
 pc.onicecandidate=e=>{if(e.candidate&&inCall)signal(id,{candidate:e.candidate.toJSON()}).catch(()=>{});};
 return p;
}
async function callUpdate(next){
 const active=Object.keys(next.calls||{}).filter(id=>id!==participant&&Date.now()+clockOffset-next.calls[id]<25000);
 const invitation=next.callInvite;
 const incoming=!inCall&&active.length&&invitation&&invitation.id!==declined;
 $('incoming-call').hidden=!incoming;
 if(incoming) $('caller-name').textContent=invitation.name+' started an audio call';
 $('call-join').textContent=inCall?'In call':active.length?'Join call':'☎ Call';
 $('call-status').textContent=inCall?(active.length?'Connected to '+active.length+' participant(s)':'Waiting for someone to join…'):'';
 if(!inCall||callBusy)return;callBusy=true;
 try{
 const ids=Object.keys(next.calls||{}).filter(id=>id!==participant&&Date.now()+clockOffset-next.calls[id]<25000);
 for(const id of peers.keys())if(!ids.includes(id))closePeer(id);
 for(const id of ids)if(!peers.has(id)&&participant<id){const p=makePeer(id);await p.pc.setLocalDescription(await p.pc.createOffer());await signal(id,{description:p.pc.localDescription.toJSON()});}
 for(const s of next.signals||[]){if(s.to!==participant||seenSignals.has(s.id)||!ids.includes(s.from))continue;seenSignals.add(s.id);const p=peers.get(s.from)||makePeer(s.from);
 if(s.data.description){await p.pc.setRemoteDescription(s.data.description);for(const c of p.queue)await p.pc.addIceCandidate(c);p.queue=[];if(s.data.description.type==='offer'){await p.pc.setLocalDescription(await p.pc.createAnswer());await signal(s.from,{description:p.pc.localDescription.toJSON()});}}
 else if(s.data.candidate){if(p.pc.remoteDescription)await p.pc.addIceCandidate(s.data.candidate);else p.queue.push(s.data.candidate);}}
 }finally{callBusy=false;}
}
function callButtons(){ $('call-join').disabled=inCall;for(const id of ['call-mic','call-leave'])$(id).disabled=!inCall;$('call-mic').textContent=micTrack?'Mic on':'Mic off';}
async function replaceTracks(){for(const p of peers.values()){await p.audio.replaceTrack(micTrack||null);}callButtons();}
async function joinCall(){if(joining||inCall)return;joining=true;try{if(!announced)throw Error('Wait until room connects');micTrack=(await navigator.mediaDevices.getUserMedia({audio:true})).getAudioTracks()[0];inCall=true;seenSignals.clear();await action({action:'call'});callTimer=setInterval(()=>action({action:'call'}).catch(e=>notice(e.message)),8000);callButtons();}catch(e){endCall();notice(e.message);}finally{joining=false;}}
$('call-join').onclick=joinCall;
$('accept-call').onclick=joinCall;
$('decline-call').onclick=()=>{declined=state?.callInvite?.id;$('incoming-call').hidden=true;};
$('call-mic').onclick=async()=>{try{if(micTrack){micTrack.stop();micTrack=null;}else micTrack=(await navigator.mediaDevices.getUserMedia({audio:true})).getAudioTracks()[0];await replaceTracks();}catch(e){notice(e.message);}};
function endCall(){declined=state?.callInvite?.id;inCall=false;$('call-status').textContent='';clearInterval(callTimer);micTrack?.stop();micTrack=null;for(const id of peers.keys())closePeer(id);callButtons();}
$('call-leave').onclick=()=>{endCall();action({action:'call',leave:true}).catch(()=>{});};
window.addEventListener('pagehide',endCall);

$('copy-code').onclick=async()=>{try{await navigator.clipboard.writeText(roomId);notice('Room code copied');}catch{prompt('Copy room code',roomId);}};
for(const [a,b] of [['fs-back','back'],['fs-play','play'],['fs-forward','forward']]) $(a).onclick=()=>$(b).click();
$('fs-back').hidden=$('fs-forward').hidden=!hostKey;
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
