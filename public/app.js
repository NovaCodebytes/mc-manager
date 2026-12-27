import { supabase, config, inviteOrRecovery } from './auth.js';
import { setupFiles } from './files.js';
const $ = id => document.getElementById(id);
let session = null, setupPassword = inviteOrRecovery, currentUser = '', selected = '', servers = [], adminData, timer, polling = false, sending = false, tab = 'console';
function error(message = '') { $('error').textContent = message; }
function signedOut() {
  currentUser = ''; selected = ''; servers = []; adminData = null; clearInterval(timer); files.reset();
  $('workspace').hidden = true; $('console').hidden = true; $('admin').hidden = true; $('account-bar').hidden = true; $('welcome').hidden = false;
  $('login').hidden = false; $('password-setup').hidden = true; $('logs').textContent = ''; $('command').value = '';
  $('servers').replaceChildren(); $('access-servers').replaceChildren();
}
async function request(path, data) {
  if (!session?.access_token) throw new Error('Connexion requise');
  const response = await fetch((config.apiOrigin || location.origin) + path, {
    method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer '+session.access_token},
    body:JSON.stringify(data || {}), cache:'no-store', credentials:'omit'
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Erreur');
  return result;
}
function button(label, action) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'secondary'; b.textContent = label;
  b.addEventListener('click', async () => { error(); try { await action(); } catch (e) { error(e.message); } });
  return b;
}
function renderServers() {
  const list = $('servers'); list.replaceChildren();
  if (!servers.length) { list.textContent = 'Aucun serveur attribué. Contacte un administrateur.'; return; }
  for (const s of [...servers].sort((a,b) => Number(b.favorite)-Number(a.favorite) || Number(b.saved)-Number(a.saved))) {
    const row = document.createElement('div'); row.className = 'server-card' + (selected === s.id ? ' selected' : '');
    const name = document.createElement('strong'); name.textContent = s.name; row.append(name);
    const actions = document.createElement('div'); actions.className = 'server-actions';
    actions.append(button(s.saved ? 'Retirer de mes serveurs' : 'Enregistrer', () => preference(s.id, !s.saved, false)));
    if (s.saved) {
      actions.append(button(s.favorite ? '★ Favori' : '☆ Ajouter aux favoris', () => preference(s.id, true, !s.favorite)));
      actions.append(button('Ouvrir', () => openServer(s.id)));
    }
    row.append(actions); list.append(row);
  }
}
async function preference(id, saved, favorite) {
  await request('/api/preferences', { id, saved, favorite });
  servers = (await request('/api/servers')).servers;
  if (selected === id && !saved) { selected = ''; clearInterval(timer); $('console').hidden = true; $('welcome').hidden = false; $('logs').textContent = ''; files.reset(); }
  renderServers();
}
async function loadServers() { servers = (await request('/api/servers', {})).servers; renderServers(); }
async function openServer(id) {
  selected = id; clearInterval(timer); $('console').hidden = false; $('welcome').hidden = true;
  files.reset(); showTab('console'); renderServers();
  $('server-name').textContent = servers.find(s => s.id === id)?.name || 'Serveur';
  $('logs').textContent = ''; $('status').textContent = 'Connexion…'; $('status').classList.remove('online');
  await refresh(); if (selected === id) { clearInterval(timer); timer = setInterval(refresh, 3000); }
}
async function refresh() {
  if (!session || !selected || polling || sending || tab !== 'console') return;
  const id = selected; polling = true;
  try {
    const { text } = await request('/api/logs', { serverId: id });
    if (selected !== id) return;
    const log = $('logs'), bottom = log.scrollHeight-log.scrollTop-log.clientHeight < 40;
    log.textContent = text; if (bottom) log.scrollTop = log.scrollHeight;
    $('status').textContent = 'Console connectée'; $('status').classList.add('online'); $('status').title = '';
  } catch (e) { if (selected === id) { $('status').textContent = 'Console indisponible'; $('status').classList.remove('online'); $('status').title = e.message; } }
  finally { polling = false; }
}
async function loadAdmin() {
  adminData = await request('/api/admin/list', {});
  const sftpSelect = $('sftp-server'); sftpSelect.replaceChildren();
  for (const s of adminData.servers) { const opt = document.createElement('option'); opt.value=s.id; opt.textContent=s.name + (s.sftp ? ' · configuré' : ''); sftpSelect.append(opt); }
  const select = $('access-user'); select.replaceChildren();
  for (const u of adminData.users.filter(u => !u.admin)) {
    const option = document.createElement('option'); option.value = u.id; option.textContent = u.name; select.append(option);
  }
  renderAccess();
}
function renderAccess() {
  const user = adminData?.users.find(u => u.id === $('access-user').value);
  const list = $('access-servers'); list.replaceChildren();
  if (!user) { list.textContent = 'Crée un compte pour attribuer ses accès.'; return; }
  for (const s of adminData.servers) {
    const group = document.createElement('div'); group.className='access-group';
    const make = (text, kind, checked) => {
      const label=document.createElement('label'), box=document.createElement('input');
      box.type='checkbox'; box.value=s.id; box.dataset.kind=kind; box.checked=checked;
      label.className='check'; label.append(box,document.createTextNode(text)); group.append(label); return box;
    };
    const consoleBox=make(s.name+' · Console','console',user.access.includes(s.id));
    const fileBox=make('Fichiers SFTP','files',(user.fileAccess || []).includes(s.id));
    fileBox.disabled=!consoleBox.checked || !s.sftp;
    consoleBox.addEventListener('change',()=>{ fileBox.disabled=!consoleBox.checked || !s.sftp; if(fileBox.disabled) fileBox.checked=false; });
    list.append(group);
  }
}
$('access-user').addEventListener('change', renderAccess);
async function signedIn() {
  const profile=await request('/api/session');
  currentUser=session.user.id; $('login').hidden=true; $('password-setup').hidden=true;
  $('workspace').hidden=false; $('account-bar').hidden=false; $('account').textContent=profile.username;
  $('admin').hidden=!profile.admin;
  await loadServers(); if(profile.admin) await loadAdmin();
}
async function authChanged(event, next) {
  session=next;
  if(!next) { setupPassword=false; signedOut(); return; }
  if(event==='PASSWORD_RECOVERY') setupPassword=true;
  if(setupPassword) {
    $('login').hidden=true; $('workspace').hidden=true; $('password-setup').hidden=false; return;
  }
  if(currentUser===next.user.id) return;
  try { await signedIn(); } catch(e) { error(e.message); }
}
$('login-form').addEventListener('submit',async e=>{
  e.preventDefault(); error(); const form=e.currentTarget, data=Object.fromEntries(new FormData(form));
  const {error:err}=await supabase.auth.signInWithPassword(data);
  if(err) error(err.message); else form.reset();
});
$('reset-password').addEventListener('click',async()=>{
  error(); const email=$('login-form').elements.email.value;
  if(!email) { error('Saisis ton adresse email.'); return; }
  const {error:err}=await supabase.auth.resetPasswordForEmail(email,{redirectTo:location.origin+location.pathname});
  error(err ? err.message : 'Si le compte existe, un email de réinitialisation a été envoyé.');
});
$('password-form').addEventListener('submit',async e=>{
  e.preventDefault(); error();
  const {password}=Object.fromEntries(new FormData(e.currentTarget));
  const {error:err}=await supabase.auth.updateUser({password});
  if(err) { error(err.message); return; }
  setupPassword=false; history.replaceState(null,'',location.pathname);
  try { await signedIn(); } catch(e) { error(e.message); }
});
$('command-form').addEventListener('submit', async e => {
  e.preventDefault(); error(); const command = $('command').value.trim().replace(/^\//, ''), id = selected;
  if (!command || !id || sending) return;
  sending = true;
  try {
    while (polling) await new Promise(resolve => setTimeout(resolve, 50));
    await request('/api/command', { command, serverId: id }); $('command').value = '';
  } catch (err) { error(err.message); }
  finally { sending = false; }
  await refresh();
});
for (const [formId, endpoint] of [['server-form','server'], ['user-form','invite'], ['sftp-form','sftp']]) {
  $(formId).addEventListener('submit', async e => {
    e.preventDefault(); error(); const form = e.currentTarget;
    try {
      await request('/api/admin/' + endpoint, Object.fromEntries(new FormData(form)));
      form.reset(); await loadAdmin(); await loadServers();
    } catch (err) { error(err.message); }
  });
}
$('access-form').addEventListener('submit', async e => {
  e.preventDefault(); error();
  const userId = $('access-user').value;
  const checked = kind => [...$('access-servers').querySelectorAll('input[data-kind="'+kind+'"]:checked')].map(b=>b.value);
  const access=checked('console'), fileAccess=checked('files');
  if (!userId) return;
  try { await request('/api/admin/access', { userId, access, fileAccess }); await loadAdmin(); }
  catch (err) { error(err.message); }
});
$('logout').addEventListener('click', async () => {
  const {error:err}=await supabase.auth.signOut();
  if(err) error(err.message);
});

function showTab(next) {
  error(); tab = next;
  $('console-panel').hidden = next !== 'console'; $('files-panel').hidden = next !== 'files';
  $('console-tab').classList.toggle('active', next === 'console'); $('files-tab').classList.toggle('active', next === 'files');
  if (next === 'console') refresh();
  else files.open();
}
const files = setupFiles({ request, error, getServer: () => selected, hasSftp: () => !!servers.find(s => s.id === selected)?.sftp });
$('console-tab').addEventListener('click', () => showTab('console'));
$('files-tab').addEventListener('click', () => showTab('files'));
$('refresh-logs').addEventListener('click', refresh);

supabase.auth.onAuthStateChange((event,next)=>{
  // Avoid awaiting Supabase calls inside the auth callback.
  setTimeout(()=>authChanged(event,next),0);
});
