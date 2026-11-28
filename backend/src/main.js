
import { roomAPI } from './room-api.mjs';

export default async ({ req, res, log, error }) => {

  // ==========================================
  // CONFIGURATION
  // ==========================================

  const origin = (process.env.FRONTEND_ORIGIN || '')
    .replace(/\/+$/, '');

  const incoming = req.headers['origin'];

  const databaseId =
    process.env.DATABASE_ID || 'frameclub';

  const tableId =
    process.env.TABLE_ID || 'rooms';

  const endpoint = (
    process.env.APPWRITE_FUNCTION_API_ENDPOINT || ''
  ).replace(/\/+$/, '');

  const projectId =
    process.env.APPWRITE_FUNCTION_PROJECT_ID;

  const apiKey = req.headers['x-appwrite-key'];

  const method = (req.method || 'GET').toUpperCase();

  const path = req.path || '/';

  // ==========================================
  // CORS
  // ==========================================

  const cors = {
    'access-control-allow-origin': origin || 'null',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'Content-Type, x-frameclub-host',
    'access-control-max-age': '86400',
    'vary': 'Origin',
    'cache-control': 'no-store'
  };

  if (incoming && incoming !== origin) {
    return res.json({
      error: 'Origin not allowed'
    }, 403, cors);
  }

  if (method === 'OPTIONS') {
    return res.text('', 204, cors);
  }

  // ==========================================
  // MAIN BACKEND
  // ==========================================

  try {

    log(`${method} ${path}`);

    // Health check

    if (method === 'GET' && path === '/') {
      return res.json({
        status: 'online',
        service: 'Frameclub API',
        message: 'Backend is working',
        version: '3.0.0'
      }, 200, cors);
    }

    // Validate environment variables

    if (!endpoint) {
      throw new Error(
        'APPWRITE_FUNCTION_API_ENDPOINT is missing'
      );
    }

    if (!projectId) {
      throw new Error(
        'APPWRITE_FUNCTION_PROJECT_ID is missing'
      );
    }

    if (!apiKey) {
      throw new Error(
        'Appwrite dynamic API key is missing'
      );
    }

    // ==========================================
    // DATABASE CONFIGURATION
    // ==========================================

    const base =
      `${endpoint}/tablesdb/` +
      `${encodeURIComponent(databaseId)}/tables/` +
      `${encodeURIComponent(tableId)}/rows`;

    const headers = {
      'content-type': 'application/json',
      'x-appwrite-project': projectId,
      'x-appwrite-key': apiKey
    };

    // ==========================================
    // DATABASE REQUEST HANDLER
    // ==========================================

    async function db(
      dbPath = '',
      dbMethod = 'GET',
      body
    ) {

      log(`Database request: ${dbMethod}`);

      const response = await fetch(base + dbPath, {
        method: dbMethod,
        headers,
        body: body === undefined
          ? undefined
          : JSON.stringify(body)
      });

      const raw = await response.text();

      let data;

      try {
        data = JSON.parse(raw);
      } catch {
        data = raw;
      }

      log(`Database status: ${response.status}`);

      if (
        response.status === 404 &&
        dbMethod === 'GET' &&
        data?.type === 'row_not_found'
      ) {
        return null;
      }

      if (!response.ok) {

        const details =
          typeof data === 'object'
            ? `${data.type || 'unknown_error'}: ${data.message || ''}`
            : String(data).slice(0, 500);

        throw new Error(
          `Database request failed: ` +
          `${response.status} - ${details}`
        );
      }

      return data;
    }

    // ==========================================
    // DATABASE HEALTH CHECK
    // ==========================================

    if (method === 'GET' && path === '/health') {

      await db('?queries%5B%5D=' +
        encodeURIComponent(
          JSON.stringify({
            method: 'limit',
            values: [1]
          })
        )
      );

      return res.json({
        status: 'online',
        database: 'connected',
        service: 'Frameclub API'
      }, 200, cors);
    }

    // ==========================================
    // ROOM STORAGE
    // ==========================================

    const store = {

      // Create room

      async create(code, hostKey, state) {

        await db('', 'POST', {
          rowId: code,
          data: {
            hostKey: hostKey,
            state: JSON.stringify(state),
            version: 0,
            touched: Date.now()
          }
        });

        log('Room created successfully');
      },

      // Read room

      async read(code) {

        const row = await db(
          '/' + encodeURIComponent(code)
        );

        if (!row) {
          return null;
        }

        // Room expires after 24 hours

        if (Date.now() - row.touched > 86400000) {
          return null;
        }

        return {
          ...row,
          state: JSON.parse(row.state)
        };
      },

      // Update room

      async update(code, version, state) {

        const row = await this.read(code);

        if (!row || row.version !== version) {
          return false;
        }

        await db(
          '/' + encodeURIComponent(code),
          'PATCH',
          {
            data: {
              state: JSON.stringify(state),
              version: version + 1,
              touched: Date.now()
            }
          }
        );

        return true;
      }
    };

    // ==========================================
    // ROOM API HANDLER
    // ==========================================

    const upload = /^\/api\/upload\/([a-f0-9]{24})$/.exec(path);
    if (method === 'POST' && upload) {
      const row = await store.read(upload[1]);
      if (!row || row.hostKey !== req.headers['x-frameclub-host']) return res.json({error:'Host required'},403,cors);
      const mime = req.headers['content-type'];
      if (!['video/mp4','video/webm'].includes(mime)) return res.json({error:'Unsupported video'},400,cors);
      const bytes = req.bodyBinary;
      if (!bytes || !bytes.length || bytes.length > 20*1024*1024) return res.json({error:'Invalid upload size'},400,cors);
      const bucket = process.env.BUCKET_ID || 'videos';
      const id = crypto.randomUUID().replaceAll('-','');
      const form = new FormData();
      form.append('fileId',id);
      form.append('file',new Blob([bytes],{type:mime}),id+(mime==='video/mp4'?'.mp4':'.webm'));
      const r = await fetch(`${endpoint}/storage/buckets/${encodeURIComponent(bucket)}/files`,{method:'POST',headers:{'x-appwrite-project':projectId,'x-appwrite-key':apiKey},body:form});
      if(!r.ok) throw Error(`Storage upload failed: ${r.status} ${await r.text()}`);
      return res.json({url:`${endpoint}/storage/buckets/${encodeURIComponent(bucket)}/files/${id}/view?project=${encodeURIComponent(projectId)}`},201,cors);
    }

    const url = new URL(
      path,
      'https://frameclub.invalid'
    );

    const options = {
      method,
      headers: {
        'content-type': 'application/json'
      }
    };

    if (method === 'POST') {
      options.body =
        req.bodyText ||
        JSON.stringify(req.bodyJson || {});
    }

    const result = await roomAPI(
      new Request(url, options),
      store
    );

    const resultBody = await result.json();

    log(`API response status: ${result.status}`);

    return res.json(
      resultBody,
      result.status,
      cors
    );

  } catch (e) {

    // Detailed errors are visible in Appwrite logs.

    error(`Frameclub Error: ${e.message}`);

    if (e.stack) {
      error(e.stack);
    }

    // Do not expose internal database details publicly.

    return res.json({
      error: 'Backend request failed'
    }, 500, cors);
  }
};
