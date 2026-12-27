import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

export function sshSettings(env) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(env.SSH_TARGET || ''))
    throw new Error('SSH_TARGET doit être user@hostname ou user@IPv4');
  const port = Number(env.SSH_PORT || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SSH_PORT invalide');
  for (const key of ['SSH_IDENTITY_FILE', 'SSH_KNOWN_HOSTS']) {
    if (!isAbsolute(env[key] || '') || /[\s\x00]/.test(env[key])) throw new Error(key + ' doit être un chemin absolu sans espace');
  }
  return { target: env.SSH_TARGET, port, identity: env.SSH_IDENTITY_FILE, known: env.SSH_KNOWN_HOSTS };
}

export function callBridge(settings, request) {
  const args = ['-F', '/dev/null', '-T', '-p', String(settings.port), '-i', settings.identity,
    '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UserKnownHostsFile=' + settings.known, '-o', 'GlobalKnownHostsFile=/dev/null',
    '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=8',
    '--', settings.target, 'mc-console-v1'];
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    let bytes = 0, chunks = [], settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(new Error('Délai SSH dépassé')); }, 15000);
    child.on('error', () => finish(new Error('Impossible de lancer SSH')));
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 2_000_000) { child.kill('SIGKILL'); finish(new Error('Réponse SSH trop grande')); }
      else chunks.push(chunk);
    });
    child.stderr.resume(); // Never expose SSH diagnostics or key paths to the browser.
    child.stdin.on('error', () => {});
    child.on('close', code => {
      if (code !== 0) return finish(new Error('Connexion SSH indisponible'));
      try {
        const response = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (response.ok !== true) return finish(new Error('Passerelle console indisponible'));
        finish(null, response);
      } catch { finish(new Error('Réponse SSH invalide')); }
    });
    child.stdin.end(JSON.stringify(request) + '\n');
  });
}
