import { randomBytes, scryptSync } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

let password;
if (process.stdin.isTTY) {
  const sink = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const rl = createInterface({ input: process.stdin, output: sink, terminal: true });
  process.stderr.write('Mot de passe (12 caractères minimum) : ');
  password = await new Promise(resolve => rl.question('', resolve));
  process.stderr.write('\n');
  rl.close();
} else {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  password = input.replace(/\r?\n$/, '');
}
if (password.length < 12 || password.length > 1024) {
  console.error('Le mot de passe doit contenir entre 12 et 1024 caractères.');
  process.exit(1);
}
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 64);
console.log('scrypt$' + salt.toString('hex') + '$' + hash.toString('hex'));
