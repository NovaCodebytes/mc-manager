import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';

export function supabaseConfig(env) {
  const url = new URL(env.SUPABASE_URL);
  if (url.protocol !== 'https:' && !(env.ALLOW_INSECURE_LOCALHOST === '1' && ['localhost','127.0.0.1'].includes(url.hostname)))
    throw new Error('SUPABASE_URL doit utiliser HTTPS');
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password)
    throw new Error('SUPABASE_URL invalide');
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(env.SUPABASE_PUBLISHABLE_KEY || '') || !/^sb_secret_[A-Za-z0-9_-]+$/.test(env.SUPABASE_SECRET_KEY || '')) throw new Error('Clés Supabase requises côté serveur');
  return { url:url.origin, publishable:env.SUPABASE_PUBLISHABLE_KEY, secret:env.SUPABASE_SECRET_KEY };
}
function unwrap(result) {
  if (result.error) throw new Error('Erreur Supabase');
  return result.data;
}
export function createRepository(config) {
  const options = { auth:{ persistSession:false, autoRefreshToken:false, detectSessionInUrl:false } };
  const db = createClient(config.url, config.secret, options);
  const auth = createClient(config.url, config.publishable, options);
  const cache = new Map();
  async function identity(jwt) {
    if (typeof jwt !== 'string' || jwt.length > 8192) return null;
    const key = createHash('sha256').update(jwt).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.id;
    const { data, error } = await auth.auth.getUser(jwt);
    if (error || !data.user) return null;
    if (cache.size >= 1000) cache.clear();
    cache.set(key, { id:data.user.id, until:Date.now()+15000 });
    return data.user.id;
  }
  async function context(id) {
    const profile = unwrap(await db.from('mc_profiles').select('id,email,is_admin').eq('id',id).maybeSingle());
    if (!profile) return null;
    const grants = unwrap(await db.from('mc_access').select('server_id,files').eq('user_id',id));
    const prefs = unwrap(await db.from('mc_preferences').select('server_id,saved,favorite').eq('user_id',id));
    const query = db.from('mc_servers').select('id,name,ssh,sftp').order('name');
    const servers = profile.is_admin ? unwrap(await query) :
      grants.length ? unwrap(await query.in('id',grants.map(g=>g.server_id))) : [];
    return { profile, grants, prefs, servers };
  }
  async function listAdmin() {
    const [users, servers, grants] = await Promise.all([
      db.from('mc_profiles').select('id,email,is_admin').order('email'),
      db.from('mc_servers').select('id,name,sftp').order('name'),
      db.from('mc_access').select('user_id,server_id,files')
    ]);
    const g=unwrap(grants);
    return {
      users:unwrap(users).map(u=>({ name:u.email, id:u.id, admin:u.is_admin,
        access:g.filter(v=>v.user_id===u.id).map(v=>v.server_id),
        fileAccess:g.filter(v=>v.user_id===u.id && v.files).map(v=>v.server_id) })),
      servers:unwrap(servers).map(s=>({id:s.id,name:s.name,sftp:!!s.sftp}))
    };
  }
  return {
    identity, context, listAdmin,
    async preference(userId, serverId, saved, favorite) {
      unwrap(await db.from('mc_preferences').upsert({user_id:userId,server_id:serverId,saved,favorite}));
    },
    async addServer(name, ssh) { unwrap(await db.from('mc_servers').insert({name,ssh})); },
    async setSftp(id, sftp) {
      const row=unwrap(await db.from('mc_servers').update({sftp}).eq('id',id).select('id').maybeSingle());
      if (!row) throw new Error('Serveur inconnu');
    },
    async invite(email, redirectTo) {
      unwrap(await db.auth.admin.inviteUserByEmail(email,{redirectTo}));
    },
    async setAccess(userId, ids, files) {
      // Atomic replacement is performed by the restricted database function.
      unwrap(await db.rpc('mc_set_access',{p_user:userId,p_servers:ids,p_files:files}));
    }
  };
}
