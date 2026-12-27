import { isIP } from 'node:net';
import { appendFile } from 'node:fs/promises';
import { token, validCommand } from './security.mjs';
import { sshSettings, callBridge } from './ssh.mjs';
import { sftpSettings, fileOperation } from './sftp.mjs';

export function createHandler({repo, appOrigin, apiOrigin, siteUrl, env={}, bridge=callBridge, files=fileOperation, assets=new Map()}) {
  const attempts=new Map(), active=new Set(), fileActive=new Set();
  const allowed=new Set([appOrigin,apiOrigin]);
  const limited=(key,max,period)=>{
    const now=Date.now(); let v=attempts.get(key);
    if(!v || v.until<=now) { v={n:0,until:now+period}; attempts.set(key,v); }
    return ++v.n>max;
  };
  const clean=setInterval(()=>{
    for(const [k,v] of attempts) if(v.until<=Date.now()) attempts.delete(k);
  },60000); clean.unref();
  const audit=(event, detail)=>{
    if(env.AUDIT_LOG) appendFile(env.AUDIT_LOG,JSON.stringify({time:new Date().toISOString(),event,...detail})+'\n',{mode:0o600}).catch(()=>console.error('Audit indisponible'));
  };
  function json(res,status,data) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(data)); }
  async function body(req,max=4096) {
    if(!req.headers['content-type']?.startsWith('application/json')) throw new Error('body');
    let n=0, chunks=[];
    for await(const c of req) { n+=c.length; if(n>max) throw new Error('body'); chunks.push(c); }
    const b=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!b || typeof b!=='object' || Array.isArray(b)) throw new Error('body');
    return b;
  }
  const uuid=x=>typeof x==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
  return async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    if(apiOrigin.startsWith('https:')) res.setHeader('Strict-Transport-Security','max-age=31536000');
    try {
      if(req.headers.host!==new URL(apiOrigin).host) return json(res,400,{error:'Hôte invalide'});
      const path=new URL(req.url,apiOrigin).pathname, origin=req.headers.origin;
      if(origin && allowed.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin',origin); res.setHeader('Vary','Origin');
      }
      if(req.method==='GET' && assets.has(path)) {
        const [data,type,csp]=assets.get(path);
        if(csp) res.setHeader('Content-Security-Policy',csp);
        res.writeHead(200,{'Content-Type':type}); return res.end(data);
      }
      if(!path.startsWith('/api/')) return json(res,404,{error:'Introuvable'});
      if(!origin || !allowed.has(origin)) return json(res,403,{error:'Origine refusée'});
      if(req.method==='OPTIONS') {
        res.writeHead(204,{'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'600'});
        return res.end();
      }
      if(req.method!=='POST') return json(res,405,{error:'Méthode refusée'});
      let ip=req.socket.remoteAddress || 'unknown';
      if(env.TRUST_LOOPBACK_PROXY==='1' && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip) && isIP(req.headers['x-real-ip'] || ''))
        ip=req.headers['x-real-ip'];
      if(limited('ip:'+ip,600,60000)) return json(res,429,{error:'Trop de requêtes'});
      const bearer=/^Bearer ([^\s]+)$/.exec(req.headers.authorization || '')?.[1];
      if(!bearer) return json(res,401,{error:'Connexion requise'});
      const id=await repo.identity(bearer);
      if(!uuid(id)) return json(res,401,{error:'Session invalide'});
      if(limited('user:'+id,300,60000)) return json(res,429,{error:'Trop de requêtes'});
      const ctx=await repo.context(id);
      if(!ctx) return json(res,403,{error:'Compte non autorisé'});
      const {profile,grants,prefs,servers}=ctx;
      const b=await body(req,path==='/api/files' ? 3000000 : 4096);
      if(path==='/api/session') return json(res,200,{username:profile.email,admin:profile.is_admin});
      if(path==='/api/servers') return json(res,200,{servers:servers.map(s=>({
        id:s.id,name:s.name,sftp:!!s.sftp && (profile.is_admin || grants.some(g=>g.server_id===s.id && g.files)),
        saved:!!prefs.find(p=>p.server_id===s.id)?.saved,favorite:!!prefs.find(p=>p.server_id===s.id)?.favorite
      }))});
      if(path==='/api/preferences') {
        if(!servers.some(s=>s.id===b.id) || typeof b.saved!=='boolean' || typeof b.favorite!=='boolean' || (b.favorite&&!b.saved))
          return json(res,400,{error:'Préférences invalides'});
        await repo.preference(id,b.id,b.saved,b.favorite); return json(res,200,{ok:true});
      }
      if(path.startsWith('/api/admin/')) {
        if(!profile.is_admin) return json(res,403,{error:'Administration réservée'});
        if(path==='/api/admin/list') return json(res,200,await repo.listAdmin());
        if(path==='/api/admin/server') {
          if(typeof b.name!=='string' || !b.name.trim() || b.name.length>60) return json(res,400,{error:'Nom invalide'});
          let ssh; try { ssh=sshSettings({SSH_TARGET:b.target,SSH_PORT:b.port,SSH_IDENTITY_FILE:b.identity,SSH_KNOWN_HOSTS:b.known}); }
          catch(e) { return json(res,400,{error:e.message}); }
          await repo.addServer(b.name.trim(),ssh); audit('server_created',{actor:id}); return json(res,200,{ok:true});
        }
        if(path==='/api/admin/sftp') {
          if(!uuid(b.id)) return json(res,400,{error:'Serveur invalide'});
          let sftp; try { sftp=sftpSettings(b); } catch(e) { return json(res,400,{error:e.message}); }
          await repo.setSftp(b.id,sftp); audit('sftp_configured',{actor:id,serverId:b.id}); return json(res,200,{ok:true});
        }
        if(path==='/api/admin/invite') {
          if(typeof b.email!=='string' || b.email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email))
            return json(res,400,{error:'Adresse email invalide'});
          await repo.invite(b.email,siteUrl); audit('user_invited',{actor:id}); return json(res,200,{ok:true});
        }
        if(path==='/api/admin/access') {
          if(!uuid(b.userId) || !Array.isArray(b.access) || !Array.isArray(b.fileAccess) ||
             b.access.length>500 || !b.access.every(uuid) || !b.fileAccess.every(v=>b.access.includes(v)))
            return json(res,400,{error:'Accès invalides'});
          await repo.setAccess(b.userId,[...new Set(b.access)],[...new Set(b.fileAccess)]);
          audit('access_updated',{actor:id,userId:b.userId}); return json(res,200,{ok:true});
        }
        return json(res,404,{error:'Introuvable'});
      }
      const server=servers.find(s=>s.id===b.serverId);
      if(!server) return json(res,403,{error:'Serveur inaccessible'});
      if(path==='/api/files') {
        if(!server.sftp || !(profile.is_admin || grants.some(g=>g.server_id===server.id && g.files)))
          return json(res,403,{error:'Accès SFTP refusé'});
        if(fileActive.has(id) || fileActive.size>=4) return json(res,429,{error:'SFTP occupé'});
        fileActive.add(id);
        try {
          const result=await files(server.sftp,b);
          if(['write','delete','rename','mkdir'].includes(b.action)) audit('sftp_'+b.action,{actor:id,serverId:server.id});
          return json(res,200,result);
        } catch { return json(res,400,{error:'Action SFTP impossible. Vérifie le chemin, les droits et la connexion.'}); }
        finally { fileActive.delete(id); }
      }
      if(!['/api/logs','/api/command'].includes(path)) return json(res,404,{error:'Introuvable'});
      if(path==='/api/command' && !validCommand(b.command)) return json(res,400,{error:'Commande invalide'});
      if(active.has(id)) return json(res,429,{error:'Console occupée'});
      active.add(id);
      try {
        const result=await bridge(server.ssh,path==='/api/logs'?{action:'logs'}:{action:'command',command:b.command});
        if(path==='/api/command') audit('command_sent',{actor:id,serverId:server.id,verb:b.command.split(' ')[0]});
        return json(res,200,path==='/api/logs'?{text:String(result.text || '')}:{ok:true});
      } catch { return json(res,502,{error:'Console SSH indisponible'}); }
      finally { active.delete(id); }
    } catch {
      if(!res.headersSent) return json(res,500,{error:'Requête impossible. Vérifie la configuration du service.'});
      res.end();
    }
  };
}
