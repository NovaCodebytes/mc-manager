import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive = promisify(scrypt);
export const token = () => randomBytes(32).toString('hex');
export function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function validHash(hash) {
  return typeof hash === 'string' && /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/.test(hash);
}
export async function verifyPassword(password, hash) {
  if (typeof password !== 'string' || password.length > 1024 || !validHash(hash)) return false;
  const [, salt, expected] = hash.split('$');
  const actual = await derive(password, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}
export function validCommand(command) {
  return typeof command === 'string' && command.length > 0 && command.length <= 300
    && command.trim() === command && !/[\x00-\x1f\x7f-\x9f]/.test(command)
    && !command.startsWith('/');
}
export function parseOrigin(value, allowLocal = false) {
  let u;
  try { u = new URL(value); } catch { throw new Error('APP_ORIGIN invalide'); }
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error('APP_ORIGIN doit être une origine');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(allowLocal && local && u.protocol === 'http:'))
    throw new Error('HTTPS requis sauf développement local explicite');
  return u.origin;
}
