import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { validHash } from './security.mjs';
import { sshSettings } from './ssh.mjs';

const derive = promisify(scrypt);
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024)
    throw new Error('Mot de passe de 12 à 1024 caractères requis');
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 64);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}
export const validUsername = name => typeof name === 'string' && /^[a-zA-Z0-9_-]{3,32}$/.test(name);
export function createStore(env) {
  const file = resolve(env.DATA_FILE || './data/console.json');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  let data;
  function save() {
    const temp = file + '.' + randomBytes(12).toString('hex') + '.tmp';
    writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  }
  if (existsSync(file)) {
    data = JSON.parse(readFileSync(file, 'utf8'));
    if (data.version !== 1 || !Array.isArray(data.users) || !Array.isArray(data.servers))
      throw new Error('Base de données invalide');
  } else {
    if (!validUsername(env.ADMIN_USER) || !validHash(env.ADMIN_PASSWORD_HASH))
      throw new Error('ADMIN_USER et ADMIN_PASSWORD_HASH valides requis au premier démarrage');
    data = { version: 1, users: [{ name: env.ADMIN_USER, hash: env.ADMIN_PASSWORD_HASH, admin: true, access: [], fileAccess: [], saved: [], favorites: [] }], servers: [] };
    if (env.SSH_TARGET) data.servers.push({ id: 'default', name: 'Serveur principal', ssh: sshSettings(env) });
    save();
  }
  return { data, save };
}
export function canAccess(user, serverId) {
  return !!user && (user.admin || user.access.includes(serverId));
}
export function canAccessFiles(user, id) {
  return canAccess(user, id) && (user.admin || (user.fileAccess || []).includes(id));
}
export function publicServers(user, servers) {
  return servers.filter(s => canAccess(user, s.id)).map(s => ({
    id: s.id, name: s.name, sftp: !!s.sftp && canAccessFiles(user, s.id), saved: user.saved.includes(s.id), favorite: user.favorites.includes(s.id)
  }));
}
