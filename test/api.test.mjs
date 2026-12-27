import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createHandler } from '../app.mjs';

const admin='00000000-0000-0000-0000-000000000001';
const staff='00000000-0000-0000-0000-000000000002';
const serverId='00000000-0000-0000-0000-000000000003';
test('API protège les serveurs et isole les préférences', async () => {
  const server={id:serverId,name:'Survie',ssh:{identity:'/secret'},sftp:{root:'/minecraft'}};
  let grants=[], prefs=[];
  const repo={
    identity:async t=>t==='admin-token'?admin:t==='staff-token'?staff:null,
    context:async id=>({profile:{id,email:id,is_admin:id===admin},grants:id===staff?grants:[],
      prefs:prefs.filter(p=>p.user===id),servers:id===admin || grants.length?[server]:[]}),
    preference:async (user,server_id,saved,favorite)=>{ prefs=prefs.filter(p=>p.user!==user || p.server_id!==server_id); prefs.push({user,server_id,saved,favorite}); },
    setAccess:async (user,ids,files)=>{grants=ids.map(server_id=>({server_id,files:files.includes(server_id)}));},
    listAdmin:async()=>({users:[],servers:[]})
  };
  const origin='http://127.0.0.1:8080';
  const handler=createHandler({repo,appOrigin:origin,apiOrigin:origin,siteUrl:origin,
    bridge:async()=>({text:'logs de test'}),files:async()=>({entries:[]})});
  async function post(path,body={},token='staff-token',from=origin) {
    const req=Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req,{method:'POST',url:path,socket:{remoteAddress:'127.0.0.1'},
      headers:{host:'127.0.0.1:8080',origin:from,'content-type':'application/json',
        ...(token?{authorization:'Bearer '+token}:{})}});
    const res={headers:{},setHeader(k,v){this.headers[k]=v;},
      writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);},
      end(data){this.data=data;}};
    await handler(req,res);
    return {status:res.status,json:async()=>JSON.parse(res.data)};
  }
  try {
    assert.equal((await post('/api/servers',{},'staff-token','https://evil.example')).status,403);
    assert.equal((await post('/api/servers',{},'')).status,401);
    assert.equal((await post('/api/servers',{},'invalid')).status,401);
    assert.deepEqual((await (await post('/api/servers')).json()).servers,[]);
    assert.equal((await post('/api/logs',{serverId})).status,403);
    assert.equal((await post('/api/admin/list')).status,403);
    assert.equal((await post('/api/admin/access',{userId:staff,access:[serverId],fileAccess:[]},'admin-token')).status,200);
    assert.equal((await post('/api/preferences',{id:serverId,saved:true,favorite:true})).status,200);
    const list=(await (await post('/api/servers')).json()).servers;
    assert.deepEqual(list,[{id:serverId,name:'Survie',sftp:false,saved:true,favorite:true}]);
    assert.equal((await (await post('/api/servers',{},'admin-token')).json()).servers[0].favorite,false);
    assert.equal((await post('/api/files',{serverId,action:'list'})).status,403);
    assert.equal((await post('/api/admin/access',{userId:staff,access:[serverId],fileAccess:[serverId]},'admin-token')).status,200);
    assert.equal((await post('/api/files',{serverId,action:'list'})).status,200);
    assert.equal((await (await post('/api/logs',{serverId})).json()).text,'logs de test');
    assert.equal((await post('/api/command',{serverId,command:'say test'})).status,200);
    assert.equal((await post('/api/command',{serverId,command:'say a\nop staff'})).status,400);
  } finally {}
});
