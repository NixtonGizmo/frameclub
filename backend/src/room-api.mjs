const json = (data, status = 200) => Response.json(data, {
  status, headers: {'Cache-Control': 'no-store'}
}); 
const visible = state => { const {participants, ...rest} = state; return rest; };
const fail = (message, status = 400) => json({error: message}, status);
const validCode = /^(?:[0-9]{6}|[a-f0-9]{24})$/;
const token = () => crypto.randomUUID().replaceAll('-', '').slice(0, 24);
const blank = () => ({video: null, playing: false, position: 0, updated: Date.now(), messages: []});

function activity(state,body,text){const name=state.participants?.[body.participant]||'Host';state.messages=[...state.messages.slice(-79),{id:token(),kind:'system',text:`${name} ${text}`}];}
function parseVideo(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(url.hostname)) {
      const id = url.hostname === 'youtu.be' ? url.pathname.split('/')[1] :
        url.searchParams.get('v') || /^\/(?:embed|shorts|live)\/([^/]+)$/.exec(url.pathname)?.[1];
      return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? {type: 'youtube', value: id} : null;
    }
    return (/\.(mp4|webm|ogv)$/i.test(url.pathname) || (/\.appwrite\.io$/.test(url.hostname) && /\/storage\/buckets\/[^/]+\/files\/[^/]+\/view$/.test(url.pathname))) ? {type: 'file', value: url.href} : null;
  } catch {
    return null;
  }
}

export async function roomAPI(request, store) {
  const url = new URL(request.url);
  const write = request.method === 'POST';
  if (write && request.headers.get('Origin') && url.origin !== request.headers.get('Origin')) {
    return fail('Open the room from its invite link.', 403);
  }
  if (url.pathname === '/api/rooms' && write) {
    const hostKey = token();
    for (let attempt=0; attempt<20; attempt++) {
      const code = String(100000 + Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296 * 900000));
      if (await store.read(code)) continue;
      try { await store.create(code, hostKey, blank()); return json({code, hostKey}, 201); }
      catch (error) { if (error.status !== 409 && !/409|already exists|duplicate/i.test(error.message)) throw error; }
    }
    return fail('Could not allocate room code. Try again.', 503);
  }
  const match = /^\/api\/rooms\/([^/]+)$/.exec(url.pathname);
  if (!match || !validCode.test(match[1])) return fail('Room not found.', 404);
  const code = match[1];
  if (request.method === 'GET') {
    const row = await store.read(code);
    return row ? json({...visible(row.state), version: row.version, now: Date.now()}) : fail('Room not found or expired.', 404);
  }
  if (!write) return fail('Method not allowed.', 405);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 24000) return fail('Request too large.', 413);
    body = JSON.parse(raw);
  } catch {
    return fail('Invalid request.');
  }
  if (!body || typeof body !== 'object') return fail('Invalid request.');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const row = await store.read(code);
    if (!row) return fail('Room not found or expired.', 404);
    const state = row.state;
    if (body.action === 'join' || body.action === 'rename') {
      const id = body.participant;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !name || name.length > 24) return fail('Invalid username or participant.');
      state.participants ||= {};
      const previous = state.participants[id];
      if (body.action === 'rename' && !previous) return fail('Join the room first.');
      if (previous && (body.action === 'join' || previous === name)) return json({...visible(state), version:row.version, now:Date.now()});
      if (!previous && Object.keys(state.participants).length >= 200) return fail('Room participant limit reached.', 409);
      state.participants[id] = name;
      const text = previous ? `${previous} changed their name to ${name}` : `${name} joined the room`;
      state.messages = [...state.messages.slice(-79), {id:token(), kind:'system', text}];
    } else if (body.action === 'call') {
      const id=body.participant;
      if(!state.participants?.[id]) return fail('Join first');
      state.calls ||= {}; state.signals ||= [];
      const now=Date.now();
      for(const key of Object.keys(state.calls)) if(now-state.calls[key]>25000) delete state.calls[key];
      state.signals=state.signals.filter(x=>now-x.at<30000).slice(-24);
      if(!Object.keys(state.calls).length){state.callInvite=null;state.signals=[];}
      if(body.leave) {delete state.calls[id];if(!Object.keys(state.calls).length)state.callInvite=null;}
      else {
        if(!state.calls[id] && Object.keys(state.calls).length>=4) return fail('Call is full',409);
        if(!state.callInvite)state.callInvite={id:token(),name:state.participants[id]};
        state.calls[id]=now;
        if(body.signal && state.calls[body.to]) {
          if(JSON.stringify(body.signal).length>16000) return fail('Signal too large');
          state.signals.push({id:token(),from:id,to:body.to,data:body.signal,at:now});
        }
      }
    } else if (body.action === 'message') {
      const message = typeof body.text === 'string' ? body.text.trim() : '';
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 24) : '';
      if (!message || message.length > 300) return fail('Enter a message of up to 300 characters.');
      state.messages = [...state.messages.slice(-79), {id: token(), name: (typeof body.participant === 'string' && /^[a-f0-9-]{36}$/.test(body.participant) && state.participants?.[body.participant]) || name || 'Guest', text: message}];
    } else {
      if (body.hostKey !== row.hostKey) return fail('Only the room host can control playback.', 403);
      if (body.action === 'load') {
        const video = parseVideo(body.source);
        if (!video) return fail('Use an HTTPS YouTube, MP4, WebM, or OGV link.');
        Object.assign(state, {video, playing: false, position: 0, updated: Date.now()});
        activity(state, body, 'changed the video');
      } else if (body.action === 'playback' && state.video) {
        if (!Number.isFinite(body.position) || body.position < 0 || body.position > 86400 ||
          typeof body.playing !== 'boolean') return fail('Invalid playback position.');
        const old = state.position + (state.playing ? Math.max(0,(Date.now()-state.updated)/1000):0);
        const delta = Math.round(body.position-old);
        if(body.intent==='stop') activity(state,body,'stopped the video');
        else if(Math.abs(delta)>=2) activity(state,body,`skipped ${delta>0?'forward':'backward'} ${Math.abs(delta)} seconds`);
        if(body.intent!=='stop' && state.playing!==body.playing) activity(state,body,body.playing?'resumed the video':'paused the video');
        Object.assign(state, {playing: body.playing, position: body.position, updated: Date.now()});
      } else {
        return fail('Unknown room action.');
      }
    }
    if (await store.update(code, row.version, state)) return json({...visible(state), version: row.version + 1, now: Date.now()});
  }
  return fail('The room is busy. Please try again.', 409);
}
