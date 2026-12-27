import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { hashPassword } from '../store.mjs';

test('API protège les serveurs et conserve les favoris par compte', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-api-'));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const hash = await hashPassword('administrator password');
  writeFileSync(join(dir, 'ssh'), '#!/usr/bin/env node\nlet s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>console.log(JSON.stringify({ok:true,text:"logs de test"})));\n', { mode: 0o755 });
  const child = spawn(process.execPath, ['server.mjs'], { env: {
    ...process.env, PATH: dir + delimiter + process.env.PATH, APP_ORIGIN: origin,
    ALLOW_INSECURE_LOCALHOST:'1', BIND_HOST:'127.0.0.1', PORT:String(port),
    ADMIN_USER:'admin', ADMIN_PASSWORD_HASH:hash, DATA_FILE:join(dir,'db.json'),
    SSH_TARGET:'mcconsole@example.com', SSH_PORT:'22', SSH_IDENTITY_FILE:'/keys/id', SSH_KNOWN_HOSTS:'/keys/hosts'
  }, stdio:['ignore','pipe','pipe'] });
  try {
    await new Promise((resolve,reject) => {
      const timeout = setTimeout(() => reject(new Error('Démarrage trop lent')), 5000);
      child.stdout.once('data', () => { clearTimeout(timeout); resolve(); });
      child.once('exit', code => { clearTimeout(timeout); reject(new Error('Arrêt ' + code)); });
    });
    async function post(path, body, session, from = origin) {
      return fetch(origin + path, { method:'POST', headers: {
        origin:from, 'content-type':'application/json',
        ...(session ? { cookie:session.cookie, 'x-csrf-token':session.csrf } : {})
      }, body:JSON.stringify(body) });
    }
    async function login(username, password) {
      const res = await post('/api/login', { username, password });
      assert.equal(res.status, 200);
      const data = await res.json();
      return { cookie:res.headers.get('set-cookie').split(';')[0], csrf:data.csrf };
    }
    assert.equal((await post('/api/login', {}, null, 'https://evil.example')).status, 403);
    const admin = await login('admin', 'administrator password');
    assert.equal((await post('/api/admin/user', { name:'staff', password:'staff long password' }, admin)).status, 200);
    const staff = await login('staff', 'staff long password');
    assert.equal((await post('/api/admin/sftp', {id:'default', target:'files@example.com', port:22,
      identity:'/keys/files', fingerprint:'SHA256:'+'a'.repeat(43), root:'/minecraft'}, admin)).status, 200);
    assert.equal((await post('/api/files', {serverId:'default', action:'list', path:''}, staff)).status, 403);
    assert.deepEqual((await (await post('/api/servers', {}, staff)).json()).servers, []);
    assert.equal((await post('/api/logs', { serverId:'default' }, staff)).status, 403);
    assert.equal((await post('/api/admin/access', { name:'staff', access:['default'] }, staff)).status, 403);
    assert.equal((await post('/api/admin/access', { name:'staff', access:['default'], fileAccess:[] }, admin)).status, 200);
    assert.equal((await post('/api/preferences', { id:'default', saved:true, favorite:true }, staff)).status, 200);
    const list = (await (await post('/api/servers', {}, staff)).json()).servers;
    assert.equal(list[0].favorite, true);
    assert.equal(list[0].sftp, false);
    assert.equal((await post('/api/files', {serverId:'default', action:'list', path:''}, staff)).status, 403);
    assert.equal((await post('/api/admin/access', {name:'staff', access:['default'], fileAccess:['default']}, admin)).status, 200);
    assert.equal((await (await post('/api/servers', {}, staff)).json()).servers[0].sftp, true);
    assert.equal((await (await post('/api/servers', {}, admin)).json()).servers[0].favorite, false);
    assert.equal((await (await post('/api/logs', { serverId:'default' }, staff)).json()).text, 'logs de test');
    assert.equal((await post('/api/command', { serverId:'default', command:'say test' }, staff)).status, 200);
    assert.equal((await post('/api/command', { serverId:'default', command:'say a\nop staff' }, staff)).status, 400);
    assert.equal((await post('/api/logout', {}, staff)).status, 200);
    assert.equal((await post('/api/servers', {}, staff)).status, 401);
  } finally { child.kill(); rmSync(dir, { recursive:true, force:true }); }
});
