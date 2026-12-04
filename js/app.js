/* The Application ID is public. Never put the application secret in this file: the page is public on GitHub Pages. */
const CFG = { host: 'https://gitlab.com', redirect: 'https://sushmithapopuri.github.io/gallery/index.html', clientId: 'c22f98982f2c75d573033a240335f9b39f37d6aa1418981a48d2de0110adfb73', scope: 'api' };
const $ = s => document.querySelector(s);
const redirect = CFG.redirect; // must match the redirect URI registered in the GitLab application exactly
const ls = { get: k => { try { return localStorage.getItem(k) } catch { return null } }, set: (k, v) => { try { localStorage.setItem(k, v) } catch {} }, del: k => { try { localStorage.removeItem(k) } catch {} } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const slug = s => s.trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]/g, '').replace(/^[._-]+/, '');
let tok = null; try { tok = JSON.parse(ls.get('gl_tok')) } catch {}
let user = '', files = [], busy = false;
let galleryBridge = null;

function modal({ title, message, value, confirmText = 'OK', cancelText = 'Cancel', requiredValue, readonly = false }) {
  const dialog = $('#appDialog'), form = $('#appDialogForm'), input = $('#dialogInput'), cancel = $('#dialogCancel'), confirm = $('#dialogConfirm');
  $('#dialogTitle').textContent = title;
  $('#dialogMessage').textContent = message;
  input.hidden = value === undefined;
  input.readOnly = readonly;
  input.value = value === undefined ? '' : value;
  input.setAttribute('aria-label', title);
  cancel.hidden = cancelText === null;
  cancel.textContent = cancelText || 'Cancel';
  confirm.textContent = confirmText;
  confirm.disabled = requiredValue !== undefined && input.value !== requiredValue;
  input.oninput = () => { confirm.disabled = requiredValue !== undefined && input.value !== requiredValue };

  return new Promise(resolve => {
    let result = null;
    dialog.addEventListener('close', () => resolve(result), { once: true });
    form.onsubmit = e => {
      e.preventDefault();
      if (requiredValue !== undefined && input.value !== requiredValue) return;
      result = value === undefined ? true : input.value;
      dialog.close();
    };
    cancel.onclick = () => dialog.close();
    dialog.showModal();
    if (value !== undefined) {
      input.focus();
      input.select();
    } else confirm.focus();
  });
}

