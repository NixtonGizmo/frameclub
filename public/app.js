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
  if (!/^[a-f0-9]{24}$/.test(code)) {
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
  $('mute').textContent = hostKey ? 'Mute' : 'Unmute';
  if (!source) return;
  if (source.type === 'file') {
    video.muted = !hostKey;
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
        if (!hostKey) player.mute();
        media = {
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
  renderChat(next.messages);
  const key = JSON.stringify(next.video);
  if (key !== loaded) {
    loaded = key;
    loadMedia(next.video, key).catch(error => setStatus(error.message));
  } else sync(changed);
  if (changed) $('play').textContent = hostKey ? (next.playing ? 'Pause' : 'Play') : 'Enable playback';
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
  render(await api(roomPath, {...body, hostKey}));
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
async function playback(playing, position) {
  if (!hostKey || !media || pending) return;
  pending = true;
  try { await action({action:'playback', playing, position}); }
  catch (error) { setStatus(error.message); sync(true); }
  finally { pending = false; }
}
$('play').onclick = () => {
  if (!media) return;
  if (!hostKey) { if (state.playing) media.play(); return; }
  const time = media.time() >= media.duration() - .25 ? 0 : media.time();
  if (!state.playing) {
    if (!time) media.seek(0);
    media.play();
  } else media.pause();
  playback(!state.playing, time);
};
$('seek').onchange = () => playback(state.playing, Number($('seek').value));
$('mute').onclick = () => {
  if (media) $('mute').textContent = media.mute() ? 'Unmute' : 'Mute';
};
const formatTime = seconds => Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
let timer;
if (roomId) {
  $('home').hidden = true;
  $('room').hidden = false;
  $('room-code').textContent = 'INVITE-ONLY ROOM';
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
    if (hostKey && state.playing && length && current >= length - .15 && !media.playing()) playback(false, length);
  }, 250);
}
