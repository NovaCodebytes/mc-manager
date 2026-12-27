import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { operate, pathParts, sftpSettings } from '../sftp.mjs';

function localAdapter() {
  const wrap = fn => (...args) => {
    const cb = args.pop();
    try { cb(null, fn(...args)); } catch (e) { if (e.code === 'ENOENT') e.code = 2; cb(e); }
  };
  return {
    realpath:wrap(fs.realpathSync), lstat:wrap(fs.lstatSync),
    readdir:wrap(p=>fs.readdirSync(p).map(filename=>({ filename, attrs:fs.lstatSync(join(p,filename)) }))),
    mkdir:wrap(fs.mkdirSync), rename:wrap(fs.renameSync), unlink:wrap(fs.unlinkSync), rmdir:wrap(fs.rmdirSync),
    open:wrap(fs.openSync), close:wrap(fs.closeSync),
    read:wrap((fd,b,o,l,p)=>fs.readSync(fd,b,o,l,p)),
    write:wrap((fd,b,o,l,p)=>fs.writeSync(fd,b,o,l,p)),
    fsetstat:wrap((fd,a)=>fs.ftruncateSync(fd,a.size))
  };
}
test('validation SFTP et chemins relatifs', () => {
  for (const p of ['../secret','a/../b','/etc','a//b','a\\b','x\nz']) assert.throws(()=>pathParts(p));
  assert.deepEqual(pathParts('plugins/config.yml'), ['plugins','config.yml']);
  assert.throws(()=>sftpSettings({target:'u@host', identity:'/key', root:'/', fingerprint:'untrusted'}));
  const config=sftpSettings({target:'u@host', identity:'/key', root:'/server', fingerprint:'SHA256:'+'a'.repeat(43)});
  assert.equal(config.port,22);
});
test('opérations fichiers et protection des liens symboliques', async () => {
  const dir=fs.mkdtempSync(join(tmpdir(),'mc-sftp-')), root=join(dir,'root');
  fs.mkdirSync(root); fs.writeFileSync(join(dir,'secret'),'secret');
  fs.symlinkSync(join(dir,'secret'),join(root,'link'));
  const run = req => operate(localAdapter(),{root},req);
  try {
    await run({action:'mkdir',path:'plugins'});
    await run({action:'write',path:'plugins/config.yml',base64:Buffer.from('abc').toString('base64'),overwrite:false});
    assert.equal(Buffer.from((await run({action:'read',path:'plugins/config.yml'})).base64,'base64').toString(),'abc');
    await run({action:'write',path:'plugins/config.yml',base64:Buffer.from('x').toString('base64'),overwrite:true});
    assert.equal(fs.readFileSync(join(root,'plugins/config.yml'),'utf8'),'x');
    await run({action:'rename',path:'plugins/config.yml',destination:'plugins/new.yml'});
    assert.equal((await run({action:'list',path:'plugins'})).entries[0].name,'new.yml');
    await assert.rejects(run({action:'read',path:'link'}));
    await assert.rejects(run({action:'write',path:'link',base64:'eA==',overwrite:true}));
    await assert.rejects(run({action:'delete',path:'../secret'}));
    await assert.rejects(run({action:'delete',path:''}));
    await run({action:'delete',path:'plugins/new.yml'});
    await run({action:'delete',path:'plugins'});
    assert.equal(fs.readFileSync(join(dir,'secret'),'utf8'),'secret');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
