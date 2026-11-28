import { roomAPI } from './room-api.mjs';

export default async ({req,res,error}) => {
  const origin = process.env.FRONTEND_ORIGIN;
  const incoming = req.headers['origin'];
  const cors = {'access-control-allow-origin': origin || 'null','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'Content-Type','vary':'Origin','cache-control':'no-store'};
  if (incoming && incoming !== origin) return res.json({error:'Origin not allowed'},403,cors);
  if (req.method === 'OPTIONS') return res.text('',204,cors);
  try {
    const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT.replace(/\/$/,'');
    const base = `${endpoint}/tablesdb/${encodeURIComponent(process.env.DATABASE_ID || 'frameclub')}/tables/${encodeURIComponent(process.env.TABLE_ID || 'rooms')}/rows`;
    const headers = {'content-type':'application/json','x-appwrite-project':process.env.APPWRITE_FUNCTION_PROJECT_ID,'x-appwrite-key':req.headers['x-appwrite-key']};
    async function db(path, method='GET', body) {
      const r = await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
      if(r.status===404 && method==='GET') return null;
      if (!r.ok) {   const details = await r.text();   throw new Error(     `Database request failed: ${r.status} - ${details}`   ); }
      return r.json();
    }
    const store = {
      async create(code,hostKey,state){ await db('','POST',{rowId:code,data:{hostKey,state:JSON.stringify(state),version:0,touched:Date.now()}}); },
      async read(code){ const row=await db('/'+code); return row && Date.now()-row.touched<=86400000 ? {...row,state:JSON.parse(row.state)} : null; },
      async update(code,version,state){ const row=await this.read(code); if(!row || row.version!==version) return false; await db('/'+code,'PATCH',{data:{state:JSON.stringify(state),version:version+1,touched:Date.now()}}); return true; }
    };
    const url = new URL(req.path || '/', origin || 'https://frameclub.invalid');
    const options = {method:req.method};
    if(req.method==='POST') options.body=req.bodyText || JSON.stringify(req.bodyJson || {});
    const result=await roomAPI(new Request(url,options),store);
    return res.json(await result.json(),result.status,cors);
  } catch(e){ error(String(e.message)); return res.json({error:'Backend request failed'},500,cors); }
};
