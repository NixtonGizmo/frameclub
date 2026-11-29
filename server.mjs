import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {roomAPI} from './room-api.mjs';

const files = {'/': ['index.html','text/html'], '/style.css': ['style.css','text/css'],
  '/logo.svg':['logo.svg','image/svg+xml'], '/app.js': ['app.js','text/javascript'], '/mountains.jpg': ['mountains.jpg','image/jpeg']};
const rooms = new Map();
const expiry = 86400000;
const store = {
  async create(code, hostKey, state) {
    const now = Date.now();
    for (const [id, row] of rooms) if (now - row.touched > expiry) rooms.delete(id);
    if (rooms.has(code)) throw Object.assign(new Error('Room already exists'),{status:409});
    rooms.set(code, {hostKey, state, version: 0, touched: now});
  },
  async read(code) {
    const row = rooms.get(code);
    return row && Date.now() - row.touched <= expiry ? structuredClone(row) : null;
  },
  async update(code, version, state) {
    const row = rooms.get(code);
    if (row?.version !== version) return false;
    Object.assign(row, {state, version: version + 1, touched: Date.now()});
    return true;
  }
};
const portFlag = process.argv.indexOf('--port');
const port = Number(process.env.PORT || (portFlag >= 0 && process.argv[portFlag + 1]) || 3000);
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://' + req.headers.host);
    if (url.pathname.startsWith('/api/')) {
      const options = {method: req.method, headers: req.headers};
      if (req.method === 'POST') {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 48000) { res.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        options.body = Buffer.concat(chunks);
      }
      const result = await roomAPI(new Request(url, options), store);
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));
      return;
    }
    const asset = files[url.pathname];
    if (!asset) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, {'Content-Type': asset[1]});
    res.end(await readFile(new URL('./public/' + asset[0], import.meta.url)));
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.listen(port, '0.0.0.0', () => console.log('Frameclub listening on port ' + server.address().port));
