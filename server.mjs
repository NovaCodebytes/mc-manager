import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { parseOrigin } from './security.mjs';
import { supabaseConfig, createRepository } from './supabase.mjs';
import { createHandler } from './app.mjs';

const env=process.env, local=env.ALLOW_INSECURE_LOCALHOST==='1';
const appOrigin=parseOrigin(env.APP_ORIGIN,local);
const apiOrigin=parseOrigin(env.API_ORIGIN || env.APP_ORIGIN,local);
const site=new URL(env.SITE_URL || appOrigin);
if(site.origin!==appOrigin || site.username || site.password || site.search || site.hash)
  throw new Error('SITE_URL doit appartenir à APP_ORIGIN');
const host=env.BIND_HOST || '127.0.0.1', port=Number(env.PORT || 8080);
if(!['127.0.0.1','::1'].includes(host) || !Number.isInteger(port) || port<1 || port>65535)
  throw new Error('Adresse d’écoute invalide');
const repo=createRepository(supabaseConfig(env));
const assets=new Map();
try {
  const csp=await readFile(new URL('./dist/csp.txt',import.meta.url),'utf8');
  for(const [route,file,type] of [['/','index.html','text/html; charset=utf-8'],['/app.js','app.js','text/javascript; charset=utf-8'],['/style.css','style.css','text/css; charset=utf-8']])
    assets.set(route,[await readFile(new URL('./dist/'+file,import.meta.url)),type,csp]);
} catch(e) { if(e.code!=='ENOENT') throw e; }
http.createServer({requestTimeout:30000,headersTimeout:10000},createHandler({
  repo,appOrigin,apiOrigin,siteUrl:site.href,env,assets
})).listen(port,host,()=>console.log('API démarrée sur '+host+':'+port));
