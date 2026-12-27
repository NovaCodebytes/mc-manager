import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore, hashPassword, canAccess, publicServers, validUsername } from '../store.mjs';
import { verifyPassword } from '../security.mjs';

test('comptes, accès et favoris persistants et isolés', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-store-'));
  try {
    const hash = await hashPassword('a long test password');
    const env = { DATA_FILE: join(dir, 'data.json'), ADMIN_USER: 'admin', ADMIN_PASSWORD_HASH: hash };
    const store = createStore(env);
    const user = { name: 'staff', hash, admin: false, access: ['one'], saved: ['one'], favorites: ['one'] };
    store.data.users.push(user);
    store.data.servers.push({ id: 'one', name: 'Survie', ssh: { identity: '/secret' } }, { id: 'two', name: 'Lobby' });
    store.save();
    assert.equal(statSync(env.DATA_FILE).mode & 0o777, 0o600);
    const restored = createStore(env).data;
    assert.equal(canAccess(restored.users[1], 'two'), false);
    assert.deepEqual(publicServers(restored.users[1], restored.servers), [{ id:'one', name:'Survie', sftp:false, saved:true, favorite:true }]);
    assert.equal(await verifyPassword('a long test password', restored.users[1].hash), true);
    assert.equal(validUsername('../admin'), false);
    await assert.rejects(hashPassword('short'));
  } finally { rmSync(dir, { recursive:true, force:true }); }
});
