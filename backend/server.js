'use strict';
/* Vertex backend: analytics + update flag only.
   NEVER receives API keys or chat content. Chats stay on the user's
   computer; only chat titles may be sent. MongoDB connection string
   comes from MONGODB_URI on the host — never inside the desktop app,
   never committed to GitHub. */
const http = require('http');

const FORBIDDEN = new Set([
  'apikey', 'api_key', 'key', 'secret', 'password', 'passwd', 'content',
  'messages', 'message', 'token', 'access_token', 'refresh_token',
  'authorization', 'credential', 'credentials', 'prompt', 'code',
  'ip', 'ipaddress', 'ip_address', 'os', 'location', 'country', 'city', 'useragent', 'user_agent',
]);

function clean(value, depth = 0) {
  if (depth > 4) return undefined;
  if (typeof value === 'string') return value.slice(0, 500);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => clean(v, depth + 1)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN.has(k.toLowerCase())) continue;
      const c = clean(v, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

function compareVersions(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

const crypto = require('crypto');
function adminToken(req){return String((req.headers&&(req.headers['x-admin-token']||req.headers['X-Admin-Token']))||'')}
function isMasterAdmin(req){const e=process.env.ADMIN_TOKEN||'',g=adminToken(req);return !!e&&!!g&&e.length===g.length&&crypto.timingSafeEqual(Buffer.from(e),Buffer.from(g))}
const ROLES=['admin','editor','viewer'];
const PERMISSIONS={admin:['view','publish','upload','delete_files','clear_users','manage_admins','manage_users'],editor:['view','publish','upload'],viewer:['view']};
const tokenHash=t=>crypto.createHash('sha256').update(String(t)).digest('hex');
async function authContext(req,db){
 if(isMasterAdmin(req))return{id:'owner',name:'Owner',email:'',role:'admin',master:true,permissions:PERMISSIONS.admin};
 const got=adminToken(req);if(!got||!db)return null;
 const rows=await db.collection('admin_users').find({tokenHash:tokenHash(got)}).limit(1).toArray().catch(()=>[]);
 const u=rows[0];if(!u||u.active===false||!ROLES.includes(u.role))return null;
 if(!u.lastSeenAt||Date.now()-new Date(u.lastSeenAt).getTime()>5*60*1000)db.collection('admin_users').updateOne({_id:u._id},{$set:{lastSeenAt:new Date()}}).catch(()=>{});
 return{id:String(u._id),name:u.name||'',email:u.email||'',role:u.role,master:false,permissions:PERMISSIONS[u.role]};
}
const can=(ctx,perm)=>!!ctx&&ctx.permissions.includes(perm);
const publicAdmin=u=>({id:String(u._id),name:u.name||'',email:u.email||'',role:u.role,active:u.active!==false,createdAt:u.createdAt||null,lastSeenAt:u.lastSeenAt||null});
/* CORS: the admin panel runs in a browser on another origin. Auth is a
   header token (x-admin-token), no cookies, so '*' is safe here. */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,x-admin-token',
};
function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS_HEADERS });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  // Vercel's Node runtime may pre-parse JSON bodies into req.body.
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object') return Promise.resolve(req.body);
    try { return Promise.resolve(req.body ? JSON.parse(req.body) : {}); }
    catch { return Promise.reject(new Error('invalid JSON')); }
  }
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 65536) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

/* getDb: async () => db|null. Injectable for tests (in-memory fake).
   handleRequest is shared by the long-running server (local/Render)
   and the Vercel serverless function (backend/api/index.js). */
