const json = (data, status = 200) => Response.json(data, {
  status, headers: {'Cache-Control': 'no-store'}
}); 
const CALL_TTL = 60000;
function prune(state, now=Date.now()) {
  state.calls ||= {}; state.signals = Array.isArray(state.signals) ? state.signals : [];
  for (const [id, member] of Object.entries(state.calls)) {
    if (!member || typeof member !== 'object' || now-member.at>CALL_TTL) delete state.calls[id];
  }
  state.signals = state.signals.filter(s=>s.callId===state.callInvite?.id && state.calls[s.from]?.session===s.fromSession && state.calls[s.to]?.session===s.toSession && now-s.at<CALL_TTL);
  if (!Object.keys(state.calls).length) { state.callInvite=null; state.signals=[]; }
}
const visible = (state, participant) => {
  prune(state);
  const {participants, recentOps, signals, ...rest} = state;
  return {...rest, signals: signals.filter(s=>s.to===participant)};
};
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
    return row ? json({...visible(row.state, url.searchParams.get('participant')), version: row.version, now: Date.now()}) : fail('Room not found or expired.', 404);
  }
  if (!write) return fail('Method not allowed.', 405);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 48000) return fail('Request too large.', 413);
    body = JSON.parse(raw);
  } catch {
    return fail('Invalid request.');
  }
  if (!body || typeof body !== 'object') return fail('Invalid request.');
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const row = await store.read(code);
    if (!row) return fail('Room not found or expired.', 404);
    const state = row.state;
    prune(state);
    const respond = () => json({...visible(state,body.participant),version:row.version,now:Date.now()});
    if (body.op && state.recentOps?.includes(body.op)) return respond();
    if (body.action === 'join' || body.action === 'rename') {
      const id = body.participant;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !name || name.length > 24) return fail('Invalid username or participant.');
      state.participants ||= {};
      const previous = state.participants[id];
      if (body.action === 'rename' && !previous) return fail('Join the room first.');
      if (previous && (body.action === 'join' || previous === name)) return json({...visible(state, body.participant), version:row.version, now:Date.now()});
      if (!previous && Object.keys(state.participants).length >= 200) return fail('Room participant limit reached.', 409);
      state.participants[id] = name;
      const text = previous ? `${previous} changed their name to ${name}` : `${name} joined the room`;
      state.messages = [...state.messages.slice(-79), {id:token(), kind:'system', text}];
    } else if (body.action === 'call') {
      const id=body.participant, session=body.session, now=Date.now();
      if (!state.participants?.[id]) return fail('Join the room first.',403);
      if (typeof session!=='string' || !/^[a-f0-9-]{36}$/.test(session)) return fail('Invalid call session.');
      const current=state.calls[id];
      if (body.mode==='leave') {
        if (current?.session===session) delete state.calls[id]; else return respond();
      } else if (body.mode==='join') {
        if (body.callId && body.callId!==state.callInvite?.id) return fail('This call has ended.',409);
        if (!current && Object.keys(state.calls).length>=4) return fail('Call is full.',409);
        if (!state.callInvite) state.callInvite={id:token(),name:state.participants[id]};
        state.calls[id]={session,at:now};
      } else {
        if (current?.session!==session || body.callId!==state.callInvite?.id) return fail('Call session expired.',410);
        current.at=now;
        if (body.mode==='signal') {
          const target=state.calls[body.to];
          if (!target || target.session!==body.toSession || body.to===id) return fail('Peer left the call.',409);
          const d=body.description;
          if (!d || !['offer','answer'].includes(d.type) || typeof d.sdp!=='string' || d.sdp.length>24000 || typeof body.generation!=='string' || body.generation.length>40) return fail('Invalid call signal.');
          // Keep one latest description per direction; repeated polling never loses it.
          state.signals=state.signals.filter(s=>!(s.from===id&&s.to===body.to));
          state.signals.push({id:token(),callId:state.callInvite.id,from:id,to:body.to,fromSession:session,toSession:target.session,generation:body.generation,description:d,at:now});
          if (state.signals.reduce((n,s)=>n+s.description.sdp.length,0)>120000) return fail('Call signaling capacity reached.',409);
        } else if (body.mode!=='heartbeat') return fail('Unknown call action.');
      }
      prune(state,now);
    } else if (body.action === 'message') {
      const message = typeof body.text === 'string' ? body.text.trim() : '';
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 24) : '';
      if (!message || message.length > 300) return fail('Enter a message of up to 300 characters.');
      state.messages = [...state.messages.slice(-79), {id: token(), name: (typeof body.participant === 'string' && /^[a-f0-9-]{36}$/.test(body.participant) && state.participants?.[body.participant]) || name || 'Guest', text: message}];
    } else {
      if (!state.participants?.[body.participant]) return fail('Join the room first.', 403);
      if (body.action === 'load') {
        const video = parseVideo(body.source);
        if (!video) return fail('Use an HTTPS YouTube, MP4, WebM, or OGV link.');
        Object.assign(state, {video, playing: false, position: 0, updated: Date.now()});
        activity(state, body, 'changed the video');
      } else if (body.action === 'playback' && state.video) {
        if (!Number.isFinite(body.position) || body.position < 0 || body.position > 86400 ||
          typeof body.playing !== 'boolean') return fail('Invalid playback position.');
        if (body.videoKey && body.videoKey !== JSON.stringify(state.video)) return fail('Video changed. Sync and try again.',409);
        const old = state.position + (state.playing ? Math.max(0,(Date.now()-state.updated)/1000):0);
        const delta = Math.round(body.position-old);
        if(body.intent==='stop') activity(state,body,'stopped the video');
        else if(['forward','back'].includes(body.intent)) activity(state,body,`skipped ${body.intent==='forward'?'forward':'backward'} 10 seconds`);
        else if(Math.abs(delta)>=2 && body.intent==='seek') activity(state,body,`skipped ${delta>0?'forward':'backward'} ${Math.abs(delta)} seconds`);
        if(body.intent!=='stop' && state.playing!==body.playing) activity(state,body,body.playing?'resumed the video':'paused the video');
        Object.assign(state, {playing: body.playing, position: body.position, updated: Date.now()});
      } else {
        return fail('Unknown room action.');
      }
    }
    if (typeof body.op==='string' && body.op.length<=40) state.recentOps=[...(state.recentOps||[]).slice(-79),body.op];
    if (await store.update(code, row.version, state)) return json({...visible(state, body.participant), version: row.version + 1, now: Date.now()});
    await new Promise(r=>setTimeout(r,20+Math.random()*80));
  }
  return fail('The room is busy. Please try again.', 409);
}
