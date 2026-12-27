import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { validCommand, validHash, verifyPassword, parseOrigin, equal } from '../security.mjs';
import { sshSettings } from '../ssh.mjs';

test('commandes Minecraft sans caractères de contrôle', () => {
  for (const command of ['say Bonjour', 'list', 'time set day']) assert.equal(validCommand(command), true);
  for (const command of ['', '/op user', 'say a\nop user', ' say hi', 'a'.repeat(301), null])
    assert.equal(validCommand(command), false);
});
test('mot de passe scrypt', async () => {
  const salt = randomBytes(16);
  const hash = 'scrypt$' + salt.toString('hex') + '$' + scryptSync('long password test', salt, 64).toString('hex');
  assert.equal(validHash(hash), true);
  assert.equal(await verifyPassword('long password test', hash), true);
  assert.equal(await verifyPassword('wrong', hash), false);
  assert.equal(await verifyPassword('anything', 'invalid'), false);
  assert.equal(equal('abc', 'abc'), true);
  assert.equal(equal('abc', 'abd'), false);
});
test('origines HTTPS et exception locale explicite', () => {
  assert.equal(parseOrigin('https://console.example.com'), 'https://console.example.com');
  assert.throws(() => parseOrigin('http://console.example.com', true));
  assert.throws(() => parseOrigin('http://localhost:8080'));
  assert.equal(parseOrigin('http://localhost:8080', true), 'http://localhost:8080');
  assert.throws(() => parseOrigin('https://example.com/path'));
});
test('paramètres SSH', () => {
  const env = { SSH_TARGET: 'mcconsole@host.example', SSH_IDENTITY_FILE: '/keys/id', SSH_KNOWN_HOSTS: '/keys/hosts' };
  assert.equal(sshSettings(env).port, 22);
  assert.throws(() => sshSettings({ ...env, SSH_TARGET: '-oProxyCommand=bad' }));
  assert.throws(() => sshSettings({ ...env, SSH_IDENTITY_FILE: 'relative' }));
  assert.throws(() => sshSettings({ ...env, SSH_PORT: '0' }));
});
