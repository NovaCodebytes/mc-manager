import ssh2 from 'ssh2';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isAbsolute, posix } from 'node:path';
import { equal } from './security.mjs';

export const MAX_FILE = 2 * 1024 * 1024;
export function sftpSettings(b) {
  if (typeof b.target !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(b.target))
    throw new Error('Cible SFTP invalide');
  const port = Number(b.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port invalide');
  if (typeof b.identity !== 'string' || !isAbsolute(b.identity) || /[\x00-\x1f]/.test(b.identity))
    throw new Error('Chemin de clé privée invalide');
  if (typeof b.fingerprint !== 'string' || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(b.fingerprint))
    throw new Error('Empreinte SHA256 invalide');
  if (typeof b.root !== 'string' || !b.root.startsWith('/') || /[\x00-\x1f\\]/.test(b.root)
      || b.root.split('/').includes('..')) throw new Error('Racine SFTP invalide');
  return { target:b.target, port, identity:b.identity, fingerprint:b.fingerprint, root:posix.normalize(b.root) };
}
export function pathParts(path) {
  if (typeof path !== 'string' || path.length > 1024 || /[\x00-\x1f\x7f\\]/.test(path))
    throw new Error('Chemin invalide');
  if (path === '') return [];
  const parts = path.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || p.length > 255)) throw new Error('Chemin invalide');
  return parts;
}
const call = (s, method, ...args) => new Promise((resolve, reject) =>
  s[method](...args, (err, value) => err ? reject(err) : resolve(value)));
const inside = (root, path) => path === root || path.startsWith(root === '/' ? '/' : root + '/');

export async function fileOperation(settings, request) {
  const key = await readFile(settings.identity);
  const [username, host] = settings.target.split('@');
  const client = new ssh2.Client();
  let timeout;
  try {
    const sftp = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => { reject(new Error('Délai SFTP dépassé')); client.destroy(); }, 20000);
      client.on('error', reject);
      client.on('close', () => reject(new Error('Connexion SFTP fermée')));
      client.on('ready', () => client.sftp((err, s) => err ? reject(err) : resolve(s)));
      client.connect({ host, port:settings.port, username, privateKey:key, readyTimeout:8000,
        hostVerifier: raw => equal('SHA256:' + createHash('sha256').update(raw).digest('base64').replace(/=+$/, ''), settings.fingerprint) });
    });
    return await operate(sftp, settings, request);
  } finally { clearTimeout(timeout); client.end(); }
}

// Kept separate from SSH connection setup for testing.
export async function operate(sftp, settings, request) {
  const root = await call(sftp, 'realpath', settings.root);
  if (!root.startsWith('/')) throw new Error('Racine invalide');
  async function resolvePath(path, allowNew = false) {
    const parts = pathParts(path);
    let current = root;
    for (let i=0; i<parts.length; i++) {
      current = posix.join(current, parts[i]);
      if (!inside(root, current)) throw new Error('Chemin hors racine');
      try {
        const attr = await call(sftp, 'lstat', current);
        if (attr.isSymbolicLink()) throw new Error('Liens symboliques interdits');
        if (i < parts.length-1 && !attr.isDirectory()) throw new Error('Dossier invalide');
      } catch (e) {
        if (allowNew && i === parts.length-1 && e.code === 2) return current;
        throw e;
      }
    }
    return current;
  }
  const path = request.path ?? '';
  const action = request.action;
  if (action === 'list') {
    const dir = await resolvePath(path);
    const entries = await call(sftp, 'readdir', dir);
    if (entries.length > 5000) throw new Error('Dossier trop volumineux');
    return { entries:entries.filter(e => e.filename !== '.' && e.filename !== '..').map(e => ({
      name:e.filename, type:e.attrs.isSymbolicLink() ? 'link' : e.attrs.isDirectory() ? 'dir' : e.attrs.isFile() ? 'file' : 'other',
      size:e.attrs.size, modified:e.attrs.mtime
    })) };
  }
  if (!pathParts(path).length) throw new Error('Action interdite sur la racine');
  if (action === 'mkdir') { await call(sftp, 'mkdir', await resolvePath(path, true)); return { ok:true }; }
  if (action === 'rename') {
    if (!pathParts(request.destination).length) throw new Error('Destination invalide');
    const from = await resolvePath(path), to = await resolvePath(request.destination, true);
    try { await call(sftp, 'lstat', to); throw new Error('Destination existante'); }
    catch (e) { if (e.code !== 2) throw e; }
    await call(sftp, 'rename', from, to); return { ok:true };
  }
  if (action === 'delete') {
    const target = await resolvePath(path), attr = await call(sftp, 'lstat', target);
    await call(sftp, attr.isDirectory() ? 'rmdir' : 'unlink', target); return { ok:true };
  }
  if (action === 'read') {
    const target = await resolvePath(path), attr = await call(sftp, 'lstat', target);
    if (!attr.isFile() || attr.size > MAX_FILE) throw new Error('Fichier invalide ou trop volumineux');
    const handle = await call(sftp, 'open', target, 'r');
    try {
      const chunks = []; let offset = 0;
      while (offset <= MAX_FILE) {
        const buf = Buffer.alloc(Math.min(32768, MAX_FILE + 1 - offset));
        const n = await call(sftp, 'read', handle, buf, 0, buf.length, offset);
        if (!n) break;
        chunks.push(buf.subarray(0,n)); offset += n;
      }
      if (offset > MAX_FILE) throw new Error('Fichier trop volumineux');
      return { base64:Buffer.concat(chunks).toString('base64') };
    } finally { await call(sftp, 'close', handle); }
  }
  if (action === 'write') {
    if (typeof request.base64 !== 'string' || request.base64.length > Math.ceil(MAX_FILE/3)*4
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(request.base64))
      throw new Error('Contenu invalide');
    const buf = Buffer.from(request.base64, 'base64');
    if (buf.length > MAX_FILE || typeof request.overwrite !== 'boolean') throw new Error('Contenu invalide');
    const target = await resolvePath(path, !request.overwrite);
    if (request.overwrite) {
      const attr = await call(sftp, 'lstat', target);
      if (!attr.isFile()) throw new Error('Fichier invalide');
    }
    const handle = await call(sftp, 'open', target, request.overwrite ? 'r+' : 'wx');
    try {
      for (let i=0; i<buf.length; i+=32768) {
        const length = Math.min(32768, buf.length-i);
        await call(sftp, 'write', handle, buf, i, length, i);
      }
      await call(sftp, 'fsetstat', handle, { size:buf.length });
    } finally { await call(sftp, 'close', handle); }
    return { ok:true };
  }
  throw new Error('Action inconnue');
}