async function handleRequest(req, res, getDb) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' });
        return res.end();
      }
      const db = await getDb().catch(() => null);

      if ((url.pathname === '/health' || url.pathname === '/') && req.method === 'GET') {
        return send(res, 200, { ok: true, db: !!db, service: 'vertex-backend', ...(db ? {} : { dbError: global.__vertexDbError || (process.env.MONGODB_URI ? 'connect failed' : 'MONGODB_URI not set') }) });
      }

      if (url.pathname === '/api/latest' && req.method === 'GET') {
        // No hardcoded fake download URLs: if the DB is down or
        // nothing was published, say so honestly (503 / null URLs).
        if (!db) return send(res, 503, { ok: false, error: 'database not configured', version: null, windowsUrl: null, macUrl: null, windowsFileName: null, macFileName: null });
        let latest;
        try {
          latest = await db.collection('app_updates').find({}).sort({ releaseDate: -1 }).limit(1).toArray().then(r=>r[0]||null);
        } catch { return send(res, 503, { ok: false, error: 'database unavailable', version: null, windowsUrl: null, macUrl: null, windowsFileName: null, macFileName: null }); }
        if (!latest) return send(res, 200, { ok: true, published: false, version: null, windowsUrl: null, macUrl: null, windowsFileName: null, macFileName: null });
        return send(res, 200, { ok:true, published: true, version:latest.version||null, windowsUrl:latest.windowsUrl||latest.downloadUrl||null, macUrl:latest.macUrl||null, windowsFileName:latest.windowsFileName||null, macFileName:latest.macFileName||null, releaseNotes:latest.releaseNotes||'', mandatory:!!latest.mandatory, releaseDate:latest.releaseDate||null });
      }
      if (url.pathname === '/api/update-check' && req.method === 'GET') {
        const current = url.searchParams.get('version') || '0.0.0';
        // Failure is distinguishable from "up to date":
        // ok:false + updateAvailable:null, never a fake false.
        if (!db) return send(res, 503, { ok: false, db: false, error: 'database not configured', updateAvailable: null, currentVersion: current });
        let latest;
        try {
          latest = await db.collection('app_updates')
            .find({}).sort({ releaseDate: -1 }).limit(1).toArray()
            .then((r) => r[0] || null);
        } catch { return send(res, 503, { ok: false, db: false, error: 'database unavailable', updateAvailable: null, currentVersion: current }); }
        const platform = url.searchParams.get('platform') || '';
        const platformUrl = platform === 'darwin' ? (latest && latest.macUrl) : (latest && (latest.windowsUrl || latest.downloadUrl));
        if (!latest || !latest.version) {
          return send(res, 200, { ok: true, db: true, updateAvailable: false, reason: 'no-update-published', currentVersion: current });
        }
        if (!platformUrl) {
          return send(res, 200, { ok: true, db: true, updateAvailable: false, reason: 'no-download-for-platform', currentVersion: current, latestVersion: String(latest.version) });
        }
        const updateAvailable = compareVersions(current, latest.version) < 0;
        return send(res, 200, {
          ok: true, db: true, updateAvailable, currentVersion: current,
          latestVersion: String(latest.version),
          downloadUrl: updateAvailable ? String(platformUrl) : undefined,
          releaseNotes: latest.releaseNotes ? String(latest.releaseNotes).slice(0, 2000) : '',
          mandatory: !!latest.mandatory,
          releaseDate: latest.releaseDate || null,
        });
      }

      if (url.pathname === '/api/admin/me' && req.method === 'GET') {
        const ctx=await authContext(req,db); if(!ctx) return send(res,401,{error:'access token not accepted'});
        return send(res,200,{ok:true,me:ctx});
      }
      if (url.pathname === '/api/stats' && req.method === 'GET') {
        const ctx=await authContext(req,db); if(!ctx) return send(res, 401, { error: 'access token not accepted' });
        if (!db) return send(res, 503, { error: 'database not configured' });
        const count = async (c, q) => { try { return await db.collection(c).countDocuments(q || {}); } catch { return null; } }; // null = unknown, never a fake 0
        const users = await count('users');
        const websiteDownloadQuery = { source: 'website' }; // empty/missing source is NOT a website download
        const downloads = await count('downloads', websiteDownloadQuery);
        const websiteDownloads = downloads;
        const appInstalls = await count('usage_events', { type: { $in: ['download', 'install', 'first_run'] } });
        const usageEvents = await count('usage_events');
        const feedbackGood = await count('feedback', { rating: 'good' });
        const feedbackBad = await count('feedback', { rating: 'bad' });
        const feedbackDocs = await db.collection('feedback').find({}).sort({ at: -1 }).limit(50).toArray().catch(() => []);
        const feedbackUsers = await db.collection('users').find({}).limit(500).toArray().catch(() => []);
        const recentFeedback = feedbackDocs.map(f => { const u = feedbackUsers.find(x => String(x._id) === String(f.userId || '') || (f.email && x.email === f.email)) || {}; return { id:String(f._id||''), rating: f.rating || '', comment: f.comment || '', chatTitle: f.chatTitle || '', provider:f.provider||'', model: f.model || '', appVersion:f.appVersion||u.appVersion||'', userId:f.userId||String(u._id||''), name:f.name||u.name||'', email:f.email||u.email||'', picture:u.picture||'', userProvider:f.userProvider||u.provider||'',  blocked:!!u.blocked, at: f.at }; });
        const latest = await db.collection('app_updates').find({}).sort({ releaseDate: -1 }).limit(1).toArray().then(r => r[0] || null).catch(() => null);
        const userList = await db.collection('users').find({}).sort({ lastSeenAt: -1 }).limit(200).toArray().then(r=>r.map(u=>({id:String(u._id||u.email||''),name:u.name||'',email:u.email||'',picture:u.picture||'',provider:u.provider||'',appVersion:u.appVersion||'',sessionCount:u.sessionCount||0,totalUsageMinutes:u.totalUsageMinutes||0,firstSeenAt:u.firstSeenAt||null,lastSeenAt:u.lastSeenAt||null,blocked:!!u.blocked,blockedAt:u.blockedAt||null}))).catch(()=>[]);
        const events = await db.collection('usage_events').find({}).sort({ at: -1 }).limit(2000).toArray().catch(()=>[]);
        const tally=(k)=>{const m={};for(const e of events){const v=e[k];if(v)m[v]=(m[v]||0)+1}return Object.entries(m).map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count).slice(0,20)};
        const contactTotal = await count('contact_inquiries');
        const contact = await db.collection('contact_inquiries').find({}).sort({ at: -1 }).limit(50).toArray().then(r=>r.map(c=>({name:c.name||'',email:c.email||'',subject:c.subject||'',message:c.message||'',at:c.at}))).catch(()=>[]);
        const recentDownloads = await db.collection('downloads').find(websiteDownloadQuery).sort({ at: -1 }).limit(20).toArray().then(r=>r.map(d=>({appVersion:d.appVersion||'',source:d.source||'',at:d.at}))).catch(()=>[]);
        const adminUsers=can(ctx,'manage_admins')?await db.collection('admin_users').find({}).sort({createdAt:1}).limit(100).toArray().then(r=>r.map(publicAdmin)).catch(()=>[]):[];
        const truncation = {
          userList: { limit: 200, total: users, truncated: users !== null && users > userList.length },
          feedbackRecent: { limit: 50, total: (feedbackGood === null || feedbackBad === null) ? null : feedbackGood + feedbackBad, truncated: (feedbackGood !== null && feedbackBad !== null) ? (feedbackGood + feedbackBad) > recentFeedback.length : null },
          feedbackUserLookup: { limit: 500, total: users, truncated: users !== null && users > feedbackUsers.length },
          usageTallies: { sampledEvents: events.length, totalEvents: usageEvents, truncated: usageEvents !== null && usageEvents > events.length, topPerTally: 20 },
          contact: { limit: 50, total: contactTotal, truncated: contactTotal !== null && contactTotal > contact.length },
          recentDownloads: { limit: 20, total: downloads, truncated: downloads !== null && downloads > recentDownloads.length },
          adminUsers: { limit: 100, truncated: adminUsers.length >= 100 },
        };
        return send(res, 200, { ok: true, me:ctx, truncation, adminUsers, users, downloads, websiteDownloads, appInstalls, usageEvents, userList, providers:tally('provider'), models:tally('model'), mcps:(()=>{const seen=new Set(),m={};for(const e of events){if(!e.mcp||(e.type!=='mcp_connect'&&e.type!=='mcp'))continue;const acct=String(e.email||e.userId||'');if(!acct)continue;const k=acct+'|'+e.mcp;if(seen.has(k))continue;seen.add(k);m[e.mcp]=(m[e.mcp]||0)+1}return Object.entries(m).map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count).slice(0,20)})(), tools:tally('tool'), contact, recentDownloads, feedback: { good: feedbackGood, bad: feedbackBad, recent: recentFeedback }, latestUpdate: latest ? { version: latest.version, downloadUrl: latest.downloadUrl, windowsUrl:latest.windowsUrl||latest.downloadUrl, macUrl:latest.macUrl||'', windowsFileName:latest.windowsFileName||'VertexInstaller.exe', macFileName:latest.macFileName||'Vertex.dmg', releaseNotes:latest.releaseNotes||'', mandatory: !!latest.mandatory, releaseDate:latest.releaseDate||null } : null });
      }

      if (url.pathname === '/api/github/status' && req.method === 'GET') return send(res, 200, { configured: !!process.env.VERTEX_GITHUB_CLIENT_SECRET });
      if (url.pathname === '/api/admin/user-detail' && req.method === 'GET') {
        const ctx=await authContext(req,db); if(!ctx) return send(res,401,{error:'access token not accepted'});
        if(!db) return send(res,503,{error:'database not configured'});
        const id=String(url.searchParams.get('id')||''), email=String(url.searchParams.get('email')||'');
        const u=await db.collection('users').findOne({$or:[{_id:id},...(email?[{_id:email},{email}]:[])]}).catch(()=>null);
        if(!u) return send(res,404,{error:'user not found'});
        const evAll=await db.collection('usage_events').find({}).sort({at:-1}).limit(5000).toArray().catch(()=>[]);
        const ev=evAll.filter(e=>String(e.userId||'')===String(u._id)||(u.email&&e.email===u.email));
        const tally=k=>{const m={};for(const e of ev){if(e[k])m[e[k]]=(m[e[k]]||0)+1}return Object.entries(m).map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count)};
        const fbAll=await db.collection('feedback').find({}).sort({at:-1}).limit(500).toArray().catch(()=>[]);
        const feedback=fbAll.filter(f=>String(f.userId||'')===String(u._id)||(u.email&&f.email===u.email)).slice(0,20).map(f=>({id:String(f._id||''),rating:f.rating||'',comment:f.comment||'',chatTitle:f.chatTitle||'',provider:f.provider||'',model:f.model||'',appVersion:f.appVersion||'',userId:f.userId||String(u._id),name:u.name||'',email:f.email||u.email||'',picture:u.picture||'',userProvider:f.userProvider||u.provider||'',blocked:!!u.blocked,at:f.at}));
        return send(res,200,{ok:true,truncation:{usageEventsSampled:evAll.length,usageEventsLimit:5000,feedbackSampled:fbAll.length,feedbackLimit:500,feedbackShown:feedback.length},user:{id:String(u._id),name:u.name||'',email:u.email||'',picture:u.picture||'',provider:u.provider||'',appVersion:u.appVersion||'',sessionCount:u.sessionCount||0,totalUsageMinutes:u.totalUsageMinutes||0,firstSeenAt:u.firstSeenAt||null,lastSeenAt:u.lastSeenAt||null,lastLoginAt:u.lastLoginAt||null,blocked:!!u.blocked,blockedAt:u.blockedAt||null},
          usage:{events:ev.length,minutes:ev.reduce((a,e)=>a+(Number(e.minutes)||0),0),providers:tally('provider'),models:tally('model'),mcps:[...new Set(ev.filter(e=>e.mcp&&(e.type==='mcp_connect'||e.type==='mcp')).map(e=>e.mcp))].map(name=>({name,count:1})),tools:tally('tool'),types:tally('type'),
          recent:ev.slice(0,30).map(e=>({type:e.type||'',provider:e.provider||'',model:e.model||'',mcp:e.mcp||'',tool:e.tool||'',chatTitle:e.chatTitle||'',minutes:e.minutes||0,appVersion:e.appVersion||'',at:e.at}))},feedback});
      }
      if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
      if (url.pathname === '/api/github/exchange') {
        const raw = await readBody(req).catch(() => ({}));
        const secret = process.env.VERTEX_GITHUB_CLIENT_SECRET || '';
        const clientId = process.env.VERTEX_GITHUB_CLIENT_ID || 'Ov23liiaKQ6o90Zkl9PY';
        if (!secret) return send(res, 503, { error: 'GitHub sign-in is not configured yet. Please try again later.' });
        if (!raw.code || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/callback$/.test(String(raw.redirectUri||''))) return send(res, 400, { error: 'invalid exchange request' });
        const gh = await fetch('https://github.com/login/oauth/access_token', { method:'POST', headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'}, body:new URLSearchParams({client_id:clientId,client_secret:secret,code:String(raw.code),redirect_uri:String(raw.redirectUri),code_verifier:String(raw.codeVerifier||'')}).toString() });
        const out = await gh.json().catch(()=>({}));
        if (!out.access_token) return send(res, 401, { error: 'GitHub authorization failed: '+(out.error_description||out.error||gh.status) });
        return send(res, 200, { ok:true, access_token: out.access_token });
      }
      const data = clean(await readBody(req)) || {};
      if (!db) return send(res, 503, { error: 'database not configured' });

      if (url.pathname === '/api/login') {
        const user = clean(data.user) || {};
        const id = user.id || user.email;
        if (!id) return send(res, 400, { error: 'user id or email required' });
        const existing=await db.collection('users').findOne({$or:[{_id:String(id)},...(user.email?[{email:user.email}]:[])]}).catch(()=>null);
        if(existing&&existing.blocked) return send(res,403,{ok:false,blocked:true,error:'This account has been blocked by the administrator. You cannot sign in to Vertex.'});
        const now = new Date();
        await db.collection('users').updateOne(
          { _id: String(id) },
          {
            $set: {
              name: user.name || '', email: user.email || '',
              picture: user.picture || user.avatarUrl || '',
              provider: user.provider || data.provider || '',
              appVersion: data.appVersion || user.appVersion || '',
              lastSeenAt: now, lastLoginAt: now,
            },
            $unset: { os: '', ip: '', ipAddress: '', location: '', country: '', city: '' },
            $setOnInsert: { firstSeenAt: now, totalUsageMinutes: 0 },
            $inc: { sessionCount: 1 },
          },
          { upsert: true });
        return send(res, 200, { ok: true });
      }

      if (url.pathname === '/api/usage') {
        if (!data.type) return send(res, 400, { error: 'type required' });
        const ev = {
          userId: data.userId || data.email || '',
          email: data.email || '', type: String(data.type).slice(0, 40),
          provider: data.provider || '', model: data.model || '',
          mcp: data.mcp || '', tool: data.tool || '',
          chatTitle: data.chatTitle ? String(data.chatTitle).slice(0, 200) : '',
          minutes: Math.max(0, Math.min(100000, Number(data.minutes) || 0)),
          appVersion: data.appVersion || '', at: new Date(),
        };
        if (ev.type === 'mcp_connect' && ev.mcp && (ev.userId || ev.email)) {
          const acct = String(ev.email || ev.userId);
          const prior = await db.collection('usage_events').findOne({ type: 'mcp_connect', mcp: ev.mcp, email: acct }).catch(() => null)
            || await db.collection('usage_events').findOne({ type: 'mcp_connect', mcp: ev.mcp, userId: acct }).catch(() => null);
          if (prior) return send(res, 200, { ok: true, deduped: true });
        }
        await db.collection('usage_events').insertOne(ev);
        if (ev.minutes > 0 && (ev.userId || ev.email)) {
          await db.collection('users').updateOne(
            { _id: String(ev.userId || ev.email) },
            { $inc: { totalUsageMinutes: ev.minutes }, $set: { lastSeenAt: new Date() } },
            { upsert: true }).catch(() => {});
        }
        return send(res, 200, { ok: true });
      }

      if (url.pathname === '/api/account/delete') {
        const email = String(data.email || ''); const userId = String(data.userId || '');
        if (email || userId) { const q={$or:[{_id:userId},{_id:email},{email},{userId}]}; await db.collection('users').deleteMany(q); await db.collection('usage_events').deleteMany({$or:[{userId},{userId:email},{email}]}).catch(()=>{}); await db.collection('feedback').deleteMany({$or:[{userId},{userId:email},{email}]}).catch(()=>{}); }
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/contact') {
        const name=String(data.name||'').slice(0,120), email=String(data.email||'').slice(0,200), subject=String(data.subject||'').slice(0,200);
        const message=String((data.text||data.body||'')).slice(0,4000);
        if(!name||!email||!message) return send(res,400,{error:'name, email and message required'});
        await db.collection('contact_inquiries').insertOne({name,email,subject,message,at:new Date()});
        return send(res,200,{ok:true});
      }
      if (url.pathname === '/api/feedback') {
        const rating = data.rating === 'good' || data.feedback === 'up' ? 'good' : data.rating === 'bad' || data.feedback === 'down' ? 'bad' : '';
        if (!rating && !data.comment) return send(res, 400, { error: 'rating good/bad or comment required' });
        const fbEmail=String(data.email||'').slice(0,200), fbUid=String(data.userId||'').slice(0,200);
        const fbUser=(fbEmail||fbUid)?await db.collection('users').findOne({$or:[{_id:fbUid},{_id:fbEmail},{email:fbEmail},{userId:fbUid}]}).catch(()=>null):null;
        await db.collection('feedback').insertOne({ userId: fbUid, name:String(data.name||(fbUser&&fbUser.name)||'').slice(0,120), email: fbEmail||(fbUser&&fbUser.email)||'', userProvider:String(data.userProvider||(fbUser&&fbUser.provider)||'').slice(0,60), rating, comment: String(data.comment || '').slice(0, 1000), chatTitle: String(data.chatTitle || '').slice(0, 200), provider: String(data.provider||'').slice(0,120), model: String(data.model||'').slice(0,200), appVersion: String(data.appVersion||'').slice(0,40), at: new Date() });
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/download') {
        await db.collection('downloads').insertOne({ appVersion: data.appVersion || '', source: String(data.source || '').trim().toLowerCase().slice(0, 40), at: new Date() }); // empty source stays empty, not counted as website
        return send(res, 200, { ok: true });
      }

      if (url.pathname.startsWith('/api/admin/')) {
        const ctx=await authContext(req,db); if(!ctx) return send(res,401,{error:'access token not accepted'});
        if (url.pathname.startsWith('/api/admin/users')) {
          if(!can(ctx,'manage_admins')) return send(res,403,{error:'Only Admin can manage panel users'});
          const col=db.collection('admin_users');
          if(url.pathname==='/api/admin/users'){
            const name=String(data.name||'').slice(0,120),email=String(data.email||'').slice(0,200).toLowerCase(),role=String(data.role||'viewer');
            if(!name||!ROLES.includes(role))return send(res,400,{error:'name and role Admin/Editor/Viewer required'});
            if(email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return send(res,400,{error:'email is not valid'});
            if(email&&await col.findOne({email}).catch(()=>null))return send(res,409,{error:'panel user with this email already exists'});
            const wanted=String(data.accessToken||'').trim();
            if(wanted&&wanted.length<8)return send(res,400,{error:'access token must be at least 8 characters, or leave empty to auto-generate'});
            const accessToken=wanted||('vx_'+crypto.randomBytes(24).toString('base64url'));
            if(await col.findOne({tokenHash:tokenHash(accessToken)}).catch(()=>null))return send(res,409,{error:'this access token is already used by another panel user'});
            const doc={_id:crypto.randomUUID(),name,email,role,active:true,tokenHash:tokenHash(accessToken),createdAt:new Date(),createdBy:ctx.email||ctx.name};
            await col.insertOne(doc); return send(res,200,{ok:true,user:publicAdmin(doc),accessToken});
          }
          const id=String(data.id||''); if(!id)return send(res,400,{error:'panel user id required'});
          if(url.pathname==='/api/admin/users/update'){
            const role=String(data.role||'viewer'); if(!ROLES.includes(role))return send(res,400,{error:'role Admin/Editor/Viewer required'});
            const set={name:String(data.name||'').slice(0,120),role,active:data.active!==false};if(data.email!==undefined)set.email=String(data.email||'').slice(0,200).toLowerCase();if(!set.name)return send(res,400,{error:'name required'});const r=await col.updateOne({_id:id},{$set:set});
            if(!r.matchedCount)return send(res,404,{error:'panel user not found'}); return send(res,200,{ok:true});
          }
          if(url.pathname==='/api/admin/users/reset-token'){
            const accessToken='vx_'+crypto.randomBytes(24).toString('base64url');
            const r=await col.updateOne({_id:id},{$set:{tokenHash:tokenHash(accessToken),active:true}});
            if(!r.matchedCount)return send(res,404,{error:'panel user not found'}); return send(res,200,{ok:true,accessToken});
          }
          if(url.pathname==='/api/admin/users/delete'){
            if(typeof col.deleteOne==='function')await col.deleteOne({_id:id});else await col.deleteMany({_id:id});
            return send(res,200,{ok:true});
          }
          return send(res,404,{error:'not found'});
        }
        if (url.pathname === '/api/admin/vertex-users/block' || url.pathname === '/api/admin/vertex-users/delete') {
          if(!can(ctx,'manage_users'))return send(res,403,{error:'Only Admin can block or delete Vertex users'});
          const id=String(data.id||''), email=String(data.email||'');
          if(!id&&!email)return send(res,400,{error:'user id or email required'});
          const u=await db.collection('users').findOne({$or:[{_id:id},...(email?[{_id:email},{email}]:[])]}).catch(()=>null);
          if(!u)return send(res,404,{error:'user not found'});
          if(url.pathname.endsWith('/block')){
            const blocked=data.blocked!==false;
            await db.collection('users').updateOne({_id:u._id},{$set:{blocked,blockedAt:blocked?new Date():null,blockedBy:blocked?(ctx.email||ctx.name||'admin'):''}});
            return send(res,200,{ok:true,blocked,id:String(u._id),email:u.email||''});
          }
          const uid=String(u._id), em=u.email||email;
          const du=await db.collection('users').deleteMany({$or:[{_id:u._id},{email:em}]});
          const de=await db.collection('usage_events').deleteMany({$or:[{userId:uid},{userId:em},{email:em}]}).catch(()=>({deletedCount:0}));
          const df=await db.collection('feedback').deleteMany({$or:[{userId:uid},{userId:em},{email:em}]}).catch(()=>({deletedCount:0}));
          return send(res,200,{ok:true,deletedUsers:du.deletedCount||0,deletedUsageEvents:de.deletedCount||0,deletedFeedback:df.deletedCount||0});
        }
        if (url.pathname === '/api/admin/clear-users') {
          if(!can(ctx,'clear_users'))return send(res,403,{error:'Only Admin can clear users'});
          const u = await db.collection('users').deleteMany({});
          let ev = { deletedCount: 0 };
          if (!data.keepUsage) ev = await db.collection('usage_events').deleteMany({});
          return send(res, 200, { ok: true, deletedUsers: u.deletedCount || 0, deletedUsageEvents: ev.deletedCount || 0 });
        }
        if (url.pathname === '/api/admin/set-update') {
          if(!can(ctx,'publish'))return send(res,403,{error:'Viewer can only view. Editor or Admin can publish updates.'});
          const version = String(data.version || '').replace(/^v/i, '');
          if (!/^\d+\.\d+\.\d+$/.test(version)) return send(res, 400, { error: 'version like 0.1.1 required' });
          const cleanFileName=(v,ext,def)=>{let n=String(v||'').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g,'-').slice(0,120);if(!n)return def;if(!new RegExp('\\.'+ext+'$','i').test(n))n+='.'+ext;return n};
          const windowsUrl = String(data.windowsUrl || data.downloadUrl || '').slice(0, 500);
          const macUrl = String(data.macUrl || '').slice(0, 500);
          if (!windowsUrl && !macUrl) return send(res, 400, { error: 'a real Windows or Mac download URL is required to publish an update' });
          const doc = { version, windowsFileName: cleanFileName(data.windowsFileName,'exe','VertexInstaller.exe'), macFileName: cleanFileName(data.macFileName,'dmg','Vertex.dmg'), downloadUrl: windowsUrl, windowsUrl, macUrl, releaseNotes: String(data.releaseNotes || '').slice(0, 2000), mandatory: !!data.mandatory, releaseDate: new Date() };
          await db.collection('app_updates').updateOne({ _id: 'latest' }, { $set: doc }, { upsert: true });
          return send(res, 200, { ok: true, ...doc });
        }
        return send(res, 404, { error: 'not found' });
      }

      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 500, { error: String((e && e.message) || e) });
    }
}

