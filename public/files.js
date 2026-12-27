const MAX = 2 * 1024 * 1024;
const $ = id => document.getElementById(id);
function encode(bytes) {
  let s = '';
  for (let i=0; i<bytes.length; i+=8192) s += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(s);
}
function decode(s) { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
function filename(s) {
  if (!s || s === '.' || s === '..' || /[\/\\\x00-\x1f\x7f]/.test(s) || s.length > 255)
    throw new Error('Nom de fichier invalide.');
  return s;
}
export function setupFiles({ request, error, getServer, hasSftp }) {
  let dir = '', generation = 0, dialogAction;
  const join = name => dir ? dir + '/' + filename(name) : filename(name);
  async function op(action, path, extra = {}) {
    const serverId = getServer();
    if (!serverId || !hasSftp()) throw new Error('SFTP non configuré pour ce serveur.');
    return request('/api/files', { serverId, action, path, ...extra });
  }
  function btn(label, fn, cls = 'secondary small') {
    const b = document.createElement('button'); b.type='button'; b.className=cls; b.textContent=label;
    b.addEventListener('click', async () => {
      error(); b.disabled=true;
      try { await fn(); } catch (e) { error(e.message); } finally { b.disabled=false; }
    }); return b;
  }
  function reset() { dir=''; generation++; $('file-list').replaceChildren(); $('breadcrumbs').replaceChildren(); }
  function crumbs() {
    const nav=$('breadcrumbs'); nav.replaceChildren();
    const parts=dir ? dir.split('/') : [];
    for (let i=0; i<=parts.length; i++) {
      if (i) nav.append(document.createTextNode(' / '));
      const path=parts.slice(0,i).join('/');
      nav.append(btn(i ? parts[i-1] : 'Racine', async () => { dir=path; await list(); }));
    }
  }
  async function list() {
    const ticket=++generation, server=getServer(); crumbs();
    for (const id of ['new-folder','new-file','upload-button']) $(id).disabled=!hasSftp();
    const body=$('file-list'); body.replaceChildren();
    if (!hasSftp()) { const row=body.insertRow(); const cell=row.insertCell(); cell.colSpan=4; cell.textContent='SFTP indisponible ou accès non autorisé.'; return; }
    const result=await op('list',dir);
    if (ticket !== generation || server !== getServer()) return;
    const entries=result.entries.sort((a,b) => Number(b.type==='dir')-Number(a.type==='dir') || a.name.localeCompare(b.name));
    if (!entries.length) { const row=body.insertRow(); const cell=row.insertCell(); cell.colSpan=4; cell.textContent='Dossier vide.'; }
    for (const entry of entries) {
      try { filename(entry.name); } catch { continue; }
      const row=body.insertRow(), name=row.insertCell(), size=row.insertCell(), modified=row.insertCell(), actions=row.insertCell();
      const path=join(entry.name);
      if (entry.type === 'dir') name.append(btn('▸ '+entry.name, async () => { dir=path; await list(); }));
      else name.textContent=(entry.type==='link' ? '↗ ' : '') + entry.name;
      size.textContent=entry.type==='file' ? (entry.size/1024).toFixed(1)+' Ko' : '—';
      modified.textContent=entry.modified ? new Date(entry.modified*1000).toLocaleString('fr-FR') : '—';
      if (entry.type === 'file') {
        actions.append(btn('Modifier', async () => {
          const server=getServer();
          const data=decode((await op('read',path)).base64);
          if (server !== getServer()) return;
          let text;
          try { text=new TextDecoder('utf-8',{fatal:true}).decode(data); if (text.includes('\0')) throw Error(); }
          catch { throw new Error('Fichier binaire. Utilise Télécharger.'); }
          dialog('Modifier '+entry.name, null, text, async value => {
            const bytes=new TextEncoder().encode(value);
            if (bytes.length>MAX) throw new Error('Fichier trop volumineux.');
            await op('write',path,{base64:encode(bytes),overwrite:true}); await list();
          });
        }));
        actions.append(btn('Télécharger', async () => {
          const bytes=decode((await op('read',path)).base64);
          const url=URL.createObjectURL(new Blob([bytes])); const a=document.createElement('a');
          a.href=url; a.download=entry.name; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
        }));
      }
      if (entry.type === 'file' || entry.type === 'dir') {
        actions.append(btn('Renommer', async () => dialog('Renommer',entry.name,null,async value => {
          await op('rename',path,{destination:join(value)}); await list();
        })));
        actions.append(btn('Supprimer', async () => {
          if (!confirm('Supprimer « '+entry.name+' » ? Cette action est définitive.')) return;
          await op('delete',path); await list();
        },'secondary small danger'));
      }
    }
  }
  function dialog(title, name, text, fn) {
    $('dialog-title').textContent=title; $('dialog-error').textContent='';
    $('dialog-name-label').hidden=name===null; $('dialog-name').value=name ?? ''; $('dialog-name').required=name!==null;
    $('dialog-text-label').hidden=text===null; $('dialog-text').value=text ?? '';
    dialogAction=()=>fn(name!==null ? filename($('dialog-name').value.trim()) : $('dialog-text').value);
    $('edit-dialog').showModal();
  }
  $('dialog-cancel').addEventListener('click',()=>$('edit-dialog').close());
  $('dialog-form').addEventListener('submit',async e=>{
    e.preventDefault(); error();
    const submit=e.currentTarget.querySelector('button:not([type="button"])'); submit.disabled=true;
    try { await dialogAction(); $('edit-dialog').close(); } catch(err) { $('dialog-error').textContent=err.message; }
    finally { submit.disabled=false; }
  });
  $('new-folder').addEventListener('click',()=>dialog('Nouveau dossier','',null,async name=>{await op('mkdir',join(name)); await list();}));
  $('new-file').addEventListener('click',()=>dialog('Nouveau fichier','', '',async name=>{
    const bytes=new TextEncoder().encode($('dialog-text').value);
    if (bytes.length>MAX) throw new Error('Fichier trop volumineux.');
    await op('write',join(name),{base64:encode(bytes),overwrite:false}); await list();
  }));
  $('upload-button').addEventListener('click',()=>$('upload-input').click());
  $('upload-input').addEventListener('change',async e=>{
    const file=e.target.files[0]; e.target.value=''; if (!file) return;
    error();
    try {
      if (file.size>MAX) throw new Error('Fichier trop volumineux.');
      const bytes=new Uint8Array(await file.arrayBuffer());
      await op('write',join(file.name),{base64:encode(bytes),overwrite:false}); await list();
    } catch(err) { error(err.message); }
  });
  return { reset, open:async()=>{ try { await list(); } catch(e) { error(e.message); } } };
}
