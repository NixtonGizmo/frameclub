import {roomAPI} from './room-api.mjs';
import assets from './assets.mjs';

const expiry = 86400000;
function roomStore(bucket) {
  const path = code => 'rooms/' + code;
  return {
    async create(code, hostKey, state) {
      await bucket.put(path(code), JSON.stringify({hostKey, state, version:0, touched:Date.now()}), {
        onlyIf: {etagDoesNotMatch:'*'}
      });
    },
    async read(code) {
      const file = await bucket.get(path(code));
      if (!file) return null;
      const row = await file.json();
      return Date.now() - row.touched <= expiry ? row : null;
    },
    async update(code, version, state) {
      const file = await bucket.get(path(code));
      if (!file) return false;
      const row = await file.json();
      if (row.version !== version || Date.now() - row.touched > expiry) return false;
      const result = await bucket.put(path(code), JSON.stringify({
        ...row, state, version:version + 1, touched:Date.now()
      }), {onlyIf:{etagMatches:file.etag}});
      return !!result;
    }
  };
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/')) {
      try {
        return await roomAPI(request, roomStore(env.BUCKET));
      } catch {
        return Response.json({error:'Could not reach the room. Try again.'}, {status:503});
      }
    }
    const asset = assets[path];
    if (!asset) return new Response('Not found', {status:404});
    const [type, content] = asset;
    const body = type === 'image/jpeg' ? Uint8Array.from(atob(content), char => char.charCodeAt(0)) : content;
    return new Response(body, {headers:{
      'Content-Type':type, 'Referrer-Policy':'strict-origin-when-cross-origin',
      'X-Content-Type-Options':'nosniff'
    }});
  }
};