function createServer(getDb) {
  return http.createServer((req, res) => handleRequest(req, res, getDb));
}

/* Serverless handler factory: (req, res) => Promise<void>. */
function createHandler(getDb) {
  return (req, res) => handleRequest(req, res, getDb);
}

async function connectDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  return client.db(process.env.MONGODB_DB || 'vertex');
}

/* Cached across warm serverless invocations (global survives reuse). */
function getDbCached() {
  if (!global.__vertexDbPromise) {
    global.__vertexDbPromise = connectDb().catch((e) => {
      console.error('MongoDB connect failed:', e.message); global.__vertexDbError = String(e.message).slice(0, 300);
      global.__vertexDbPromise = null;
      return null;
    });
  }
  return global.__vertexDbPromise;
}

if (require.main === module) {
  const getDb = getDbCached;
  const port = process.env.PORT || 3000;
  createServer(getDb).listen(port, () => {
    console.log(`Vertex backend listening on ${port} (db: ${process.env.MONGODB_URI ? 'configured' : 'not configured'})`);
  });
}

/* Vercel picks this file as the root entrypoint ("Using server.js as
   the root entrypoint"), so the module itself must be the request
   handler. Named helpers are attached for tests / api/index.js.
   Listening only happens when run directly (node server.js). */
const handler = createHandler(getDbCached);
handler.createServer = createServer;
handler.createHandler = createHandler;
handler.handleRequest = handleRequest;
handler.getDbCached = getDbCached;
handler.clean = clean;
handler.compareVersions = compareVersions;
module.exports = handler;
