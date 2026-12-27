import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { appendFile } from 'node:fs/promises';
import { token, equal, verifyPassword, validCommand, parseOrigin } from './security.mjs';
import { sshSettings, callBridge } from './ssh.mjs';
import { createStore, hashPassword, validUsername, canAccess, canAccessFiles, publicServers } from './store.mjs';
import { sftpSettings, fileOperation } from './sftp.mjs';

const env = process.env;
const origin = parseOrigin(env.APP_ORIGIN, env.ALLOW_INSECURE_LOCALHOST === '1');
const publicURL = new URL(origin);
const secure = publicURL.protocol === 'https:';
const cookieName = secure ? '__Host-mc_session' : 'mc_session';
const store = createStore(env);
const { users, servers } = store.data;
const findUser = name => users.find(u => u.name === name);
const host = env.BIND_HOST || '127.0.0.1';
const port = Number(env.PORT || 8080);
if (!['127.0.0.1', '::1'].includes(host)) throw new Error('Écoute sur loopback uniquement, utilisez un reverse proxy HTTPS');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT invalide');

const sessions = new Map(), attempts = new Map(), activeRequests = new Set(), activeFiles = new Set();
const idleMs = 20 * 60_000, absoluteMs = 8 * 60 * 60_000;
const staticFiles = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/files.js', ['public/files.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['public/style.css', 'text/css; charset=utf-8']]
]);
const assets = new Map(await Promise.all([...staticFiles].map(async ([route, [file, type]]) =>
  [route, [await readFile(new URL(file, import.meta.url)), type]])));

function address(req) {
  const remote = req.socket.remoteAddress || 'unknown';
  if (env.TRUST_LOOPBACK_PROXY === '1' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
    const supplied = req.headers['x-real-ip'];
    if (typeof supplied === 'string' && isIP(supplied)) return supplied;
  }
  return remote;
}
function limited(key, max, period) {
  const now = Date.now();
  let item = attempts.get(key);
  if (!item || item.until <= now) { item = { n: 0, until: now + period }; attempts.set(key, item); }
  return ++item.n > max;
}
function session(req) {
  const cookies = (req.headers.cookie || '').split(';').map(x => x.trim());
  const raw = cookies.find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const s = raw && sessions.get(raw);
  if (!s || Date.now() - s.touched > idleMs || Date.now() - s.created > absoluteMs) {
    if (raw) sessions.delete(raw);
    return null;
  }
  s.touched = Date.now();
  const user = findUser(s.username);
  if (!user) { sessions.delete(raw); return null; }
  return { ...s, id: raw, user };
}
function cookie(id, clear = false) {
  return cookieName + '=' + id + '; Path=/; HttpOnly; SameSite=Strict' +
    (secure ? '; Secure' : '') + (clear ? '; Max-Age=0' : '; Max-Age=1200');
}
function headers(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}
function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
async function body(req, max = 4096) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('bad body');
  let size = 0, chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new Error('bad body');
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('bad body');
  return value;
}
function audit(event, detail) {
  if (!env.AUDIT_LOG) return;
  // Do not store console arguments, which may contain secrets.
  appendFile(env.AUDIT_LOG, JSON.stringify({ time: new Date().toISOString(), event, ...detail }) + '\n',
    { mode: 0o600 }).catch(() => console.error('Échec écriture du journal d’audit'));
}

