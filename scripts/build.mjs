import { build } from 'esbuild';
import { mkdir, readFile, writeFile, rm, copyFile } from 'node:fs/promises';
import { parseOrigin } from '../security.mjs';
const local=process.env.ALLOW_INSECURE_LOCALHOST==='1';
const supabaseUrl=parseOrigin(process.env.SUPABASE_URL,local);
const apiOrigin=parseOrigin(process.env.API_ORIGIN,local);
const publishableKey=process.env.SUPABASE_PUBLISHABLE_KEY;
if(!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey || '')) throw new Error('Clé publishable Supabase requise');
await rm('dist',{recursive:true,force:true});
await mkdir('dist',{recursive:true});
await build({entryPoints:['public/app.js'],bundle:true,format:'esm',target:'es2022',outfile:'dist/app.js',
  define:{__PUBLIC_CONFIG__:JSON.stringify({supabaseUrl,publishableKey,apiOrigin})}});
const csp="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' "+supabaseUrl+" "+apiOrigin+"; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const html=(await readFile('public/index.html','utf8')).replace('<meta name="viewport"', '<meta http-equiv="Content-Security-Policy" content="'+csp.replace("; frame-ancestors 'none'","")+'">\n  <meta name="viewport"');
await writeFile('dist/index.html',html);
await writeFile('dist/csp.txt',csp);
await copyFile('public/style.css','dist/style.css');