/* ---------- OAuth (authorization code + PKCE, no secret) ---------- */
const rnd = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(b => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 62]).join('') };
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
$('#signin').onclick = async () => {
  const v = rnd(64), s = rnd(24); ls.set('gl_v', v); ls.set('gl_s', s);
  const c = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
  location.href = CFG.host + '/oauth/authorize?' + new URLSearchParams({ client_id: CFG.clientId, redirect_uri: redirect, response_type: 'code', state: s, scope: CFG.scope, code_challenge: c, code_challenge_method: 'S256' });
};
async function tokenReq(params) {
  const r = await fetch(CFG.host + '/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: CFG.clientId, redirect_uri: redirect, ...params }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || 'HTTP ' + r.status);
  tok = { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (j.expires_in || 7200) * 1000 }; ls.set('gl_tok', JSON.stringify(tok));
}
function signOut(msg) {
  if (galleryBridge) { sendGallery({ type: 'gallery-ready', role: 0 }); galleryBridge.connected = false }
  $('#bridgeView').hidden = true;
  ls.del('gl_tok'); tok = null; $('#app').hidden = true; $('#login').hidden = false; $('#loginMsg').textContent = msg || '';
}
$('#signout').onclick = () => signOut('Signed out.');

async function gl(p, o = {}, again = true) {
  const h = { Authorization: 'Bearer ' + (tok && tok.access) }; if (o.body) h['Content-Type'] = 'application/json';
  const r = await fetch(CFG.host + '/api/v4' + p, { ...o, headers: h });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && again) { // access tokens expire: refresh once, otherwise sign in again
    try { await tokenReq({ grant_type: 'refresh_token', refresh_token: tok && tok.refresh }) } catch { signOut('Your session expired. Please sign in again.'); throw new Error('Signed out') }
    return gl(p, o, false);
  }
  if (!r.ok) { const m = j.message || j.error_description || j.error; const e = new Error(m ? (typeof m === 'string' ? m : JSON.stringify(m)) : 'HTTP ' + r.status); e.status = r.status; throw e }
  return j;
}
async function boot() {
  const q = new URLSearchParams(location.search);
  if (q.get('code') || q.get('error')) {
    history.replaceState(null, '', redirect);
    if (q.get('error')) { $('#loginMsg').textContent = q.get('error_description') || q.get('error'); return }
    try {
      if (q.get('state') !== ls.get('gl_s')) throw new Error('Sign-in could not be verified. Please try again.');
      await tokenReq({ grant_type: 'authorization_code', code: q.get('code'), code_verifier: ls.get('gl_v') });
    } catch (e) { $('#loginMsg').textContent = 'Sign-in failed: ' + e.message; return }
    ls.del('gl_v'); ls.del('gl_s');
  }
  if (!tok) return;
  try {
    const u = await gl('/user'); user = u.username;
    $('#who').textContent = 'Signed in to ' + CFG.host.replace(/^https?:\/\//, '') + ' as ' + user;
    $('#login').hidden = true; $('#app').hidden = false;
  } catch (e) { if (e.message !== 'Signed out') signOut('Could not load your account: ' + e.message) }
  if (tok && galleryBridge) await connectGallery();
}

/* The popup performs writes itself; no OAuth tokens cross the message channel. */
function restoreGalleryBridge() {
  const hash = new URLSearchParams(location.hash.slice(1));
  try {
    if (hash.has('gallery')) {
      const site = new URL(hash.get('site'));
      if (!/^\d+$/.test(hash.get('gallery')) || !/^[a-zA-Z0-9_-]{24,128}$/.test(hash.get('channel')) || site.protocol !== 'https:' || site.username || site.password) throw new Error('Invalid gallery connection.');
      galleryBridge = { projectId: +hash.get('gallery'), origin: site.origin, site: site.origin + site.pathname, channel: hash.get('channel') };
      sessionStorage.setItem('gallery_bridge', JSON.stringify(galleryBridge));
      history.replaceState(null, '', location.pathname + location.search);
    } else {
      const saved = sessionStorage.getItem('gallery_bridge');
      if (saved) galleryBridge = JSON.parse(saved);
    }
  } catch (e) { $('#loginMsg').textContent = 'Gallery connection failed: ' + e.message }
}
function sendGallery(message) {
  if (galleryBridge && window.opener) window.opener.postMessage({ ...message, channel: galleryBridge.channel }, galleryBridge.origin);
}
async function connectGallery() {
  $('#app').hidden = true; $('#bridgeView').hidden = false;
  try {
    if (!window.opener) throw new Error('The gallery window is no longer available. Reconnect from the gallery.');
    const r = await gl(`/projects/${galleryBridge.projectId}`);
    if (!await modal({ title: 'Connect gallery', message: `Allow ${galleryBridge.site} to request edits to "${r.name}" as ${user}? Each deletion must be confirmed in this window.`, confirmText: 'Connect' })) {
      $('#bridgeStatus').textContent = 'Connection canceled.';
      sendGallery({ type: 'gallery-error', message: 'Gallery connection canceled.' }); return;
    }
    galleryBridge.connected = true;
    sendGallery({ type: 'gallery-ready', role: accessLevel(r) });
    $('#bridgeStatus').textContent = accessLevel(r) >= 30 ? `Connected to ${r.name}. Select files in the gallery to delete them.` : 'Connected with view-only access. An editor or manager role is required to delete files.';
  } catch (e) {
    $('#bridgeStatus').textContent = 'Connection failed: ' + e.message;
    sendGallery({ type: 'gallery-error', message: 'Connection failed: ' + e.message });
  }
}
window.addEventListener('message', async e => {
  const b = galleryBridge, m = e.data;
  if (!b || !b.connected || b.working || e.source !== window.opener || e.origin !== b.origin || !m || m.channel !== b.channel || m.type !== 'gallery-delete' || !Number.isInteger(m.requestId)) return;
  b.working = true;
  try {
    if (!Array.isArray(m.paths) || !m.paths.length || m.paths.some(p => typeof p !== 'string' || !MEDIA(p))) throw new Error('Select valid photos or videos to delete.');
    const r = await gl(`/projects/${b.projectId}`);
    if (accessLevel(r) < 30) { sendGallery({ type: 'gallery-ready', role: accessLevel(r) }); throw new Error('Only editors, managers, and owners can delete files.') }
    const del = [...new Set(m.paths)];
    if (!await modal({ title: 'Delete gallery files', message: `Delete ${del.length} file(s) from "${r.name}"?\n${del.join('\n')}\nThe gallery will be rebuilt. Files remain in Git history.`, confirmText: 'Delete' })) {
      sendGallery({ type: 'gallery-deleted', requestId: m.requestId, canceled: true }); return;
    }
    $('#bridgeStatus').textContent = 'Deleting files and rebuilding the gallery…';
    await deleteMedia(r, del);
    sendGallery({ type: 'gallery-deleted', requestId: m.requestId, paths: del });
    $('#bridgeStatus').textContent = `Deleted ${del.length} file(s). GitLab Pages is deploying the updated gallery.`;
  } catch (x) {
    $('#bridgeStatus').textContent = 'Delete failed: ' + x.message;
    sendGallery({ type: 'gallery-error', requestId: m.requestId, message: 'Delete failed: ' + x.message });
  } finally { b.working = false }
});
$('#bridgeClose').onclick = () => {
  sendGallery({ type: 'gallery-ready', role: 0 });
  galleryBridge = null; sessionStorage.removeItem('gallery_bridge'); window.close();
  $('#bridgeStatus').textContent = 'Disconnected. You can close this window.';
};
$('#bridgeSignout').onclick = () => signOut('Signed out. Sign in to connect the gallery with another account.');

/* ---------- form ---------- */
$('#name').oninput = () => { $('#slugMsg').textContent = 'Album path: ' + (slug($('#name').value) || '—'); update() };
function update() { $('#go').disabled = busy || !slug($('#name').value) || files.length === 0 }
function log(text, cls, href) {
  const d = document.createElement('div'); if (cls) d.className = cls;
  if (href) { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = text; d.append(a) } else d.textContent = text;
  $('#log').append(d);
}
const setBar = p => { $('#prog i').style.width = Math.round(p * 100) + '%' };

$('#pickFiles').onclick = () => $('#fileIn').click();
$('#pickDir').onclick = () => $('#dirIn').click();
for (const id of ['#fileIn', '#dirIn']) $(id).onchange = e => { setFiles([...e.target.files].map(f => ({ path: f.webkitRelativePath || f.name, file: f }))); e.target.value = '' };
const drop = $('#drop');
drop.ondragover = e => { e.preventDefault(); drop.classList.add('over') };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = async e => {
  e.preventDefault(); drop.classList.remove('over');
  const entries = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  setFiles((await Promise.all(entries.map(en => walk(en)))).flat());
};
async function walk(en, path = '') {
  if (en.isFile) return new Promise(res => en.file(f => res([{ path: path + en.name, file: f }]), () => res([])));
  const rd = en.createReader(), all = []; let b;
  do { b = await new Promise(r => rd.readEntries(r, () => r([]))); all.push(...b) } while (b.length);
  return (await Promise.all(all.map(x => walk(x, path + en.name + '/')))).flat();
}
const ARCHIVE = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz)$/i;
function setFiles(list) {
  const cand = list.filter(f => !/(^|\/)\.git\//.test(f.path) && !/(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(f.path));
  const bad = cand.filter(f => !MEDIA(f.path)), nested = cand.filter(f => f.path.split('/').length > 2), problems = [];
  const names = a => a.slice(0, 5).map(f => f.path).join(', ') + (a.length > 5 ? `, and ${a.length - 5} more` : '');
  if (!cand.length) problems.push('No files found.');
  if (bad.length) problems.push((bad.some(f => ARCHIVE.test(f.path)) ? 'Zip and other archives are not allowed. ' : '') + 'Only images and videos can be uploaded. Remove: ' + names(bad));
  if (nested.length) problems.push('Nested folders are not allowed (one folder level at most): ' + names(nested));
  if (cand.reduce((s, f) => s + f.file.size, 0) > LIMIT) problems.push('The selection is over the 10 GB per-project limit.');
  $('#fileMsg').textContent = problems.length ? 'Nothing was added. ' + problems.join(' ') : '';
  if (problems.length) return;
  files = cand;
  const ul = $('#list'); ul.replaceChildren(...files.slice(0, 200).map(f => { const li = document.createElement('li'); li.textContent = f.path; return li }));
  if (files.length > 200) { const li = document.createElement('li'); li.textContent = `…and ${files.length - 200} more`; ul.append(li) }
  update();
}

/* ---------- template ---------- */
const DEFAULT_TPL = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{{TITLE}}</title><meta name="description" content="{{DESCRIPTION}}"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500&display=swap"><style>
:root{--bg:#f8fafd;--sf:#fff;--sc:#e9eef6;--ink:#1f1f1f;--ink2:#444746;--line:#c4c7c5;--pri:#0b57d0;--onpri:#fff;--pc:#d3e3fd;--onpc:#041e49;--sel:#c2e7ff;--s:100px;--sh:0 1px 2px rgba(0,0,0,.3),0 1px 3px 1px rgba(0,0,0,.15)}
@media(prefers-color-scheme:dark){:root{--bg:#131314;--sf:#1e1f20;--sc:#282a2c;--ink:#e3e3e3;--ink2:#c4c7c5;--line:#444746;--pri:#a8c7fa;--onpri:#062e6f;--pc:#0842a0;--onpc:#d3e3fd;--sel:#004a77}}
@media(min-width:600px){:root{--s:160px}}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font:400 14px/20px Roboto,"Segoe UI",system-ui,sans-serif;-webkit-tap-highlight-color:transparent}
button{font:inherit;color:inherit;border:0;background:none;cursor:pointer;padding:0}
:focus-visible{outline:2px solid var(--pri);outline-offset:2px}
.ic{width:24px;height:24px;fill:currentColor;display:block;flex:none}
.ib{width:48px;height:48px;border-radius:50%;display:grid;place-items:center;color:var(--ink2)}
.ib:hover{background:color-mix(in srgb,var(--ink) 8%,transparent)}
.hdr{position:sticky;top:0;z-index:6;background:var(--bg)}
.bar{display:flex;align-items:center;gap:12px;min-height:64px;padding:0 8px 0 20px}
.ttl{font:400 22px/28px "Google Sans",Roboto,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:240px}
.search{flex:1;max-width:720px;margin:0 auto;display:flex;align-items:center;gap:12px;height:48px;padding:0 16px;border-radius:24px;background:var(--sc);color:var(--ink2)}
.search:focus-within{background:var(--sf);box-shadow:var(--sh)}
.search input{flex:1;min-width:0;border:0;background:none;font:inherit;font-size:16px;color:var(--ink);outline:0}
.cab{position:fixed;top:0;left:0;right:0;z-index:9;height:64px;display:flex;align-items:center;gap:4px;padding:0 8px;background:var(--pc);color:var(--onpc)}
.cab .ib{color:var(--onpc)}.cab b{font:400 18px/24px Roboto,sans-serif;flex:1}
.tb{height:40px;padding:0 16px;border-radius:20px;font-weight:500;color:var(--onpc)}.tb:hover{background:color-mix(in srgb,var(--onpc) 8%,transparent)}
.nav{position:fixed;left:0;right:0;bottom:0;z-index:7;height:72px;display:flex;background:var(--sc)}
.nav button{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;font-size:12px;line-height:16px;font-weight:500;color:var(--ink2)}
.nav i{width:64px;height:32px;border-radius:16px;display:grid;place-items:center}
.nav .on{color:var(--ink)}.nav .on i{background:var(--pc);color:var(--onpc)}
main{padding:0 12px 96px}
.desc{margin:0 0 4px 8px;color:var(--ink2);max-width:720px}.desc:empty{display:none}
.chips{display:flex;gap:8px;align-items:center;padding:8px 0 4px;overflow-x:auto}
.chips button{height:32px;padding:0 16px;border:1px solid var(--line);border-radius:8px;font-weight:500;color:var(--ink2);white-space:nowrap}
.chips button[aria-pressed=true]{background:var(--pc);color:var(--onpc);border-color:transparent}
.chips span{margin-left:auto;color:var(--ink2);white-space:nowrap;padding-right:8px}
h2.day{font:500 14px/20px Roboto,sans-serif;margin:20px 4px 8px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(var(--s),1fr));gap:4px}
.item{position:relative;aspect-ratio:1;background:var(--sc);overflow:hidden;cursor:pointer;margin:0;border-radius:4px}
.item img,.item video{width:100%;height:100%;object-fit:cover;display:block;transition:transform .15s}
.item.sel{background:var(--sel)}.item.sel img,.item.sel video{transform:scale(.84);border-radius:8px}
.chk{position:absolute;left:6px;top:6px;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;color:#fff;background:rgba(0,0,0,.35);border:2px solid #fff;opacity:0}
.chk .ic{width:16px;height:16px}
.item:hover .chk,.item:focus-visible .chk,.selmode .chk{opacity:1}
.item.sel .chk{background:var(--pri);color:var(--onpri);border-color:var(--pri)}
.badge,.heart{position:absolute;color:#fff;filter:drop-shadow(0 0 2px rgba(0,0,0,.6))}
.badge{right:6px;top:6px}.heart{left:6px;bottom:6px}.badge .ic,.heart .ic{width:20px;height:20px}
.albums{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:16px 12px;padding-top:12px}
.album{text-align:left;display:block}
.album .cv{aspect-ratio:1;border-radius:12px;overflow:hidden;background:var(--sc)}
.album img,.album video{width:100%;height:100%;object-fit:cover;display:block}
.album b{display:block;margin-top:8px;font-weight:500}.album span{color:var(--ink2);font-size:12px}
.crumb{display:flex;align-items:center;gap:4px;margin:8px 0 0 -8px;font:400 22px/28px "Google Sans",Roboto,sans-serif}
.empty{text-align:center;color:var(--ink2);padding:72px 16px}
dialog{border:0;padding:0;width:100vw;height:100vh;max-width:none;max-height:none;background:#000;color:#fff}
dialog::backdrop{background:#000}
.lt{position:absolute;top:0;left:0;right:0;z-index:4;height:64px;display:flex;align-items:center;gap:4px;padding:0 8px;background:linear-gradient(#000a,transparent)}
.lt .ib{color:#fff}.lt .g{flex:1}
#stage{position:absolute;inset:0;display:grid;place-items:center;overflow:auto;touch-action:pan-y}
#stage img,#stage video{max-width:100vw;max-height:100vh;object-fit:contain;transition:transform .2s;cursor:zoom-in}
#stage img.z{transform:scale(2);cursor:zoom-out}
.nv{position:absolute;top:50%;margin-top:-24px;z-index:3;color:#fff;background:#0006}#prev{left:8px}#next{right:8px}
@media(hover:none){.nv{display:none}}
#info{position:absolute;z-index:5;background:#1f1f1f;color:#e3e3e3;padding:16px 24px 24px}
#info h3{font:400 20px/28px Roboto,sans-serif;margin:0 0 8px}#info dt{color:#c4c7c5;font-size:12px;margin-top:16px}#info dd{margin:2px 0 0;word-break:break-all}
.sb{position:fixed;left:50%;transform:translateX(-50%);bottom:88px;z-index:30;background:#313033;color:#f4eff4;padding:14px 16px;border-radius:4px;box-shadow:var(--sh);max-width:90vw}
@media(max-width:599px){.bar{flex-wrap:wrap;padding:8px 8px 8px 16px}.search{order:3;flex-basis:100%;margin:0 8px 0 0}.ttl{flex:1;max-width:none}.hdr{position:static}.cab{height:auto;min-height:64px;flex-wrap:wrap;padding:8px}.cab b{flex-basis:calc(100% - 64px)}.cab .tb{padding:0 8px}}
@media(max-width:839px){#info{left:0;right:0;bottom:0;border-radius:28px 28px 0 0;max-height:60vh;overflow:auto}}
@media(min-width:840px){
.nav{top:64px;bottom:0;right:auto;width:256px;height:auto;flex-direction:column;gap:0;padding:8px 12px;background:var(--bg)}
.nav button{flex:none;flex-direction:row;justify-content:flex-start;height:48px;padding:0 16px;gap:12px;border-radius:24px;font-size:14px}
.nav i{width:auto;height:auto;background:none!important}.nav button:hover{background:var(--sc)}.nav .on{background:var(--pc);color:var(--onpc)}
main{margin-left:256px;padding:0 24px 32px}.sb{bottom:24px}
#info{top:0;right:0;bottom:0;width:336px;padding-top:80px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
</style></head><body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<symbol id="i-search" viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></symbol>
<symbol id="i-grid" viewBox="0 0 24 24"><path d="M4 11h5V5H4v6zm0 7h5v-6H4v6zm6 0h5v-6h-5v6zm6 0h5v-6h-5v6zm-6-7h5V5h-5v6zm6-6v6h5V5h-5z"/></symbol>
<symbol id="i-dl" viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></symbol>
<symbol id="i-close" viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></symbol>
<symbol id="i-fav" viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></symbol>
<symbol id="i-favo" viewBox="0 0 24 24"><path d="M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z"/></symbol>
<symbol id="i-photo" viewBox="0 0 24 24"><path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></symbol>
<symbol id="i-album" viewBox="0 0 24 24"><path d="M18 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 4h5v8l-2.5-1.5L6 12V4zm0 15l3-3.86 2.14 2.58 3-3.86L18 19H6z"/></symbol>
<symbol id="i-info" viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></symbol>
<symbol id="i-share" viewBox="0 0 24 24"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/></symbol>
<symbol id="i-play" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></symbol>
<symbol id="i-pause" viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></symbol>
<symbol id="i-back" viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></symbol>
<symbol id="i-chevl" viewBox="0 0 24 24"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></symbol>
<symbol id="i-chevr" viewBox="0 0 24 24"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></symbol>
<symbol id="i-check" viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></symbol>
</defs></svg>
<div class="hdr"><div class="bar"><div class="ttl">{{TITLE}}</div><label class="search"><svg class="ic"><use href="#i-search"/></svg><input id="q" type="search" placeholder="Search your photos" aria-label="Search"></label><button class="ib" id="zoom" aria-label="Change thumbnail size"><svg class="ic"><use href="#i-grid"/></svg></button><button class="ib" id="bSelect" aria-label="Select photos and videos"><svg class="ic"><use href="#i-check"/></svg></button><button class="ib" id="bAll" aria-label="Download everything shown"><svg class="ic"><use href="#i-dl"/></svg></button><button class="tb" id="bEdit">Sign in to edit</button></div></div>
<div class="cab" id="cab" hidden><button class="ib" id="cx" aria-label="Clear selection"><svg class="ic"><use href="#i-close"/></svg></button><b id="csel">0 selected</b><button class="tb" id="cEvery">Select all</button><button class="ib" id="cFav" aria-label="Add to favorites"><svg class="ic"><use href="#i-favo"/></svg></button><button class="ib" id="cDl" aria-label="Download selected"><svg class="ic"><use href="#i-dl"/></svg></button><button class="tb" id="cEdit" aria-label="Sign in to delete selected files">Sign in</button><button class="tb" id="cDelete" hidden>Delete</button></div>
<nav class="nav" id="nav"><button class="on" data-v="photos"><i><svg class="ic"><use href="#i-photo"/></svg></i>Photos</button><button data-v="albums"><i><svg class="ic"><use href="#i-album"/></svg></i>Albums</button><button data-v="fav"><i><svg class="ic"><use href="#i-favo"/></svg></i>Favorites</button></nav>
<main><p class="desc">{{DESCRIPTION}}</p><div class="chips" id="types"><button data-t="all" aria-pressed="true">All</button><button data-t="photo" aria-pressed="false">Photos</button><button data-t="video" aria-pressed="false">Videos</button><span id="count"></span></div><div id="main"></div></main>
<dialog id="lb"><div class="lt"><button class="ib" id="lx" aria-label="Back"><svg class="ic"><use href="#i-back"/></svg></button><span class="g"></span><button class="ib" id="lfav" aria-label="Favorite"></button><button class="ib" id="linfo" aria-label="Info"><svg class="ic"><use href="#i-info"/></svg></button><button class="ib" id="lshare" aria-label="Copy link"><svg class="ic"><use href="#i-share"/></svg></button><button class="ib" id="ldl" aria-label="Download"><svg class="ic"><use href="#i-dl"/></svg></button><button class="ib" id="lplay" aria-label="Slideshow"></button></div><div id="stage"></div><button class="ib nv" id="prev" aria-label="Previous"><svg class="ic"><use href="#i-chevl"/></svg></button><button class="ib nv" id="next" aria-label="Next"><svg class="ic"><use href="#i-chevr"/></svg></button><aside id="info" hidden></aside></dialog>
<script id="data" type="application/json">{{ITEMS}}<\/script>
<script id="galleryConfig" type="application/json">{{GALLERY_CONFIG}}<\/script>
<script>
(function(){
var $=function(i){return document.getElementById(i)},lb=$('lb'),main=$('main'),KEY='fav:'+location.pathname,fav={},view='photos',album=null,type='all',q='',vis=[],sel=[],selecting=false,cur=0,play=false,tm=0,zi=1,x0=0;
var config=JSON.parse($('galleryConfig').textContent),editor=null,channel='',role=0,requestId=0,pending=null,watch=0;
var D=JSON.parse($('data').textContent).map(function(x){var s=x.p.split('/');return{p:x.p,v:x.t==='v',d:x.d,s:x.s,n:s[s.length-1],a:s.length>1?s[0]:''}});
D.sort(function(a,b){return b.d-a.d||a.n.localeCompare(b.n,undefined,{numeric:true})});D.forEach(function(x,i){x.i=i});
try{fav=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}
function save(){try{localStorage.setItem(KEY,JSON.stringify(fav))}catch(e){}}
function ic(n){return '<svg class="ic"><use href="#i-'+n+'"/></svg>'}
function esc(s){return s.replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function url(p){return p.split('/').map(encodeURIComponent).join('/')}
function dstr(d,full){if(!d)return 'Undated';var t=new Date(d),o={weekday:'short',month:'short',day:'numeric'};if(full||t.getFullYear()!==new Date().getFullYear())o.year='numeric';return t.toLocaleDateString(undefined,o)}
function sz(b){return b>=1048576?(b/1048576).toFixed(1)+' MB':Math.max(1,Math.round(b/1024))+' KB'}
function el(t,c,h){var e=document.createElement(t);if(c)e.className=c;if(h!=null)e.innerHTML=h;return e}
function toast(t){var e=el('div','sb',esc(t));(lb.open?lb:document.body).appendChild(e);setTimeout(function(){e.remove()},2400)}
function media(x,alt){return x.v?'<video src="'+url(x.p)+'#t=0.1" preload="metadata" muted playsinline></video>':'<img src="'+url(x.p)+'" alt="'+alt+'" loading="lazy">'}
function match(x){
 if(type==='photo'&&x.v||type==='video'&&!x.v)return false;
 if(album!==null&&x.a!==album)return false;
 if(view==='fav'&&!fav[x.p])return false;
 if(q){var h=(x.n+' '+x.a+' '+dstr(x.d,1)).toLowerCase();return q.toLowerCase().split(' ').filter(Boolean).every(function(t){return h.indexOf(t)>-1})}
 return true}
function thumb(x){var t=el('figure','item'+(sel.indexOf(x)>-1?' sel':''),media(x,esc(x.n))+'<span class="chk">'+ic('check')+'</span>'+(x.v?'<span class="badge">'+ic('play')+'</span>':'')+(fav[x.p]?'<span class="heart">'+ic('fav')+'</span>':''));t.dataset.i=x.i;t.tabIndex=0;t.setAttribute('role','button');t.setAttribute('aria-label',x.n+'. Press Space to select.');t.setAttribute('aria-pressed',sel.indexOf(x)>-1);return t}
function upd(){var n=sel.length;document.body.classList.toggle('selmode',selecting||n>0);$('cab').hidden=!selecting&&!n;$('csel').textContent=n+' selected';$('count').textContent=vis.length+(vis.length===1?' item':' items');$('bAll').hidden=!vis.length;$('cEdit').hidden=!config.projectId||role>=30;$('cDelete').hidden=role<30;$('cDelete').disabled=!n||!!pending;$('cDl').disabled=!n;$('bEdit').textContent=role>=30?'Editing connected':'Sign in to edit'}
function render(){
 main.replaceChildren();vis=D.filter(match);sel=sel.filter(function(x){return vis.indexOf(x)>-1});
 if(view==='albums'&&album===null){var map={},ord=[];D.forEach(function(x){if(!map[x.a]){map[x.a]=[];ord.push(x.a)}map[x.a].push(x)});
  var g=el('div','albums');ord.forEach(function(a){var c=el('button','album','<div class="cv">'+media(map[a][0],'')+'</div><b>'+esc(a||'Unsorted')+'</b><span>'+map[a].length+(map[a].length===1?' item':' items')+'</span>');c.onclick=function(){album=a;render()};g.appendChild(c)});
  main.appendChild(g);if(!ord.length)main.appendChild(el('p','empty','No albums yet.'));upd();return}
 if(album!==null){var cr=el('div','crumb','<button class="ib" aria-label="Back to albums">'+ic('back')+'</button>'+esc(album||'Unsorted'));cr.firstChild.onclick=function(){album=null;render()};main.appendChild(cr)}
 if(!vis.length){main.appendChild(el('p','empty',view==='fav'?'Photos and videos you mark as favorites show up here.':q?'No results for that search.':'No photos or videos yet.'));upd();return}
 var g2=null,k=null;vis.forEach(function(x){var key=x.d?new Date(x.d).toDateString():'u';if(key!==k){k=key;main.appendChild(el('h2','day',esc(dstr(x.d))));g2=el('div','grid');main.appendChild(g2)}g2.appendChild(thumb(x))});upd()}
function setView(v){view=v;album=null;[].forEach.call($('nav').children,function(c){c.classList.toggle('on',c.dataset.v===v)});render()}
function dl(x){var a=document.createElement('a');a.href=url(x.p);a.download=x.n;document.body.appendChild(a);a.click();a.remove()}
function dlMany(l){l.forEach(function(x,i){setTimeout(function(){dl(x)},i*400)});if(l.length>1)toast('Downloading '+l.length+' files')}
function toggle(x,t){var k=sel.indexOf(x);if(k>-1)sel.splice(k,1);else sel.push(x);t.classList.toggle('sel',k<0);t.setAttribute('aria-pressed',k<0);upd()}
main.onclick=function(e){var t=e.target.closest('.item');if(!t)return;var x=D[+t.dataset.i];if(e.target.closest('.chk')||selecting||sel.length)toggle(x,t);else open(vis.indexOf(x))};
main.oncontextmenu=function(e){var t=e.target.closest('.item');if(t){e.preventDefault();toggle(D[+t.dataset.i],t)}};
main.onkeydown=function(e){if(!e.target.classList||!e.target.classList.contains('item'))return;if(e.key==='Enter')e.target.click();if(e.key===' '){e.preventDefault();toggle(D[+e.target.dataset.i],e.target)}};
$('nav').onclick=function(e){var b=e.target.closest('button');if(b)setView(b.dataset.v)};
$('types').onclick=function(e){var b=e.target.closest('button');if(!b)return;type=b.dataset.t;[].forEach.call($('types').querySelectorAll('button'),function(c){c.setAttribute('aria-pressed',c===b)});render()};
$('q').oninput=function(){q=this.value.trim();if(q&&view==='albums'&&album===null)setView('photos');else render()};
$('zoom').onclick=function(){zi=(zi+1)%3;document.documentElement.style.setProperty('--s',Math.round((innerWidth<600?100:160)*[.75,1,1.5][zi])+'px')};
$('bAll').onclick=function(){dlMany(vis)};
$('bSelect').onclick=function(){selecting=true;upd()};
$('cx').onclick=function(){sel=[];selecting=false;render()};$('cEvery').onclick=function(){sel=vis.slice();render()};$('cDl').onclick=function(){dlMany(sel)};
$('bEdit').hidden=!config.projectId;
function disconnected(){role=0;pending=null;clearInterval(watch);upd()}
$('bEdit').onclick=function(){
 if(editor&&!editor.closed){editor.focus();return}
 var bytes=new Uint8Array(24);crypto.getRandomValues(bytes);channel=Array.from(bytes,function(b){return b.toString(16).padStart(2,'0')}).join('');
 var target=new URL(config.uploader);target.hash=new URLSearchParams({gallery:config.projectId,site:location.origin+location.pathname,channel:channel}).toString();
 editor=window.open(target.href,'gallery-editor-'+channel,'popup,width=520,height=720');
 if(!editor){toast('Allow popups to sign in and edit this gallery.');return}
 toast('Sign in and connect in the editing window.');clearInterval(watch);watch=setInterval(function(){if(editor.closed){disconnected();toast('Gallery editing disconnected.')}},1000);
};
$('cEdit').onclick=function(){$('bEdit').click()};
$('cDelete').onclick=function(){
 if(role<30||!sel.length||pending)return;
 if(!editor||editor.closed){disconnected();toast('Reconnect to edit the gallery.');return}
 pending=++requestId;upd();editor.postMessage({type:'gallery-delete',channel:channel,requestId:pending,paths:sel.map(function(x){return x.p})},new URL(config.uploader).origin);editor.focus();
};
window.addEventListener('message',function(e){
 var m=e.data;if(!editor||e.source!==editor||e.origin!==new URL(config.uploader).origin||!m||m.channel!==channel)return;
 if(m.type==='gallery-ready'){role=Number.isInteger(m.role)?m.role:0;upd();toast(role>=30?'Editing enabled.':'View-only access.');return}
 if(m.requestId!==undefined&&m.requestId!==pending)return;
 if(m.type==='gallery-error'){pending=null;upd();toast(m.message);return}
 if(m.type==='gallery-deleted'&&m.requestId===pending){
  pending=null;if(m.canceled){upd();toast('Deletion canceled.');return}
  if(!Array.isArray(m.paths))return;
  D=D.filter(function(x){return m.paths.indexOf(x.p)<0});D.forEach(function(x,i){x.i=i});m.paths.forEach(function(p){delete fav[p]});save();sel=[];render();toast('Files deleted. The updated site is deploying.');
 }
});
window.addEventListener('pagehide',function(){clearInterval(watch)});
$('cFav').onclick=function(){var all=sel.every(function(x){return fav[x.p]});sel.forEach(function(x){if(all)delete fav[x.p];else fav[x.p]=1});save();render();toast(all?'Removed from favorites':'Added to favorites')};
function info(x){$('info').innerHTML='<h3>Details</h3><dl><dt>Name</dt><dd>'+esc(x.n)+'</dd><dt>Date</dt><dd>'+esc(dstr(x.d,1))+'</dd>'+(x.s?'<dt>Size</dt><dd>'+sz(x.s)+'</dd>':'')+(x.a?'<dt>Album</dt><dd>'+esc(x.a)+'</dd>':'')+'</dl>'}
function open(i){if(!vis.length)return;clearTimeout(tm);cur=(i+vis.length)%vis.length;var x=vis[cur],n=document.createElement(x.v?'video':'img');n.src=url(x.p);
 if(x.v){n.controls=true;n.autoplay=true;if(play)n.onended=function(){open(cur+1)}}else{n.alt=x.n;n.onclick=function(){n.classList.toggle('z')};if(play)tm=setTimeout(function(){open(cur+1)},3000)}
 $('stage').replaceChildren(n);$('lfav').innerHTML=ic(fav[x.p]?'fav':'favo');$('lplay').innerHTML=ic(play?'pause':'play');info(x);history.replaceState(null,'','#p='+encodeURIComponent(x.p));if(!lb.open)lb.showModal()}
$('prev').onclick=function(){open(cur-1)};$('next').onclick=function(){open(cur+1)};$('lx').onclick=function(){lb.close()};
$('lfav').onclick=function(){var x=vis[cur];if(fav[x.p])delete fav[x.p];else fav[x.p]=1;save();$('lfav').innerHTML=ic(fav[x.p]?'fav':'favo');toast(fav[x.p]?'Added to favorites':'Removed from favorites')};
$('ldl').onclick=function(){dl(vis[cur])};$('linfo').onclick=function(){$('info').hidden=!$('info').hidden};
$('lshare').onclick=function(){(navigator.clipboard?navigator.clipboard.writeText(location.href):Promise.reject()).then(function(){toast('Link copied')},function(){toast('Could not copy the link')})};
$('lplay').onclick=function(){play=!play;open(cur);toast(play?'Slideshow started':'Slideshow paused')};
lb.onclose=function(){clearTimeout(tm);play=false;$('stage').replaceChildren();history.replaceState(null,'',location.pathname+location.search);render()};
lb.onclick=function(e){if(e.target===lb||e.target===$('stage'))lb.close()};
$('stage').ontouchstart=function(e){x0=e.touches[0].clientX};$('stage').ontouchend=function(e){var dx=e.changedTouches[0].clientX-x0;if(Math.abs(dx)>60)open(cur+(dx<0?1:-1))};
document.onkeydown=function(e){if(!lb.open||e.target.tagName==='INPUT')return;if(e.key==='ArrowLeft')open(cur-1);if(e.key==='ArrowRight')open(cur+1);if(e.key==='i')$('linfo').click();if(e.key==='f')$('lfav').click()};
render();
if(location.hash.indexOf('#p=')===0){var p=decodeURIComponent(location.hash.slice(3)),f=vis.filter(function(x){return x.p===p})[0];if(f)open(vis.indexOf(f))}
})();
<\/script></body></html>`;
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const href = p => p.split('/').map(encodeURIComponent).join('/');
const IMG = /\.(png|jpe?g|gif|webp|svg|avif)$/i, VID = /\.(mp4|webm|mov|m4v|ogv)$/i, MEDIA = p => IMG.test(p) || VID.test(p);
function buildIndex(title, desc, paths, meta = {}, projectId = null) {
  const data = JSON.stringify(paths.map(p => ({ p, t: VID.test(p) ? 'v' : 'i', d: (meta[p] || {}).d || 0, s: (meta[p] || {}).s || 0 }))).replace(/</g, '\\u003c');
  const config = JSON.stringify({ projectId, uploader: CFG.redirect }).replace(/</g, '\\u003c');
  return DEFAULT_TPL.replaceAll('{{TITLE}}', () => esc(title)).replaceAll('{{DESCRIPTION}}', () => esc(desc)).replace('{{ITEMS}}', () => data).replace('{{GALLERY_CONFIG}}', () => config);
}

/* ---------- create album + upload ---------- */
const CI = `pages:
  image: alpine:latest
  stage: deploy
  script:
    - mkdir -p public
    - find . -maxdepth 1 ! -name . ! -name .git ! -name public ! -name .gitlab-ci.yml -exec cp -r {} public/ \\;
  artifacts:
    paths:
      - public
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
`;
const fileB64 = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.onerror = rej; r.readAsDataURL(f) });
const textB64 = s => { let x = ''; new TextEncoder().encode(s).forEach(c => x += String.fromCharCode(c)); return btoa(x) };

$('#go').onclick = async () => {
  busy = true; update(); $('#log').replaceChildren(); $('#prog').hidden = false; setBar(0);
  try { await publish() } catch (e) { if (e.message !== 'Signed out') log('Error: ' + e.message, 'err') }
  busy = false; update();
};
async function publish() {
  const enc = encodeURIComponent, title = $('#name').value.trim(), path = slug(title);
  let proj = await gl(`/projects/${enc(user + '/' + path)}`).catch(e => { if (e.status === 404) return null; throw e });
  if (proj) {
    log(`album ${path} already exists; uploading into it.`, 'ok');
    if (proj.visibility !== 'private' || proj.pages_access_level === 'disabled') {
      proj = await setPagesVisibility(proj, proj.pages_access_level === 'public' ? 'public' : 'private');
      log('Repository is private; existing gallery visibility preserved (disabled sites use members-only access).', 'ok');
    }
  } else {
    if (!$('#title').value.trim()) throw new Error('Enter a gallery title for the new project.');
    log(`Creating private album ${path}…`);
    try {
      proj = await gl('/projects', { method: 'POST', body: JSON.stringify({ name: path, path, visibility: 'private', initialize_with_readme: true, topics: ['album'], description: 'Photo and video album', pages_access_level: $('#pagesVisibility').value }) });
    } catch (e) { if (e.status === 400 || e.status === 409) throw new Error(`Could not create ${path}: ${e.message}`); throw e }
    log('Album created.', 'ok');
    proj = await setPagesVisibility(proj, $('#pagesVisibility').value);
    log(`Repository is private. Gallery: ${pagesLabel(proj)}.`, 'ok');
  }

  let br = proj.default_branch || 'main';
  for (let i = 0; ; i++) {
    try { await gl(`/projects/${proj.id}/repository/branches/${enc(br)}`); break }
    catch (e) { if (i === 8) throw new Error('The new album has no branch yet. Try again in a moment.'); await sleep(1500); br = (await gl(`/projects/${proj.id}`)).default_branch || br }
  }
  if (accessLevel(proj) >= 40) await enableEditorWrites(proj);
  const have = new Set();
  for (let p = 1; ; p++) {
    let b; try { b = await gl(`/projects/${proj.id}/repository/tree?recursive=true&ref=${enc(br)}&per_page=100&page=${p}`) } catch { break }
    b.forEach(x => x.type === 'blob' && have.add(x.path)); if (b.length < 100) break;
  }

  const st = (await gl(`/projects/${proj.id}?statistics=true`)).statistics, add = files.reduce((s, f) => s + f.file.size, 0);
  if ((st ? st.storage_size : 0) + add > LIMIT) throw new Error(`This upload would pass the 10 GB project limit (${fmt(st ? st.storage_size : 0)} used + ${fmt(add)} new). Free space in the Manage tab first.`);
  const entries = new Map();
  files.forEach(f => entries.set(f.path, { file: f.file }));
  const skip = new Set(['index.html', 'README.md', '.gitlab-ci.yml']);
  const paths = [...new Set([...have, ...files.map(f => f.path)])].filter(p => MEDIA(p) && !skip.has(p)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  let meta = {}; if (have.has('gallery.json')) meta = await gl(`/projects/${proj.id}/repository/files/gallery.json/raw?ref=${enc(br)}`).catch(() => ({}));
  const gTitle = $('#title').value.trim() || meta.title || title, gDesc = $('#desc').value.trim() || meta.description || '';
  entries.set('gallery.json', { text: JSON.stringify({ title: gTitle, description: gDesc }, null, 2) });
  let media = {}; if (have.has('media.json')) media = await gl(`/projects/${proj.id}/repository/files/media.json/raw?ref=${enc(br)}`).catch(() => ({}));
  files.forEach(f => { media[f.path] = { d: f.file.lastModified, s: f.file.size } });
  entries.set('media.json', { text: JSON.stringify(media) });
  entries.set('index.html', { text: buildIndex(gTitle, gDesc, paths, media, proj.id) });
  log(`Gallery page will show ${paths.length} image/video file${paths.length === 1 ? '' : 's'}.`);
  if (!entries.has('.gitlab-ci.yml') && !have.has('.gitlab-ci.yml')) entries.set('.gitlab-ci.yml', { text: CI });
  let list = [...entries].map(([p, v]) => ({ path: p, ...v, size: v.file ? v.file.size : v.text.length }));
  list.filter(f => f.size > 100 * 1024 * 1024).forEach(f => log(`Skipped ${f.path}: over the 100 MB file limit.`, 'err'));
  list = list.filter(f => f.size <= 100 * 1024 * 1024);

  const batches = []; let cur = [], sz = 0;
  for (const f of list) { if (cur.length && (sz + f.size > 5e6 || cur.length >= 50)) { batches.push(cur); cur = []; sz = 0 } cur.push(f); sz += f.size }
  batches.push(cur);
  log(`Uploading ${list.length} file${list.length === 1 ? '' : 's'} in ${batches.length} commit${batches.length === 1 ? '' : 's'}…`);
  for (let i = 0; i < batches.length; i++) {
    const actions = await Promise.all(batches[i].map(async f => ({ action: have.has(f.path) ? 'update' : 'create', file_path: f.path, content: f.file ? await fileB64(f.file) : textB64(f.text), encoding: 'base64' })));
    const msg = 'Add album files' + (i < batches.length - 1 ? ' [ci skip]' : '');
    try { await gl(`/projects/${proj.id}/repository/commits`, { method: 'POST', body: JSON.stringify({ branch: br, commit_message: msg, actions }) }) }
    catch (e) { if (!/no changes|not changed|empty/i.test(e.message)) throw e; log(`No changes in part ${i + 1}.`) }
    setBar((i + 1) / batches.length * 0.85);
  }
  const head = (await gl(`/projects/${proj.id}/repository/branches/${enc(br)}`)).commit.id;
  log(`Committed to ${br}.`, 'ok'); setBar(0.9);

  log('Deploying GitLab Pages…');
  let pl = null;
  for (let i = 0; i < 40; i++) {
    await sleep(3000);
    pl = ((await gl(`/projects/${proj.id}/pipelines?sha=${head}&per_page=1`).catch(() => [])) || [])[0] || null;
    if (!pl && i === 3) pl = await gl(`/projects/${proj.id}/pipeline?ref=${enc(br)}`, { method: 'POST' }).catch(() => null);
    if (pl && ['success', 'failed', 'canceled', 'skipped'].includes(pl.status)) break;
  }
  if (pl && pl.status === 'success') log('Pages deployed.', 'ok');
  else if (pl && pl.status === 'failed') log('The Pages pipeline failed. New gitlab.com accounts may need identity verification before jobs can run.', 'err', pl.web_url);
  else log(pl ? 'Pages is still deploying; it will be live shortly.' : 'No pipeline ran. Check that CI/CD is enabled for the project.', pl ? '' : 'err');

  let site = null; try { site = (await gl(`/projects/${proj.id}/pages`)).url } catch {}
  if (!site && CFG.host === 'https://gitlab.com') { const parts = proj.path_with_namespace.toLowerCase().split('/'); site = `https://${parts[0]}.gitlab.io/${parts.slice(1).join('/')}/` }
  if (site) { log(proj.pages_access_level === 'public' ? 'Public gallery (anyone can view and download):' : 'Members-only gallery (sign in to GitLab as a project member):'); log(site, '', site) }
  log('Open Album', '', proj.web_url); setBar(1);
  $('#list').replaceChildren(); files = [];
}

/* ---------- Manage tab ---------- */
const LIMIT = 10 * 1024 ** 3, MB = 1024 ** 2, gb = n => (n / 1024 ** 3).toFixed(2) + ' GB', fmt = n => n >= 1024 ** 3 ? gb(n) : (n / MB).toFixed(1) + ' MB';
const ROLES = { 20: 'Viewer', 30: 'Editor', 40: 'Manager' };
const roleOpts = sel => Object.entries(sel === 10 ? { 10: 'Guest', ...ROLES } : ROLES).map(([k, v]) => `<option value="${k}"${+k === sel ? ' selected' : ''}>${v}</option>`).join('');
const used = r => (r.statistics && r.statistics.storage_size) || 0;
let projects = [];
const accessLevel = r => Math.max(r.permissions?.project_access?.access_level || 0, r.permissions?.group_access?.access_level || 0);
const pagesLabel = r => r.pages_access_level === 'public' ? 'Everyone (public)' : r.pages_access_level === 'disabled' ? 'Disabled' : 'Members only';

async function setPagesVisibility(r, level) {
  if (!['private', 'public'].includes(level)) throw new Error('Choose members-only or public gallery visibility.');
  const updated = await gl(`/projects/${r.id}`, { method: 'PUT', body: JSON.stringify({ visibility: 'private', pages_access_level: level }) });
  if (updated.visibility !== 'private' || updated.pages_access_level !== level) throw new Error('GitLab did not apply the requested private repository and gallery visibility settings.');
  const saved = await gl(`/projects/${r.id}?statistics=true`);
  if (saved.visibility !== 'private' || saved.pages_access_level !== level) throw new Error('The saved repository or gallery visibility does not match the requested settings.');
  return saved;
}
async function enableEditorWrites(r) {
  const path = `/projects/${r.id}/protected_branches/${encodeURIComponent(r.default_branch || 'main')}`;
  const branch = await gl(path).catch(e => { if (e.status === 404) return null; throw e });
  if (branch && !branch.push_access_levels.some(a => a.access_level === 30)) {
    try {
      const updated = await gl(path, { method: 'PATCH', body: JSON.stringify({ allowed_to_push: [{ access_level: 30 }] }) });
      if (!updated.push_access_levels.some(a => a.access_level === 30)) throw new Error('GitLab did not apply editor push permissions.');
    } catch (e) { throw new Error(`Could not enable editor writes: ${e.message}. Set the album branch's "Allowed to push and merge" to "Developers + Maintainers" in GitLab, then retry.`) }
  }
}
async function mediaPaths(r, ref = r.default_branch) {
  const paths = [];
  for (let p = 1; ; p++) {
    const b = await gl(`/projects/${r.id}/repository/tree?recursive=true&ref=${encodeURIComponent(ref)}&per_page=100&page=${p}`);
    b.forEach(x => { if (x.type === 'blob' && MEDIA(x.path)) paths.push(x.path) });
    if (b.length < 100) return paths;
  }
}
async function repositoryFile(r, path, ref, optional = false) {
  try { return await gl(`/projects/${r.id}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(ref)}`) }
  catch (e) { if (optional && e.status === 404) return null; throw e }
}
function fileJson(file) {
  return file ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content), c => c.charCodeAt(0)))) : {};
}
async function rebuildGallery(r, del = []) {
  r = await gl(`/projects/${r.id}`);
  if (accessLevel(r) < 30) throw new Error('Only editors, managers, and owners can update the gallery.');
  if (r.visibility !== 'private') throw new Error('The repository must be made private by an owner or manager before editing.');
  const head = (await gl(`/projects/${r.id}/repository/branches/${encodeURIComponent(r.default_branch)}`)).commit.id;
  const [paths, gallery, media, index] = await Promise.all([
    mediaPaths(r, head), repositoryFile(r, 'gallery.json', head, true),
    repositoryFile(r, 'media.json', head, true), repositoryFile(r, 'index.html', head)
  ]);
  if (del.some(p => !paths.includes(p))) throw new Error('Some selected files no longer exist. Reload the gallery and select them again.');
  const meta = fileJson(gallery), m2 = fileJson(media), left = paths.filter(p => !del.includes(p)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const deletedFiles = await Promise.all(del.map(p => repositoryFile(r, p, head)));
  del.forEach(p => { delete m2[p] });
  const actions = del.map((p, i) => ({ action: 'delete', file_path: p, last_commit_id: deletedFiles[i].last_commit_id }));
  if (del.length) actions.push({ action: media ? 'update' : 'create', file_path: 'media.json', content: textB64(JSON.stringify(m2)), encoding: 'base64', ...(media ? { last_commit_id: media.last_commit_id } : {}) });
  actions.push({ action: 'update', file_path: 'index.html', content: textB64(buildIndex(meta.title || r.name, meta.description || '', left, m2, r.id)), encoding: 'base64', last_commit_id: index.last_commit_id });
  await gl(`/projects/${r.id}/repository/commits`, { method: 'POST', body: JSON.stringify({ branch: r.default_branch, commit_message: del.length ? `Remove ${del.length} file(s)` : 'Enable gallery editing', actions }) });
}
const deleteMedia = (r, del) => rebuildGallery(r, [...new Set(del)]);

function tab(t) {
  $('#upView').hidden = t !== 'up'; $('#mgView').hidden = t !== 'mg';
  $('#tabUp').classList.toggle('on', t === 'up'); $('#tabMg').classList.toggle('on', t === 'mg');
  document.body.classList.remove('nav-open'); $('#newMenu').hidden = true;
  if (t === 'mg') loadProjects();
}
$('#tabUp').onclick = () => tab('up'); $('#tabMg').onclick = () => tab('mg'); $('#mgRefresh').onclick = loadProjects;

async function siteUrl(r) {
  if (r.pages_access_level === 'disabled') return null;
  try { const u = (await gl(`/projects/${r.id}/pages`)).url; if (u) return u } catch {}
  if (CFG.host !== 'https://gitlab.com') return null;
  const p = r.path_with_namespace.toLowerCase().split('/'); return `https://${p[0]}.gitlab.io/${p.slice(1).join('/')}/`;
}
async function loadProjects() {
  $('#mgDetail').hidden = true; $('#mgList').hidden = false; $('#mgList').textContent = 'Loading…';
  try {
    const all = [];
    for (let p = 1; ; p++) { const b = await gl(`/projects?membership=true&topic=album&statistics=true&per_page=100&page=${p}&order_by=last_activity_at`); all.push(...b); if (b.length < 100) break }
    projects = all.filter(r => (r.topics || r.tag_list || []).includes('album'));
  } catch (e) { if (e.message !== 'Signed out') $('#mgList').textContent = 'Could not load projects: ' + e.message; return }
  const total = projects.reduce((s, r) => s + used(r), 0);
  $('#mgSum').textContent = `${projects.length} project${projects.length === 1 ? '' : 's'} · ${fmt(total)} used · limit ${gb(LIMIT)} each`;
  if (!projects.length) { $('#mgList').textContent = 'No album projects yet. Upload something first.'; return }
  $('#mgList').innerHTML = '<div class="cols"><table><thead><tr><th>Name</th><th>Storage</th><th class="m">Last modified</th><th>Open</th></tr></thead><tbody>' + projects.map((r, i) => {
    const u = used(r), pc = Math.min(100, u / LIMIT * 100);
    return `<tr class="row-click" tabindex="0" data-i="${i}"><td><span class="fi"><svg class="ic"><use href="#i-folder"/></svg><span>${esc(r.name)}<span class="pill">${esc(r.visibility)}</span></span></span></td><td>${fmt(u)} of ${gb(LIMIT)}<div class="meter${pc > 90 ? ' hot' : ''}"><i style="width:${pc}%"></i></div></td><td class="m">${new Date(r.last_activity_at).toLocaleDateString()}</td><td data-links="${i}"><a href="${esc(r.web_url)}" target="_blank" rel="noopener">Open</a> · <span class="hint">site…</span></td></tr>`;
  }).join('') + '</tbody></table></div>';
  const q = projects.map((r, i) => i);
  for (let k = 0; k < 4; k++) (async () => { while (q.length) {
    const i = q.shift(), r = projects[i], u = await siteUrl(r), td = document.querySelector(`[data-links="${i}"]`);
    r._site = u;
    if (td) td.innerHTML = `<a href="${esc(r.web_url)}" target="_blank" rel="noopener">Repo</a> · ` + (u ? `<a href="${esc(u)}" target="_blank" rel="noopener">Site</a>` : '<span class="hint">no site</span>');
  } })();
}
$('#mgList').onclick = e => { if (e.target.closest('a')) return; const tr = e.target.closest('tr[data-i]'); if (tr) openProject(+tr.dataset.i) };
$('#mgList').onkeydown = e => { if (e.key === 'Enter' && e.target.matches('tr[data-i]')) openProject(+e.target.dataset.i) };

async function loadMembers(r) {
  try {
    const m = await gl(`/projects/${r.id}/members?per_page=100`);
    const manage = accessLevel(r) >= 40;
    $('#mem').innerHTML = '<div class="cols"><table><tbody>' + m.map(u => `<tr><td><span class="av">${esc((u.name || u.username)[0].toUpperCase())}</span>${esc(u.name)} <span class="hint">@${esc(u.username)}</span></td><td>${u.access_level >= 50 ? 'Owner' : manage ? `<select data-u="${u.id}" aria-label="Role for ${esc(u.username)}">${roleOpts(u.access_level)}</select>` : esc(ROLES[u.access_level] || 'Guest')}</td><td>${u.access_level >= 50 || !manage ? '' : `<button class="ghost sm" data-rm="${u.id}">Remove</button>`}</td></tr>`).join('') + '</tbody></table></div>';
  } catch (e) { $('#mem').textContent = 'Could not load members: ' + e.message }
}
async function openProject(i) {
  const d = $('#mgDetail');
  $('#mgList').hidden = true; d.hidden = false;
  d.textContent = 'Loading album…';
  let r;
  try { r = await gl(`/projects/${projects[i].id}?statistics=true`); projects[i] = r }
  catch (e) { d.textContent = 'Could not load album: ' + e.message; return }
  const level = accessLevel(r);
  d.innerHTML = `<div class="row bar" style="margin-top:12px"><button class="ghost sm" id="dBack" type="button">← All Albums</button><span class="row"><button class="ghost sm" id="dLink" type="button">Open Gallery</button><a href="${esc(r.web_url)}" target="_blank" rel="noopener">Open Folder</a></span></div>
  <h2 style="margin-top:14px">${esc(r.name)}</h2>
  <p class="hint">Storage ${fmt(used(r))} of ${gb(LIMIT)}</p>
  <h2>Gallery visibility</h2>
  <p class="hint">The repository always stays private. Public galleries allow everyone to view and download media. Only editors, managers, and owners can delete files.</p>
  <div class="visibility-field"><label for="dVisibility">Who can view the gallery?</label><select id="dVisibility"${level < 40 ? ' disabled' : ''}><option value="private"${r.pages_access_level !== 'public' ? ' selected' : ''}>Members only</option><option value="public"${r.pages_access_level === 'public' ? ' selected' : ''}>Everyone (public)</option></select><button class="sm" id="dVisibilitySave" type="button"${level < 40 ? ' hidden' : ''}>Save visibility</button></div>
  <p class="hint" id="vMsg" role="status" aria-live="polite">${esc(pagesLabel(r))}. ${r.visibility === 'private' ? 'Repository: private.' : 'Repository is not private; an owner or manager must save gallery visibility to make it private.'}${level < 40 ? ' Only owners and managers can change visibility.' : ''}</p>
  <h2>People with access</h2>
  <p class="hint">Everyone listed can open the album. 
  Viewers can just see the album, editors can change it, 
  and managers can manage access.</p>
  <div id="mem">Loading…</div>
  <div class="row" style="margin-top:10px"${level < 40 ? ' hidden' : ''}><input id="mUser" type="text" placeholder="Add people: GitLab username or email" aria-label="Username or email" style="flex:1;width:auto"><select id="mRole" aria-label="Role">${roleOpts(20)}</select><button class="sm" id="mAdd" type="button">Share</button></div>
  <p class="hint err" id="mMsg"></p>
  <h2 style="margin-top:18px">Album management</h2>
  <div class="row"><button class="ghost sm" id="cFiles" type="button"${level < 30 ? ' hidden' : ''}>Review files…</button><button class="ghost sm" id="dUpgrade" type="button"${level < 40 ? ' hidden' : ''}>Update gallery editing</button><button class="danger sm" id="cDel" type="button"${level < 50 ? ' hidden' : ''}>Delete album</button></div>
  <p class="hint">For existing albums, an owner or manager can update the gallery to enable the sign-in and delete controls and allow editors to write to its branch. Deleted files remain in Git history.</p>
  <div id="cOut" aria-live="polite"></div>`;
  $('#dBack').onclick = loadProjects; loadMembers(r);
  $('#dLink').onclick = async () => {
    const u = r._site || await siteUrl(r); if (!u) return modal({ title: 'Gallery unavailable', message: 'This album has no site yet.', cancelText: null });
    try { await navigator.clipboard.writeText(u); $('#dLink').textContent = 'Link copied' } catch { await modal({ title: 'Copy gallery link', message: 'Copy this link:', value: u, readonly: true, confirmText: 'Done', cancelText: null }) }
  };
  const say = (t, c) => { const p = document.createElement('p'); p.className = 'hint ' + (c || ''); p.textContent = t; $('#cOut').replaceChildren(p) };
  $('#dVisibilitySave').onclick = async () => {
    const control = $('#dVisibility'), previous = r.pages_access_level === 'public' ? 'public' : 'private', next = control.value;
    control.disabled = true; $('#dVisibilitySave').disabled = true; $('#vMsg').textContent = '';
    try {
      if (level < 40) throw new Error('Only owners and managers can change gallery visibility.');
      if (next === 'public' && previous !== 'public' && !await modal({ title: 'Make gallery public', message: 'Anyone will be able to view and download every photo and video in this gallery. The repository will stay private.', confirmText: 'Make public' })) { control.value = previous; $('#vMsg').textContent = 'Visibility unchanged.'; return }
      r = await setPagesVisibility(r, next); projects[i] = r;
      $('#vMsg').textContent = `${pagesLabel(r)}. Repository: private.`;
    } catch (e) { control.value = previous; $('#vMsg').textContent = 'Visibility update failed: ' + e.message }
    finally { control.disabled = level < 40; $('#dVisibilitySave').disabled = false }
  };
  $('#dUpgrade').onclick = async () => {
    if (level < 40) return;
    const button = $('#dUpgrade'); button.disabled = true; say('Updating gallery editing…');
    try {
      r = await setPagesVisibility(r, r.pages_access_level === 'public' ? 'public' : 'private');
      await enableEditorWrites(r); await rebuildGallery(r);
      say('Gallery editing updated. GitLab Pages is deploying the new controls.', 'ok');
    } catch (e) { say('Gallery update failed: ' + e.message, 'err') }
    finally { button.disabled = false }
  };

  $('#mAdd').onclick = async () => {
    const v = $('#mUser').value.trim(), lvl = +$('#mRole').value; $('#mMsg').textContent = ''; if (!v) return;
    try {
      if (v.includes('@')) await gl(`/projects/${r.id}/invitations`, { method: 'POST', body: JSON.stringify({ email: v, access_level: lvl }) });
      else {
        const u = (await gl(`/users?username=${encodeURIComponent(v.replace(/^@/, ''))}`))[0]; if (!u) throw new Error('No GitLab user named ' + v);
        await gl(`/projects/${r.id}/members`, { method: 'POST', body: JSON.stringify({ user_id: u.id, access_level: lvl }) });
      }
      $('#mUser').value = ''; loadMembers(r);
    } catch (e) { $('#mMsg').textContent = e.message }
  };
  $('#mem').onchange = async e => {
    const sl = e.target.closest('select[data-u]'); if (!sl) return;
    try { await gl(`/projects/${r.id}/members/${sl.dataset.u}`, { method: 'PUT', body: JSON.stringify({ access_level: +sl.value }) }); $('#mMsg').textContent = '' }
    catch (x) { $('#mMsg').textContent = x.message; loadMembers(r) }
  };
  $('#mem').onclick = async e => {
    const b = e.target.closest('[data-rm]'); if (!b || !await modal({ title: 'Remove member', message: 'Remove this member from the album?', confirmText: 'Remove' })) return;
    try { await gl(`/projects/${r.id}/members/${b.dataset.rm}`, { method: 'DELETE' }); loadMembers(r) } catch (x) { $('#mMsg').textContent = x.message }
  };

  $('#cFiles').onclick = async () => {
    if (level < 30) return;
    say('Loading files…'); let paths;
    try { paths = await mediaPaths(r) }
    catch (e) { return say('Could not list files: ' + e.message, 'err') }
    if (!paths.length) return say('No images or videos in this project.');
    $('#cOut').innerHTML = `<p class="hint">${paths.length} file${paths.length === 1 ? '' : 's'}. Tick the ones to delete.</p><div style="max-height:220px;overflow:auto;margin:8px 0">` + paths.map((p, k) => `<label style="display:block"><input type="checkbox" data-p="${k}"> ${esc(p)}</label>`).join('') + '</div><button class="danger sm" id="cRun" type="button">Delete selected</button><div id="cMsg"></div>';
    $('#cRun').onclick = async () => {
      const del = [...$('#cOut').querySelectorAll('input:checked')].map(x => paths[+x.dataset.p]);
      if (!del.length || !await modal({ title: 'Delete files', message: `Delete ${del.length} file(s) from ${r.name}?`, confirmText: 'Delete' })) return;
      $('#cRun').disabled = true;
      try {
        await deleteMedia(r, del);
        say(`Deleted ${del.length} file(s) and rebuilt the gallery page.`, 'ok');
      } catch (e) { $('#cMsg').textContent = 'Delete failed: ' + e.message; $('#cRun').disabled = false }
    };
  };
  $('#cDel').onclick = async () => {
    if (level < 50) return;
    const typedPath = await modal({ title: 'Delete album', message: `This permanently deletes the album and its site. Type "${r.path}" to confirm.`, value: '', confirmText: 'Delete album', requiredValue: r.path });
    if (typedPath !== r.path) return;
    try { await gl(`/projects/${r.id}`, { method: 'DELETE' }); loadProjects() } catch (e) { say(e.message, 'err') }
  };
}

$('#menuBtn').onclick = () => document.body.classList.toggle('nav-open');
$('#scrim').onclick = () => document.body.classList.remove('nav-open');
$('#newBtn').onclick = e => { e.stopPropagation(); const m = $('#newMenu'); m.hidden = !m.hidden; $('#newBtn').setAttribute('aria-expanded', String(!m.hidden)) };
document.addEventListener('click', () => { $('#newMenu').hidden = true });
$('#nFiles').onclick = () => { tab('up'); $('#fileIn').click() };
$('#nDir').onclick = () => { tab('up'); $('#dirIn').click() };
$('#nAlbum').onclick = () => { tab('up'); $('#name').focus() };

restoreGalleryBridge();
boot();