const server = http.createServer({ requestTimeout: 20000, headersTimeout: 10000 }, async (req, res) => {
  headers(res);
  try {
    if (req.headers.host !== publicURL.host) return json(res, 400, { error: 'Hôte invalide' });
    const path = new URL(req.url, origin).pathname;
    const ip = address(req);
    if (req.method === 'GET' && assets.has(path)) {
      const [data, type] = assets.get(path);
      res.writeHead(200, { 'Content-Type': type }); return res.end(data);
    }
    if (req.method === 'GET' && path === '/api/session') {
      const s = session(req);
      if (s) res.setHeader('Set-Cookie', cookie(s.id));
      return json(res, 200, s ? { authenticated: true, csrf: s.csrf, username: s.user.name, admin: s.user.admin } : { authenticated: false });
    }
    if (req.method !== 'POST' || !path.startsWith('/api/')) return json(res, 404, { error: 'Introuvable' });
    if (req.headers.origin !== origin) return json(res, 403, { error: 'Origine refusée' });
    if (path === '/api/login') {
      if (limited('login-ip:' + ip, 10, 15 * 60_000) || limited('login-global', 100, 15 * 60_000))
        return json(res, 429, { error: 'Trop de tentatives. Réessayez plus tard.' });
      const b = await body(req);
      const user = findUser(b.username);
      const passwordOK = await verifyPassword(b.password, user?.hash || users[0].hash);
      if (!user || !passwordOK) {
        audit('login_failed', { ip }); return json(res, 401, { error: 'Identifiants invalides' });
      }
      const old = session(req); if (old) sessions.delete(old.id);
      if (sessions.size >= 100) return json(res, 503, { error: 'Trop de sessions' });
      const id = token(), csrf = token(), now = Date.now();
      sessions.set(id, { csrf, username: user.name, created: now, touched: now });
      res.setHeader('Set-Cookie', cookie(id));
      audit('login', { ip });
      return json(res, 200, { authenticated: true, csrf, username: user.name, admin: user.admin });
    }
    const s = session(req);
    if (!s) return json(res, 401, { error: 'Session expirée' });
    if (!equal(req.headers['x-csrf-token'], s.csrf)) return json(res, 403, { error: 'Jeton CSRF invalide' });
    res.setHeader('Set-Cookie', cookie(s.id));
    if (path === '/api/logout') {
      sessions.delete(s.id); res.setHeader('Set-Cookie', cookie('', true));
      audit('logout', { ip }); return json(res, 200, { ok: true });
    }
    if (path === '/api/servers') {
      return json(res, 200, { servers: publicServers(s.user, servers) });
    }
    if (path === '/api/preferences') {
      const b = await body(req);
      if (!servers.some(v => v.id === b.id) || !canAccess(s.user, b.id)
          || typeof b.saved !== 'boolean' || typeof b.favorite !== 'boolean' || (b.favorite && !b.saved))
        return json(res, 400, { error: 'Préférences invalides' });
      s.user.saved = s.user.saved.filter(id => id !== b.id);
      s.user.favorites = s.user.favorites.filter(id => id !== b.id);
      if (b.saved) s.user.saved.push(b.id);
      if (b.favorite) s.user.favorites.push(b.id);
      store.save();
      return json(res, 200, { servers: publicServers(s.user, servers) });
    }
    if (path.startsWith('/api/admin/')) {
      if (!s.user.admin) return json(res, 403, { error: 'Accès réservé à l’administrateur' });
      if (path === '/api/admin/list') return json(res, 200, {
        users: users.map(u => ({ name: u.name, admin: u.admin, access: u.access, fileAccess: u.fileAccess || [] })),
        servers: servers.map(v => ({ id: v.id, name: v.name, sftp: !!v.sftp }))
      });
      const b = await body(req);
      if (path === '/api/admin/server') {
        if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 60)
          return json(res, 400, { error: 'Nom de serveur invalide' });
        let ssh;
        try { ssh = sshSettings({ SSH_TARGET: b.target, SSH_PORT: b.port,
          SSH_IDENTITY_FILE: b.identity, SSH_KNOWN_HOSTS: b.known }); }
        catch (e) { return json(res, 400, { error: e.message }); }
        servers.push({ id: token(), name: b.name.trim(), ssh });
        store.save(); audit('server_created', { actor: s.user.name });
        return json(res, 200, { ok: true });
      }
      if (path === '/api/admin/sftp') {
        const server = servers.find(v => v.id === b.id);
        if (!server) return json(res, 400, { error: 'Serveur inconnu' });
        try { server.sftp = sftpSettings(b); } catch (e) { return json(res, 400, { error: e.message }); }
        store.save(); audit('sftp_configured', { actor: s.user.name, serverId: server.id });
        return json(res, 200, { ok: true });
      }
      if (path === '/api/admin/user') {
        if (!validUsername(b.name) || findUser(b.name)) return json(res, 400, { error: 'Identifiant invalide ou déjà utilisé' });
        let hash;
        try { hash = await hashPassword(b.password); } catch (e) { return json(res, 400, { error: e.message }); }
        if (findUser(b.name)) return json(res, 400, { error: 'Identifiant déjà utilisé' });
        users.push({ name: b.name, hash, admin: false, access: [], fileAccess: [], saved: [], favorites: [] });
        store.save(); audit('user_created', { actor: s.user.name, name: b.name });
        return json(res, 200, { ok: true });
      }
      if (path === '/api/admin/access') {
        const user = findUser(b.name);
        if (!user || user.admin || !Array.isArray(b.access) || b.access.length > servers.length
            || !b.access.every(id => servers.some(v => v.id === id))
            || (b.fileAccess !== undefined && (!Array.isArray(b.fileAccess) || !b.fileAccess.every(id => b.access.includes(id)))))
          return json(res, 400, { error: 'Accès invalides' });
        user.access = [...new Set(b.access)];
        user.fileAccess = [...new Set(b.fileAccess || [])];
        user.saved = user.saved.filter(id => canAccess(user, id));
        user.favorites = user.favorites.filter(id => canAccess(user, id));
        store.save(); audit('access_updated', { actor: s.user.name, name: user.name });
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'Introuvable' });
    }
    if (path === '/api/files') {
      if (limited('files:' + s.id, 180, 60_000) || activeFiles.has(s.id) || activeFiles.size >= 4)
        return json(res, 429, { error: 'Gestionnaire occupé, réessaie dans un instant.' });
      const b = await body(req, 3_000_000);
      const server = servers.find(v => v.id === b.serverId);
      if (!server?.sftp || !canAccessFiles(s.user, server.id)) return json(res, 403, { error: 'Accès SFTP refusé' });
      if (activeFiles.has(s.id) || activeFiles.size >= 4) return json(res, 429, { error: 'Gestionnaire occupé' });
      activeFiles.add(s.id);
      try {
        const result = await fileOperation(server.sftp, b);
        if (['write','delete','rename','mkdir'].includes(b.action))
          audit('sftp_' + b.action, { actor: s.user.name, serverId: server.id });
        return json(res, 200, result);
      } catch {
        return json(res, 400, { error: 'Action SFTP impossible. Vérifie le chemin, les droits et la connexion.' });
      } finally { activeFiles.delete(s.id); }
    }
    if (!['/api/logs', '/api/command'].includes(path)) return json(res, 404, { error: 'Introuvable' });
    if (limited('api:' + s.id, 120, 60_000))
      return json(res, 429, { error: 'Requête déjà en cours ou limite atteinte' });
    const b = await body(req);
    const server = servers.find(v => v.id === b.serverId);
    if (!server || !canAccess(s.user, server.id)) return json(res, 403, { error: 'Serveur inaccessible' });
    if (path === '/api/command' && !validCommand(b.command))
      return json(res, 400, { error: 'Commande invalide, sans / ni caractères de contrôle' });
    if (activeRequests.has(s.id)) return json(res, 429, { error: 'Requête déjà en cours' });
    activeRequests.add(s.id);
    try {
      const result = await callBridge(server.ssh, path === '/api/logs' ? { action: 'logs' } : { action: 'command', command: b.command });
      if (path === '/api/command') audit('command_sent', { ip, actor: s.user.name, serverId: server.id, verb: b.command.split(' ')[0] });
      return json(res, 200, path === '/api/logs' ? { text: String(result.text || '') } : { ok: true });
    } catch {
      return json(res, 502, { error: 'Console SSH indisponible. Vérifiez la passerelle distante.' });
    } finally { activeRequests.delete(s.id); }
  } catch {
    if (!res.headersSent) json(res, 400, { error: 'Requête invalide' });
    else res.end();
  }
});
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.touched > idleMs || now - s.created > absoluteMs) sessions.delete(id);
  for (const [id, a] of attempts) if (a.until <= now) attempts.delete(id);
}, 60_000).unref();
server.listen(port, host, () => console.log('Console démarrée sur ' + host + ':' + port));
