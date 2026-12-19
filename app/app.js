// Duet Comic Reader — 화면
import { openPdf, renderPage, closePdf } from './pdf.js';
import { t, setLang, applyDom, guessLang, LANGS } from './i18n.js';

const N = window.native;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmtSize = b => b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
const baseName = p => p.split(/[\\/]/).filter(Boolean).pop() || p;
const dirName = p => { const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')); return i > 0 ? p.slice(0, i) || '/' : p.slice(0, i + 1); };
const COMIC = /\.(zip|cbz|rar|cbr|7z|cb7|tar|cbt|pdf)$/i;
const IMAGE = /\.(jpe?g|jfif|png|gif|webp|avif|bmp)$/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const errText = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

let store = await N.storeGet();
const landscape = innerWidth > innerHeight * 1.2;
const prefs = Object.assign({ sort: 'name-asc', dir: 'rtl', mode: landscape ? 'double' : 'single', fit: 'fit', view: 'grid', coverAlone: true, clickTurn: true, wheelReverse: false, autoSec: 5, autoNext: false }, store.prefs || {});
const savePrefs = () => N.storeSet('prefs', prefs);

// ---- 언어: 설정에서 고른 것 → (처음 켤 때) 설치할 때 고른 것 → 처음 켤 때 고르는 창 ----
const freshInstall = !store.prefs;               // 이전 버전을 쓰던 사람은 한국어로 그대로
if (!prefs.lang) {
  if (!freshInstall) prefs.lang = 'ko';
  else { const il = await N.installLang?.(); if (il) prefs.lang = il; }
  if (prefs.lang) savePrefs();
}
setLang(prefs.lang || guessLang());
applyDom(document);
N.setUpdateLabels?.({
  foundTitle: t('업데이트가 있습니다'),
  startupBody: t('새 버전 v{v}이(가) 나와서 지금 업데이트합니다. 다 받으면 프로그램이 다시 켜집니다.'),
  startupReady: t('다 받았습니다. {n}초 뒤 다시 시작해서 업데이트합니다.'),
  periodicTitle: t('새 업데이트가 나왔습니다'),
  periodicBody: t('새 버전 v{v}을(를) 받아 두었습니다. 업데이트하세요. 지금 하지 않으면 프로그램을 끌 때 설치됩니다.'),
  portableBody: t('새 버전 v{v}이(가) 나왔습니다. 포터블판은 다운로드 페이지에서 새 파일을 받아 바꿔 주세요.'),
  downloading: t('받는 중… {p}%'),
  updateNow: t('지금 업데이트'), restartNow: t('지금 다시 시작'), later: t('나중에'), openPage: t('다운로드 페이지 열기'),
});
const pg = n => t('{n}쪽', { n });
let recent = Array.isArray(store.recent) ? store.recent : [];
const saveRecent = () => N.storeSet('recent', recent);

let toastTimer;
// action = [버튼 글자, 누르면 할 일] (없으면 글만)
function toast(msg, err = false, ms = 2600, action = null){
  const t = $('toast'), b = $('toastAct');
  $('toastMsg').textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  b.hidden = !action;
  if (action) { b.textContent = action[0]; b.onclick = () => { t.hidden = true; action[1](); }; }
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// =====================================================================
// 썸네일: 디스크 캐시 → 없으면 첫 쪽만 읽어 만든다. 한 번에 둘씩, 고른 것을 먼저.
// =====================================================================
const thumbMem = new Map(); // path → { url, pages }
const thumbJobs = [];
let thumbActive = 0, thumbGen = 0;
const THUMB_W = 480, THUMB_H = 720;

function getThumb(item, pri = 0){
  const hit = thumbMem.get(item.path);
  if (hit) return Promise.resolve(hit);
  const existing = thumbJobs.find(j => j.item.path === item.path);
  if (existing) { existing.pri = Math.max(existing.pri, pri); return existing.p; }
  let resolve, reject;
  const p = new Promise((a, b) => { resolve = a; reject = b; });
  thumbJobs.push({ item, pri, p, resolve, reject, gen: thumbGen, t: performance.now() });
  pumpThumbs();
  return p;
}
function pumpThumbs(){
  while (thumbActive < 2 && thumbJobs.length) {
    thumbJobs.sort((a, b) => b.pri - a.pri || a.t - b.t);
    const job = thumbJobs.shift();
    thumbActive++;
    makeThumb(job.item, job.pri).then(v => { thumbMem.set(job.item.path, v); job.resolve(v); }, job.reject)
      .finally(() => { thumbActive--; pumpThumbs(); });
  }
}
// 폴더를 옮기면 보이지 않게 된 항목의 대기 작업은 버린다
function dropThumbJobs(){
  thumbGen++;
  for (let i = thumbJobs.length - 1; i >= 0; i--) if (thumbJobs[i].pri < 5) { thumbJobs[i].reject(new Error('cancel')); thumbJobs.splice(i, 1); }
}

async function makeThumb(item, pri){
  const { path, size, mtime } = item;
  const cached = await N.thumbGet(path, size, mtime);
  if (cached) return { url: cached, pages: await N.thumbPages(path, size, mtime) };
  const res = await fetch('book://cover/?p=' + encodeURIComponent(path) + '&pri=' + pri);
  if (res.status >= 400) throw new Error(await res.text());
  let bitmapSrc, pages = Number(res.headers.get('X-Pages')) || 0;
  if (res.headers.get('X-Kind') === 'pdf') {
    const doc = await openPdf(path, size, { thumb: true });
    try {
      pages = doc.numPages;
      bitmapSrc = (await renderPage(doc, 0, { w: THUMB_W, h: THUMB_H }, 'image/jpeg', 0.85)).blob;
    } finally { closePdf(doc); }
  } else if (res.status === 204) {
    return { url: null, pages: 0 };
  } else bitmapSrc = await res.blob();
  const bmp = await createImageBitmap(bitmapSrc);
  const s = Math.min(1, THUMB_W / bmp.width, THUMB_H / bmp.height);
  const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const jpg = await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  const url = await N.thumbPut(path, size, mtime, new Uint8Array(await jpg.arrayBuffer()), pages);
  return { url, pages };
}

// =====================================================================
// 서재
// =====================================================================
const lib = { dir: null, items: [], shown: [], sel: -1, sep: N.platform === 'win32' ? '\\' : '/' };
const filesEl = $('files');

const io = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    io.unobserve(e.target);
    const it = lib.shown[Number(e.target.dataset.i)];
    if (it && !it.isDir) loadItemThumb(e.target, it, 1);                    // 폴더는 폴더 그림 그대로
  }
}, { root: filesEl, rootMargin: '400px' });

function loadItemThumb(el, it, pri){
  getThumb(it, pri).then(v => {
    const img = el.querySelector('img');
    if (v.url && img) { img.onload = () => img.classList.add('ok'); img.src = v.url; el.querySelector('.ico')?.remove(); }
    if (v.pages) { const b = el.querySelector('.badge'); if (b) b.textContent = pg(v.pages); }
  }, () => {});
}

function progressOf(path){ return recent.find(r => r.path === path); }

async function navigate(dir, selectPath = null){
  let res;
  try { res = await N.listDir(dir); }
  catch (e) { toast(t('폴더를 열 수 없습니다:') + ' ' + t(errText(e)), true); return; }
  dropThumbJobs();
  lib.dir = res.dir; lib.items = res.items; lib.parent = res.parent;
  if (res.sep) lib.sep = res.sep;
  store.lastDir = res.dir; N.storeSet('lastDir', res.dir);
  $('filter').value = '';
  renderCrumbs();
  renderFiles(selectPath);
}

function renderCrumbs(){
  const el = $('crumbs');
  el.innerHTML = '';
  const add = (label, path) => {
    if (el.childNodes.length) el.appendChild(Object.assign(document.createElement('i'), { textContent: '›' }));
    const s = document.createElement('span'); s.textContent = label; s.title = path || t('내 PC');
    s.onclick = () => navigate(path); el.appendChild(s);
  };
  add(N.platform === 'win32' ? t('내 PC') : '/', N.platform === 'win32' ? '' : '/');
  $('btnUp').disabled = !lib.dir;
  if (!lib.dir || lib.dir === '/') return;
  const parts = lib.dir.split(/[\\/]/).filter(Boolean);
  let acc = N.platform === 'win32' ? '' : '';
  parts.forEach((p, i) => {
    acc = N.platform === 'win32' ? (i === 0 ? p + '\\' : acc.replace(/\\$/, '') + '\\' + p) : acc + '/' + p;
    add(p, acc);
  });
}

// 서재 정렬 (main.js 의 sortItems 와 같은 규칙). 폴더·드라이브는 언제나 위에
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function sortItems(items){
  const [key, dir] = prefs.sort.split('-'), k = dir === 'desc' ? -1 : 1;
  return [...items].sort((a, b) => {
    if (a.isDir !== b.isDir) return b.isDir - a.isDir;
    if (a.drive || b.drive) return 0;
    let c = key === 'date' ? a.mtime - b.mtime : key === 'size' && !a.isDir ? a.size - b.size : collator.compare(a.name, b.name);
    return c * k || collator.compare(a.name, b.name);
  });
}
$('sortSel').value = prefs.sort;
$('sortSel').onchange = e => {
  prefs.sort = e.target.value; savePrefs();
  const keep = lib.shown[lib.sel]?.path; renderFiles(keep);
  filesEl.focus();
};
function renderFiles(selectPath){
  const q = $('filter').value.trim().toLowerCase();
  lib.shown = sortItems(q ? lib.items.filter(it => it.name.toLowerCase().includes(q)) : lib.items);
  filesEl.className = 'files ' + prefs.view;
  filesEl.innerHTML = '';
  io.disconnect();
  if (!lib.shown.length) {
    filesEl.innerHTML = `<div class="empty">${q ? esc(t('찾는 이름이 없습니다.')) : esc(t('이 폴더에는 만화 파일이 없습니다.')) + '<br>' + esc(t('만화 파일이나 폴더를 창에 끌어다 놓아도 됩니다.'))}</div>`;
    lib.sel = -1; showPreview(null);
    return;
  }
  const frag = document.createDocumentFragment();
  lib.shown.forEach((it, i) => {
    const el = document.createElement('div');
    el.className = 'item'; el.dataset.i = i; el.title = it.name;
    const pr = !it.isDir && !it.img && progressOf(it.path);
    const pct = pr && pr.pages ? (pr.end ? 100 : Math.min(100, Math.round((pr.page + 1) / pr.pages * 100))) : 0;
    const icon = it.isDir ? (it.drive ? '🖴' : '📁') : it.img ? '🖼' : (/\.pdf$/i.test(it.name) ? '📄' : '📚');
    el.innerHTML = `<div class="th"><span class="ico">${icon}</span>${it.isDir ? '' : '<img alt="" decoding="async">'}${it.isDir || it.img || prefs.view === 'list' ? '' : '<span class="badge"></span>'}${pct ? `<span class="bar"><b style="width:${pct}%"></b></span>` : ''}</div>`
      + `<div class="nm">${esc(it.name)}</div>` + (prefs.view === 'list' ? `<div class="sz">${it.isDir ? '' : fmtSize(it.size)}</div>` : '');
    frag.appendChild(el);
  });
  filesEl.appendChild(frag);
  [...filesEl.children].forEach(el => { if (!lib.shown[el.dataset.i].isDir) io.observe(el); });
  let si = selectPath ? lib.shown.findIndex(it => it.path === selectPath) : -1;
  select(si >= 0 ? si : -1, si >= 0);
  if (si < 0) showPreview(null);
}

function select(i, scroll = true){
  const prev = filesEl.querySelector('.item.sel');
  if (prev) prev.classList.remove('sel');
  lib.sel = i;
  if (i < 0) return;
  const el = filesEl.children[i];
  if (!el) return;
  el.classList.add('sel');
  if (scroll) el.scrollIntoView({ block: 'nearest' });
  showPreview(lib.shown[i]);
}

let pvToken = 0;
async function showPreview(it){
  const tk = ++pvToken;
  const img = $('pvImg'), ph = $('pvPh');
  img.classList.remove('ok'); img.removeAttribute('src');
  $('pvRestart').hidden = true; $('pvReveal').hidden = !it || !!it.drive;
  $('pvForget').hidden = !it || it.isDir || !progressOf(it.path);
  if (!it) { ph.hidden = false; ph.innerHTML = esc(t('만화를 고르면')) + '<br>' + esc(t('첫 페이지가 여기 보입니다')); $('pvName').textContent = ''; $('pvMeta').textContent = ''; $('pvRead').disabled = true; $('pvRead').textContent = t('읽기'); return; }
  $('pvName').textContent = it.name;
  const meta = [];
  if (it.isDir) {
    $('pvRead').textContent = t('폴더 열기'); $('pvRead').disabled = false;
    ph.hidden = false; ph.textContent = it.drive ? t('드라이브') : t('폴더');
    $('pvMeta').textContent = '';
    if (it.drive) return;
    const n = await N.folderImages(it.path);
    if (tk !== pvToken) return;
    if (n) {
      $('pvMeta').innerHTML = esc(t('그림 {n}장이 든 폴더', { n })) + ` · <a href="#" id="pvAsBook">${esc(t('만화로 보기'))}</a>`;
      $('pvAsBook').onclick = e => { e.preventDefault(); openReader(it.path); };
      ph.textContent = t('불러오는 중…');
      try { const v = await getThumb(it, 10); if (tk === pvToken && v.url) { img.onload = () => { if (tk === pvToken) { img.classList.add('ok'); ph.hidden = true; } }; img.src = v.url; } } catch {}
    }
    return;
  }
  const pr = progressOf(it.path);
  meta.push(fmtSize(it.size));
  if (pr && pr.page > 0 && !pr.end) { $('pvRead').textContent = t('이어 읽기 ({n}쪽부터)', { n: pr.page + 1 }); $('pvRestart').hidden = false; }
  else $('pvRead').textContent = t('읽기');
  $('pvRead').disabled = false;
  $('pvMeta').textContent = meta.join(' · ');
  ph.hidden = false; ph.textContent = t('첫 페이지 불러오는 중…');
  try {
    const v = await getThumb(it, 10);
    if (tk !== pvToken) return;
    if (!v.url) { ph.textContent = t('그림이 없는 파일입니다'); return; }
    img.onload = () => { if (tk === pvToken) { img.classList.add('ok'); ph.hidden = true; } };
    img.src = v.url;
    if (v.pages) meta.push(pg(v.pages));
    if (pr && pr.pages) meta.push(t('{n}쪽까지 읽음', { n: pr.end ? pr.pages : Math.min(pr.page + 1, pr.pages) }));
    $('pvMeta').textContent = meta.join(' · ');
  } catch (e) {
    if (tk === pvToken && !/cancel/.test(e.message)) ph.textContent = t('열 수 없는 파일:') + ' ' + t(errText(e));
  }
}

function activate(i, fromStart = false){
  const it = lib.shown[i];
  if (!it) return;
  if (it.isDir) navigate(it.path);
  else if (it.img) openPath(it.path);
  else openReader(it.path, fromStart ? { page: 0 } : {});
}

filesEl.addEventListener('click', e => {
  const el = e.target.closest('.item'); if (!el) return;
  select(Number(el.dataset.i), false);
});
filesEl.addEventListener('dblclick', e => {
  const el = e.target.closest('.item'); if (el) activate(Number(el.dataset.i));
});

function gridCols(){
  const ch = filesEl.children;
  if (prefs.view !== 'grid' || ch.length < 2) return 1;
  const top = ch[0].offsetTop; let c = 0;
  while (c < ch.length && ch[c].offsetTop === top) c++;
  return c;
}
function libKey(e){
  if (e.target.tagName === 'INPUT' && e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'Escape') return;
  const n = lib.shown.length, cols = gridCols();
  let i = lib.sel;
  switch (e.key) {
    case 'ArrowRight': if (prefs.view === 'grid') i = Math.min(n - 1, i + 1); else return; break;
    case 'ArrowLeft': if (prefs.view === 'grid') i = Math.max(0, i - 1); else return; break;
    case 'ArrowDown': i = i < 0 ? 0 : Math.min(n - 1, i + cols); break;
    case 'ArrowUp': i = Math.max(0, i - cols); break;
    case 'Home': i = 0; break;
    case 'End': i = n - 1; break;
    case 'Enter': if (lib.sel >= 0) activate(lib.sel); e.preventDefault(); return;
    case 'Backspace': if (e.target.tagName !== 'INPUT') { goUp(); e.preventDefault(); } return;
    case 'Escape': if (e.target.tagName === 'INPUT') { e.target.value = ''; renderFiles(); filesEl.focus(); } return;
    default: return;
  }
  e.preventDefault();
  if (e.target.tagName === 'INPUT') filesEl.focus();
  if (n) select(i);
}
function goUp(){ if (lib.dir) navigate(lib.parent || '', lib.dir); }

$('btnUp').onclick = goUp;
$('filter').addEventListener('input', () => renderFiles());
$('viewGrid').onclick = () => setView('grid');
$('viewList').onclick = () => setView('list');
function setView(v){
  prefs.view = v; savePrefs();
  $('viewGrid').classList.toggle('on', v === 'grid'); $('viewList').classList.toggle('on', v === 'list');
  const sel = lib.shown[lib.sel];
  renderFiles(sel && sel.path);
}
$('btnOpenFile').onclick = async () => { const p = await N.chooseFile({ comics: t('만화·그림') + ' (ZIP·CBZ·RAR·CBR·7Z·PDF·JPG·PNG·WEBP…)', all: t('모든 파일') }); if (p) openPath(p); };
$('btnChooseFolder').onclick = async () => { const p = await N.chooseFolder(); if (p) navigate(p); };
$('pvRead').onclick = () => { if (lib.sel >= 0) activate(lib.sel); };
$('pvRestart').onclick = () => { if (lib.sel >= 0) activate(lib.sel, true); };
$('pvReveal').onclick = () => { const it = lib.shown[lib.sel]; if (it) N.showInFolder(it.path); };

async function renderSidebar(){
  const { places, drives } = await N.places();
  const mk = (list, el) => {
    el.innerHTML = '';
    for (const p of list) {
      const d = document.createElement('div'); d.textContent = t(p.name); d.title = p.path;
      d.onclick = () => navigate(p.path); el.appendChild(d);
    }
  };
  mk(places, $('places'));
  mk(drives, $('drives'));
  renderRecent();
}
function renderRecent(){
  const el = $('recent');
  el.innerHTML = '';
  $('recentClear').hidden = !recent.length;
  if (!recent.length) { el.innerHTML = `<div class="empty">${esc(t('아직 없습니다'))}</div>`; return; }
  for (const r of recent.slice(0, 8)) {
    const d = document.createElement('div'); d.className = 'r'; d.title = r.path;
    d.innerHTML = `<img alt=""><div class="t"><div class="n">${esc(r.name)}</div><div class="p">${r.pages ? esc(t('{a} / {n}쪽', { a: Math.min(r.page + 1, r.pages), n: r.pages })) : ''}</div></div><button class="x" title="${esc(t('기록에서 지우기'))}">✕</button>`;
    d.onclick = () => openReader(r.path);
    d.querySelector('.x').onclick = e => { e.stopPropagation(); forgetRecent(r.path); };
    el.appendChild(d);
    // 표지가 아직 없으면 (그림 폴더처럼 서재에서 만든 적이 없는 책) 지금 만든다
    if (r.size != null) getThumb({ path: r.path, size: r.size, mtime: r.mtime }, 0).then(v => { if (v.url) d.querySelector('img').src = v.url; }, () => {});
  }
}

// =====================================================================
// 리더
// =====================================================================
const R = { book: null, n: 0, shown: [], cache: new Map(), token: 0, pdf: null, path: null };
const stage = $('stage'), spread = $('spread');

function applyReaderPrefs(){
  stage.classList.toggle('rtl', prefs.dir === 'rtl');
  $('reader').classList.toggle('rtl', prefs.dir === 'rtl');
  stage.classList.toggle('fit', prefs.fit === 'fit');
  stage.classList.toggle('width', prefs.fit === 'width');
  stage.classList.toggle('height', prefs.fit === 'height');
  $('mSingle').classList.toggle('on', prefs.mode === 'single'); $('mDouble').classList.toggle('on', prefs.mode === 'double');
  $('dRtl').classList.toggle('on', prefs.dir === 'rtl'); $('dLtr').classList.toggle('on', prefs.dir === 'ltr');
  $('fFit').classList.toggle('on', prefs.fit === 'fit'); $('fWidth').classList.toggle('on', prefs.fit === 'width'); $('fHeight').classList.toggle('on', prefs.fit === 'height');
}

async function openPath(p){
  const st = await N.stat(p);
  if (!st) { toast(t('파일을 찾을 수 없습니다:') + ' ' + p, true); return; }
  // 그림 파일 하나 → 그 그림이 든 폴더 전체를 한 권으로, 그 그림 쪽부터 (첫 쪽이면 읽던 곳부터)
  if (!st.isDir && IMAGE.test(p)) return openReader(dirName(p), { atName: baseName(p) });
  if (st.isDir) {
    // 만화 파일은 없고 그림만 든 폴더면 바로 만화로 연다
    const list = await N.listDir(p).catch(() => null);
    if (list && !list.items.some(i => !i.img) && (await N.folderImages(p)) > 0) return openReader(p);
    showView('library'); return navigate(p);
  }
  return openReader(p);
}

let opening = false;
async function openReader(path, { page, atName } = {}){
  if (opening) return;
  opening = true;
  $('spinner').hidden = false;
  try {
    const info = await N.bookOpen(path);
    closeBookState();
    const st = await N.stat(path);
    R.path = path; R.book = info; R.stat = st;
    R.n = info.kind === 'pdf' ? 0 : info.pages.length;
    if (info.kind === 'pdf') {
      R.pdf = await openPdf(path, info.size);
      R.n = R.pdf.numPages;
    }
    const pr = progressOf(path);
    if (pr && pr.dir) prefs.dir = pr.dir;
    if (atName != null && info.pages) { const k = info.pages.indexOf(atName); if (k > 0) page = k; }
    const start = page != null ? page : pr && !pr.end && pr.page < R.n ? pr.page : 0;   // 끝까지 본 파일은 첫 쪽부터
    $('rTitle').textContent = info.name;
    $('rSlider').max = R.n; $('endCard').hidden = true;
    R.siblings = await N.siblings(path, prefs.sort);
    $('rPrevBook').disabled = !R.siblings.prev; $('rNextBook').disabled = !R.siblings.next;
    applyReaderPrefs();
    showView('reader');
    // 돌아왔을 때 서재가 이 파일이 있는 폴더를 보이도록
    const home = st && (st.isDir ? dirName(path) : st.dir);
    if (home && lib.dir !== home) navigate(home, path); else if (st) selectInLibrary(path);
    await goTo(start);
    if (start > 0 && page == null) toast(t('{n}쪽부터 이어 봅니다 (Home: 처음으로)', { n: start + 1 }));
    pokeUI();
  } catch (e) {
    toast(t('열 수 없습니다:') + ' ' + t(errText(e)), true, 4000);
  } finally { opening = false; $('spinner').hidden = true; }
}

function selectInLibrary(path){
  const i = lib.shown.findIndex(it => it.path === path);
  if (i >= 0) select(i);
}

function closeBookState(){
  R.token++;
  for (const v of R.cache.values()) v.then(x => x && x.blobUrl && URL.revokeObjectURL(x.blobUrl), () => {});
  R.cache.clear();
  if (R.pdf) { closePdf(R.pdf); R.pdf = null; }
  spread.innerHTML = '';
  R.shown = [];
}

function backToLibrary(){
  autoStop();
  if (progTimer) saveProgress(true);  // 바로 닫아도 기록은 남긴다
  if (R.book && R.book.id) N.bookClose(R.book.id);
  closeBookState();
  R.book = null;
  showView('library');
  N.fullscreen(false);
  renderRecent();
  if (R.path) { const i = lib.shown.findIndex(it => it.path === R.path); if (i >= 0) { const el = filesEl.children[i]; updateItemBar(el, R.path); select(i); } }
  filesEl.focus();
}
// 최근 본 기록 지우기 (하나 / 전부) — 실수로 지워도 알림의 ‘되돌리기’로 살린다
function forgetRecent(path = null){
  const before = recent.slice();
  recent = path ? recent.filter(r => r.path !== path) : [];
  if (recent.length === before.length) return;
  saveRecent(); refreshProgressUI();
  const what = path ? t('‘{name}’ 기록을 지웠습니다.', { name: baseName(path) }) : t('최근 본 기록 {n}개를 모두 지웠습니다.', { n: before.length });
  toast(what, false, 6000, [t('되돌리기'), () => {
    const now = new Set(recent.map(r => r.path));
    recent = [...recent, ...before.filter(r => !now.has(r.path))].sort((a, b) => (b.time || 0) - (a.time || 0)).slice(0, 200);
    saveRecent(); refreshProgressUI();
  }]);
}
function refreshProgressUI(){
  renderRecent();
  [...filesEl.querySelectorAll('.item')].forEach(el => { const it = lib.shown[el.dataset.i]; if (it && !it.isDir) updateItemBar(el, it.path); });
  if (lib.sel >= 0) showPreview(lib.shown[lib.sel]);
}
$('recentClear').onclick = () => forgetRecent();
$('pvForget').onclick = () => { const it = lib.shown[lib.sel]; if (it) forgetRecent(it.path); };
function updateItemBar(el, path){
  if (!el) return;
  const pr = progressOf(path);
  if (!pr || !pr.pages) { el.querySelector('.th .bar')?.remove(); return; }
  const th = el.querySelector('.th'); let bar = th.querySelector('.bar');
  if (!bar) { bar = document.createElement('span'); bar.className = 'bar'; bar.innerHTML = '<b></b>'; th.appendChild(bar); }
  bar.firstChild.style.width = (pr.end ? 100 : Math.min(100, Math.round((pr.page + 1) / pr.pages * 100))) + '%';
}

// 한 쪽 불러와 해독까지 (화면에 붙이기 전에 끝내 두면 넘길 때 깜빡임이 없다)
function loadImg(i){
  if (R.cache.has(i)) return R.cache.get(i);
  const tk = R.token;
  const p = (async () => {
    let url, blobUrl = null;
    if (R.pdf) {
      const box = prefs.fit === 'width'
        ? { w: screen.width * devicePixelRatio, h: 1e6 }
        : prefs.fit === 'height' ? { w: 1e6, h: screen.height * devicePixelRatio }
        : { w: screen.width * devicePixelRatio, h: screen.height * devicePixelRatio };
      const { blob } = await renderPage(R.pdf, i, box);
      url = blobUrl = URL.createObjectURL(blob);
    } else url = `book://page/${R.book.id}/${i}`;
    const img = new Image();
    img.decoding = 'async'; img.draggable = false; img.alt = '';
    img.src = url;
    try { await img.decode(); }
    catch { if (blobUrl) URL.revokeObjectURL(blobUrl); throw new Error(t('{n}쪽을 읽지 못했습니다', { n: i + 1 })); }
    return { img, w: img.naturalWidth, h: img.naturalHeight, blobUrl, i };
  })();
  R.cache.set(i, p);
  p.then(x => { p.val = x; }, () => { if (R.cache.get(i) === p) R.cache.delete(i); });
  return p;
}
// 이미 다 읽어 둔 쪽이면 바로 (기다리지 않음)
const peek = i => R.cache.get(i)?.val;
// 휠을 촤라락 굴려 넘김이 줄줄이 밀려 있으면, 가운데 쪽들은 기다리지 않고 건너뛴다(마지막 쪽에서만 기다려 그린다)
const hurry = () => navPending > 1;
const isWide = x => x && x.w > x.h * 1.05;
const safe = p => p.catch(() => null);

async function layoutAt(p){
  if (prefs.mode === 'single' || p >= R.n - 1) return [p];
  if (p === 0 && prefs.coverAlone) return [0];
  const [a, b] = hurry() ? [peek(p), peek(p + 1)] : await Promise.all([safe(loadImg(p)), safe(loadImg(p + 1))]);
  if (isWide(a) || isWide(b)) return [p];
  return [p, p + 1];
}
async function layoutEndingAt(q){
  if (prefs.mode === 'single' || q <= 0) return [Math.max(0, q)];
  if (q === 1 && prefs.coverAlone) return [1];
  const [b, a] = hurry() ? [peek(q), peek(q - 1)] : await Promise.all([safe(loadImg(q)), safe(loadImg(q - 1))]);
  if (isWide(a) || isWide(b)) return [q];
  return [q - 1, q];
}

async function show(indices, { scrollTo = 'top' } = {}){
  const tk = ++R.token;
  if (hurry() && !indices.every(peek)) {       // 아직 안 읽은 쪽: 쪽 번호만 넘기고 읽기는 뒤에서 (그림은 멈춰 있지 않고 읽히는 대로)
    R.shown = indices; indices.forEach(i => safe(loadImg(i)));
    updatePageUI(); return;
  }
  const spin = setTimeout(() => { if (tk === R.token) $('spinner').hidden = false; }, 120);
  let res;
  try { res = await Promise.all(indices.map(i => safe(loadImg(i)))); }
  finally { clearTimeout(spin); if (tk === R.token) $('spinner').hidden = true; }
  if (tk !== R.token) return;
  R.shown = indices;
  spread.className = 'spread ' + (indices.length === 2 ? 'two' : 'one');
  spread.replaceChildren(...res.map((x, k) => {
    if (x) return x.img;
    const d = document.createElement('div'); d.style.cssText = 'color:#888;padding:40px'; d.textContent = t('{n}쪽을 읽지 못했습니다', { n: indices[k] + 1 }); return d;
  }));
  stage.scrollTop = scrollTo === 'bottom' ? stage.scrollHeight : 0;
  stage.scrollLeft = prefs.dir === 'rtl' ? stage.scrollWidth : 0;   // 높이 맞춤으로 옆이 넘칠 때: 읽기 시작하는 쪽부터
  $('endCard').hidden = true;
  updatePageUI();
  if (R.book.id) N.bookPos(R.book.id, indices[0]);
  saveProgress();
  prefetch(tk);
}

// 다음 몇 쪽을 미리 해독, 멀어진 쪽은 메모리에서 뺀다
async function prefetch(tk){
  const first = R.shown[0], last = R.shown[R.shown.length - 1];
  const keepLo = first - 6, keepHi = last + 10;
  for (const [i, p] of R.cache) if (i < keepLo || i > keepHi) {
    R.cache.delete(i);
    p.then(x => x && x.blobUrl && URL.revokeObjectURL(x.blobUrl), () => {});
  }
  const ahead = prefs.mode === 'double' ? 6 : 4;
  for (let k = 1; k <= ahead; k++) {
    if (tk !== R.token) return;
    const i = last + k; if (i >= R.n) break;
    await safe(loadImg(i));
  }
  for (let k = 1; k <= 2; k++) { if (tk !== R.token) return; const i = first - k; if (i >= 0) await safe(loadImg(i)); }
}

let progTimer;
function saveProgress(now = false){
  clearTimeout(progTimer);
  const save = () => {
    progTimer = 0;
    if (!R.book) return;
    const st = R.stat || {};
    const end = R.n > 0 && R.shown[R.shown.length - 1] >= R.n - 1;   // 마지막 쪽까지 봤다 → 다음에 열면 첫 쪽부터
    const entry = { path: R.path, name: R.book.name, page: R.shown[0] || 0, pages: R.n, ...(end ? { end: true } : {}), time: Date.now(), dir: prefs.dir, size: st.size, mtime: st.mtime };
    recent = [entry, ...recent.filter(r => r.path !== R.path)].slice(0, 200);
    saveRecent();
  };
  if (now) save(); else progTimer = setTimeout(save, 300);
}

function updatePageUI(){
  const a = R.shown[0] + 1, b = R.shown[R.shown.length - 1] + 1;
  const label = a === b ? `${a}` : `${a}–${b}`;
  $('rPageL').textContent = label + ' / ' + R.n;
  $('rPageR').textContent = Math.round(b / R.n * 100) + '%';
  $('rSlider').value = a;
  document.title = `${R.book.name} — ${label}/${R.n}`;
  autoArm();                                            // 쪽이 바뀌면(손으로 넘겨도) 다음 자동 넘김까지 다시 센다
}

// ---------- 자동 넘김 (슬라이드) ----------
// 정한 초마다 다음 쪽으로. 마지막 쪽이면 멈춘다(‘다음 파일로 이어서’를 켜면 다음 파일을 열어 계속).
// 화면을 누르거나 자동 넘김 단추를 다시 누르면 멈춘다. 서재로 돌아가도 멈춘다.
const AUTO_SECS = [1, 2, 3, 5, 7, 10, 15, 20, 30, 60];
const auto = { on: false, timer: 0 };
function autoArm(){ clearTimeout(auto.timer); if (auto.on) auto.timer = setTimeout(autoStep, (prefs.autoSec || 5) * 1000); }
const lastShown = () => R.shown.length && R.shown[R.shown.length - 1] >= R.n - 1;
async function autoStep(){
  if (!auto.on) return;
  if (!R.book || $('reader').classList.contains('active') === false) return autoStop();
  if (opening || navPending) return autoArm();           // 아직 넘기는 중이면 조금 뒤에
  if (lastShown()) {
    const nx = R.siblings.next;
    if (prefs.autoNext && nx) { toast(t('다음 파일: {name}', { name: baseName(nx) })); await openReader(nx, { page: 0 }); if (auto.on && R.path !== nx) autoStop(); return; }
    return autoStop(t('마지막 쪽이라 자동 넘김을 멈췄습니다'));
  }
  next();
}
function autoStart(){
  if (!R.book) return;
  if (lastShown() && !(prefs.autoNext && R.siblings.next)) { toast(t('마지막 쪽입니다')); return; }
  auto.on = true; $('endCard').hidden = true; autoUI(); autoArm();
  toast(t('자동 넘김: {n}초마다', { n: prefs.autoSec }));
}
function autoStop(msg){
  const was = auto.on; auto.on = false; clearTimeout(auto.timer); autoUI();
  if (was) toast(msg || t('자동 넘김을 멈췄습니다'));
}
const autoToggle = () => auto.on ? autoStop() : autoStart();
function autoUI(){
  const b = $('rAuto'); b.classList.toggle('on', auto.on);
  b.textContent = auto.on ? '⏸ ' + t('멈춤') : '▶ ' + t('자동 넘김');
  b.title = t('자동 넘김 (A) — 정한 초마다 다음 쪽으로 넘깁니다. 화면을 누르거나 이 단추를 다시 누르면 멈춥니다.');
}
(function initAuto(){
  const sel = $('rAutoSec');
  if (!AUTO_SECS.includes(+prefs.autoSec)) prefs.autoSec = 5;
  sel.innerHTML = AUTO_SECS.map(n => `<option value="${n}"${n === +prefs.autoSec ? ' selected' : ''}>${esc(t('{n}초마다', { n }))}</option>`).join('');
  sel.title = t('몇 초마다 넘길지');
  sel.onchange = () => { prefs.autoSec = +sel.value; savePrefs(); autoArm(); };
  $('rAutoNext').checked = !!prefs.autoNext;
  $('rAutoNext').onchange = e => { prefs.autoNext = e.target.checked; savePrefs(); };
  $('rAutoNextL').querySelector('span').textContent = t('다음 파일로 이어서');
  $('rAutoNextL').title = t('마지막 쪽에서 멈추지 않고 다음 파일을 열어 계속 넘깁니다');
  $('rAuto').onclick = autoToggle;
  autoUI();
})();

// 넘김 명령은 줄을 세워 차례로 처리 (키를 빠르게 연타해도 한 번도 빠지지 않게). 너무 밀리면 버린다
let navChain = Promise.resolve(), navPending = 0;
function nav(fn){
  if (navPending > 40) return navChain;
  navPending++;
  navChain = navChain.then(fn).catch(e => console.error(e)).finally(() => { navPending--; });
  return navChain;
}
const goTo = i => nav(() => _goTo(i));
const next = () => nav(_next);
const prev = opt => nav(() => _prev(opt));
async function _goTo(i){
  i = Math.max(0, Math.min(R.n - 1, i));
  await show(await layoutAt(i));
}
async function _next(){
  if (!R.book || !R.shown.length) return;
  if (!$('endCard').hidden && $('endCard').dataset.kind === 'start') { $('endCard').hidden = true; return; }
  const p = R.shown[R.shown.length - 1] + 1;
  if (p >= R.n) return atEnd();
  await show(await layoutAt(p));
}
async function _prev({ toBottom = false } = {}){
  if (!R.book || !R.shown.length) return;
  const card = $('endCard');
  if (!card.hidden && card.dataset.kind !== 'start') { card.hidden = true; return; }
  const q = R.shown[0] - 1;
  if (q < 0) return atStart();
  await show(await layoutEndingAt(q), { scrollTo: toBottom ? 'bottom' : 'top' });
}
// 첫 쪽에서 더 앞으로: 이전 권(서재의 정렬 순서)으로 넘어갈지 묻는다. 이전 권이 없으면 알리기만 한다
function atStart(){
  const card = $('endCard'), pv = R.siblings.prev;
  if (!pv) { card.hidden = true; toast(t('이전 파일이 없습니다')); return; }
  if (!card.hidden && card.dataset.kind === 'start') { openReader(pv); return; }
  card.dataset.kind = 'start';
  card.innerHTML = `<div>${esc(t('첫 쪽입니다.'))}</div><div class="nm">${esc(t('이전 권: {name}', { name: baseName(pv) }))}</div><div class="row"><button class="primary" id="ecPrev">${esc(t('이전 권 열기'))}</button><button id="ecLib">${esc(t('서재로'))}</button></div><div style="font-size:12px;color:#888;margin-top:8px">${esc(t('한 번 더 앞으로 넘기면 이전 권이 열립니다'))}</div>`;
  card.hidden = false;
  $('ecPrev').onclick = () => openReader(pv);
  $('ecLib').onclick = backToLibrary;
}
function atEnd(){
  const card = $('endCard');
  if (!card.hidden && card.dataset.kind === 'end') { if (R.siblings.next) openReader(R.siblings.next, { page: 0 }); return; }
  card.dataset.kind = 'end';
  const nx = R.siblings.next;
  card.innerHTML = `<div>${esc(t('마지막 쪽입니다.'))}</div>` + (nx
    ? `<div class="nm">${esc(t('다음 권: {name}', { name: baseName(nx) }))}</div><div class="row"><button class="primary" id="ecNext">${esc(t('다음 권 열기'))}</button><button id="ecLib">${esc(t('서재로'))}</button></div><div style="font-size:12px;color:#888;margin-top:8px">${esc(t('한 번 더 넘기면 다음 권이 열립니다'))}</div>`
    : `<div class="nm" style="color:#999">${esc(t('이 폴더의 마지막 권입니다.'))}</div><div class="row"><button id="ecLib" class="primary">${esc(t('서재로'))}</button></div>`);
  card.hidden = false;
  if (nx) $('ecNext').onclick = () => openReader(nx, { page: 0 });
  $('ecLib').onclick = backToLibrary;
}
// 화면 왼쪽/오른쪽 = 방향에 따라 이전/다음
const goLeft = () => prefs.dir === 'rtl' ? next() : prev();
const goRight = () => prefs.dir === 'rtl' ? prev() : next();

function setMode(m){ prefs.mode = m; savePrefs(); applyReaderPrefs(); if (R.shown.length) goTo(R.shown[0]); }
function setDir(d){ prefs.dir = d; savePrefs(); applyReaderPrefs(); saveProgress(); }
function setFit(f){
  prefs.fit = f; savePrefs(); applyReaderPrefs();
  if (R.pdf) { const cur = R.shown[0]; closeCacheOnly(); goTo(cur); }
}
function closeCacheOnly(){ for (const v of R.cache.values()) v.then(x => x && x.blobUrl && URL.revokeObjectURL(x.blobUrl), () => {}); R.cache.clear(); }

$('mSingle').onclick = () => setMode('single');
$('mDouble').onclick = () => setMode('double');
$('dRtl').onclick = () => setDir('rtl');
$('dLtr').onclick = () => setDir('ltr');
$('fFit').onclick = () => setFit('fit');
$('fWidth').onclick = () => setFit('width');
$('fHeight').onclick = () => setFit('height');
$('rBack').onclick = backToLibrary;
$('rFull').onclick = () => N.fullscreen();
$('rPrevBook').onclick = () => R.siblings.prev && openReader(R.siblings.prev);
$('rNextBook').onclick = () => R.siblings.next && openReader(R.siblings.next);
$('rSlider').addEventListener('input', e => {
  const v = Number(e.target.value);
  $('rPageL').textContent = v + ' / ' + R.n;
});
$('rSlider').addEventListener('change', e => goTo(Number(e.target.value) - 1));

// 화면 클릭: 왼쪽 30% / 오른쪽 30% = 넘기기, 가운데 = 메뉴 보이기/숨기기
stage.addEventListener('click', e => {
  if (e.button !== 0) return;
  if (auto.on) return autoStop();                         // 자동 넘김 중에 화면을 누르면 멈추기만 한다
  const x = e.clientX / innerWidth;
  if (x < 0.3) { if (prefs.clickTurn) goLeft(); }          // 설정에서 끄면 양옆을 눌러도 아무 일도 없다
  else if (x > 0.7) { if (prefs.clickTurn) goRight(); }
  else $('reader').classList.toggle('ui-hidden');
});
// 더블클릭: 가운데 = 전체 화면. ‘클릭으로 쪽 넘기기’를 껐으면 양옆(빈 칸 포함) 어디서든 전체 화면
stage.addEventListener('dblclick', e => { const x = e.clientX / innerWidth; if (!prefs.clickTurn || (x >= 0.3 && x <= 0.7)) N.fullscreen(); });
stage.addEventListener('contextmenu', e => { e.preventDefault(); if (auto.on) return autoStop(); if (prefs.clickTurn) prev(); });

// 휠: 화면 맞춤이면 쪽 넘김, 너비 맞춤이면 스크롤하다 끝에서 넘김
let wheelAcc = 0, wheelLock = 0;
stage.addEventListener('wheel', e => {
  if (e.ctrlKey) return;
  if (e.shiftKey && prefs.fit === 'height') return;      // 높이 맞춤: Shift+휠로 옆으로 스크롤
  const now = performance.now();
  // 설정 ‘휠 방향 반대로’: 휠을 내리면 앞으로, 올리면 뒤로 (너비 맞춤의 스크롤도 반대로)
  const dy = prefs.wheelReverse ? -e.deltaY : e.deltaY;
  if (prefs.wheelReverse) { const ev = e; e = { deltaY: dy, ctrlKey: false, preventDefault: () => ev.preventDefault() }; }
  if (prefs.fit === 'width') {
    const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2;
    const atTop = stage.scrollTop <= 0;
    if ((e.deltaY > 0 && atBottom) || (e.deltaY < 0 && atTop)) {
      e.preventDefault();
      wheelAcc += e.deltaY;
      if (now > wheelLock && Math.abs(wheelAcc) > 240) { wheelLock = now + 350; const d = wheelAcc; wheelAcc = 0; d > 0 ? next() : prev({ toBottom: true }); }
    } else { wheelAcc = 0; if (prefs.wheelReverse) { e.preventDefault(); stage.scrollTop += e.deltaY; } }
    return;
  }
  e.preventDefault();
  // 마우스 휠 한 칸 = 한 쪽: 빨리 굴리면 굴린 만큼 바로바로 (예전처럼 잠깐 막지 않는다)
  if (Math.abs(e.deltaY) >= 50) {
    wheelAcc = 0;
    if (now - wheelLock < 15) return;          // 한 칸이 이벤트 두 개로 오는 경우
    wheelLock = now; e.deltaY > 0 ? next() : prev(); return;
  }
  // 터치패드처럼 조금씩 오는 것은 모아서
  wheelAcc += e.deltaY;
  if (Math.abs(wheelAcc) >= 60 && now - wheelLock > 120) { const d = wheelAcc; wheelAcc = 0; wheelLock = now; d > 0 ? next() : prev(); }
}, { passive: false });

function readerKey(e){
  const k = e.key;
  const scrollBy = dy => {
    const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2, atTop = stage.scrollTop <= 0;
    if (dy > 0 && atBottom) return next();
    if (dy < 0 && atTop) return prev({ toBottom: true });
    stage.scrollBy({ top: dy, behavior: 'smooth' });
  };
  switch (k) {
    case 'ArrowRight': goRight(); break;
    case 'ArrowLeft': goLeft(); break;
    case 'ArrowDown': prefs.fit === 'width' ? scrollBy(stage.clientHeight * 0.4) : next(); break;
    case 'ArrowUp': prefs.fit === 'width' ? scrollBy(-stage.clientHeight * 0.4) : prev(); break;
    case ' ': if (prefs.fit === 'width') scrollBy((e.shiftKey ? -1 : 1) * stage.clientHeight * 0.85); else e.shiftKey ? prev() : next(); break;
    case 'PageDown': next(); break;
    case 'PageUp': prev(); break;
    case 'Home': goTo(0); break;
    case 'End': goTo(R.n - 1); break;
    case 'Enter': case 'f': case 'F': case 'F11': N.fullscreen(); break;
    case 'Escape': if (isFull) N.fullscreen(false); else backToLibrary(); break;
    case 'Backspace': backToLibrary(); break;
    case '1': setMode('single'); break;
    case '2': setMode('double'); break;
    case 'r': case 'R': setDir(prefs.dir === 'rtl' ? 'ltr' : 'rtl'); toast(prefs.dir === 'rtl' ? t('오른쪽 → 왼쪽 (일본식)') : t('왼쪽 → 오른쪽 (한국식)')); break;
    case 'w': case 'W': setFit(prefs.fit === 'fit' ? 'width' : prefs.fit === 'width' ? 'height' : 'fit'); break;
    case 'm': case 'M': $('reader').classList.toggle('ui-hidden'); break;
    case 'a': case 'A': autoToggle(); break;
    default: return;
  }
  e.preventDefault();
}

// 메뉴 자동 숨김 (마우스를 움직이면 나타남)
let uiTimer, isFull = false;
function pokeUI(){
  const r = $('reader');
  r.classList.remove('ui-hidden'); stage.classList.remove('cursor-hide');
  clearTimeout(uiTimer);
  uiTimer = setTimeout(() => {
    if (document.querySelector('.r-bar:hover')) return pokeUI();
    r.classList.add('ui-hidden'); stage.classList.add('cursor-hide');
  }, 2200);
}
let lastMove = 0;
// 전체 화면: 마우스를 움직여도 막대를 띄우지 않고, 화면 맨 위·맨 아래에 댔을 때만 그쪽 막대를 보인다
const EDGE = 72;
function edgeBars(y){
  const r = $('reader');
  const top = y <= EDGE || (r.classList.contains('show-top') && y <= $('rTop').offsetHeight + 16);
  const bot = y >= innerHeight - EDGE || (r.classList.contains('show-bottom') && y >= innerHeight - $('rBottom').offsetHeight - 16);
  r.classList.toggle('show-top', top); r.classList.toggle('show-bottom', bot);
}
$('reader').addEventListener('mousemove', e => {
  if (isFull) edgeBars(e.clientY);
  if (Math.abs(e.movementX) + Math.abs(e.movementY) < 2) return;
  const now = performance.now(); if (now - lastMove < 100) return; lastMove = now;
  pokeUI();
});
// 창 모드에서는 막대 높이만큼 만화 자리를 비운다
function barSpace(){ const r = $('reader'); if (!$('rTop').offsetHeight) return; r.style.setProperty('--bt', $('rTop').offsetHeight + 'px'); r.style.setProperty('--bb', $('rBottom').offsetHeight + 'px'); }
new ResizeObserver(barSpace).observe($('rTop')); new ResizeObserver(barSpace).observe($('rBottom'));
N.onFullscreen(v => { isFull = v; const r = $('reader'); r.classList.toggle('full', v); r.classList.remove('show-top', 'show-bottom'); barSpace(); });

// 미리 읽은 양 표시
setInterval(async () => {
  if (!R.book || $('reader').classList.contains('ui-hidden')) return;
  if (R.book.id) { const p = await N.bookProgress(R.book.id); if (p) $('rCache').textContent = p.cached >= p.total ? t('전체 읽어 둠') : t('미리 읽음 {a}/{n}', { a: p.cached, n: p.total }); }
  else $('rCache').textContent = '';
}, 700);

// =====================================================================
// 공통: 보기 전환, 키, 끌어다 놓기
// =====================================================================
function showView(v){
  $('library').classList.toggle('active', v === 'library');
  $('reader').classList.toggle('active', v === 'reader');
  if (v === 'library') document.title = t('Duet 만화 리더');
}
document.addEventListener('keydown', e => {
  if (e.key === 'F11' || (e.key === 'Enter' && e.altKey)) { N.fullscreen(); e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { $('btnOpenFile').click(); e.preventDefault(); return; }
  if ($('reader').classList.contains('active')) readerKey(e);
  else {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { $('filter').focus(); e.preventDefault(); return; }
    libKey(e);
  }
});

let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('drop').hidden = false; });
document.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
document.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
document.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; $('drop').hidden = true;
  const paths = [...e.dataTransfer.files].map(f => N.pathForFile(f)).filter(Boolean);
  if (!paths.length) return;
  const comic = paths.find(p => COMIC.test(p)) || paths.find(p => IMAGE.test(p));
  openPath(comic || paths[0]);
});

N.onOpenPath(p => openPath(p));

// =====================================================================
// 자동 업데이트: 알림 창은 메인 프로세스(update.js)가 띄운다.
// 서재 왼쪽 아래: ‘자동 업데이트’ 체크 + 업데이트 확인/업데이트 버튼
// =====================================================================
const UPD = { s: null, check: null };
const VER = N.version ? 'v' + N.version : '';
function renderUpdate(){
  const btn = $('updBtn'), note = $('updNote');
  const c = UPD.check, u = UPD.s;
  const st = c && ['checking', 'latest', 'error', 'dev'].includes(c.state) ? c.state : u?.state;
  btn.disabled = st === 'checking' || st === 'downloading';
  btn.className = st === 'ready' || st === 'available' ? 'primary' : 'ghost';
  let label = '↻ ' + t('업데이트 확인'), sub = VER ? t('지금 버전 {v}', { v: VER }) : '';
  if (st === 'checking') label = t('확인 중…');
  else if (st === 'latest') { label = '✓ ' + t('최신 버전입니다'); }
  else if (st === 'dev') { sub = t('개발 모드에서는 확인하지 않습니다'); }
  else if (st === 'error') { label = '↻ ' + t('다시 확인'); sub = t('확인하지 못했습니다 — 인터넷 연결을 확인하세요'); }
  else if (st === 'downloading') { label = t('새 버전 v{v} 받는 중…', { v: u.version || '' }); sub = `${u.percent || 0}%`; }
  else if (st === 'ready') { label = '⬆ ' + t('업데이트 (v{v})', { v: u.version }); sub = t('누르면 다시 시작해서 바로 설치합니다. 그냥 끄면 끌 때 설치됩니다.'); }
  else if (st === 'available' && u.portable) { label = '⬆ ' + t('새 버전 v{v} 받기', { v: u.version }); sub = t('포터블판은 다운로드 페이지에서 새 파일을 받으세요.'); }
  else if (st === 'available') { label = '⬆ ' + t('업데이트 (v{v})', { v: u.version }); sub = t('누르면 받아서 다시 시작해 설치합니다.'); }
  btn.textContent = label;
  btn.title = st === 'error' && c?.message ? c.message : label;
  note.innerHTML = esc(sub) + (st === 'downloading' ? `<div class="upd-bar"><b style="width:${u.percent || 0}%"></b></div>` : '');
}
async function installUpdate(){
  if (R.book) { saveProgress(true); await N.storeSet('recent', recent); }  // 읽던 위치를 먼저 남긴다
  if (!(await N.installUpdate())) toast(t('업데이트를 설치하지 못했습니다. 프로그램을 껐다 켜 보세요.'), true, 5000);
}
$('updBtn').onclick = async () => {
  const st = UPD.s?.state;
  if (st === 'ready') return installUpdate();
  if (st === 'available') {
    if (UPD.s.portable) return N.openReleases();
    UPD.s = { ...UPD.s, state: 'downloading', percent: 0 }; renderUpdate();
    return N.downloadUpdate();              // 다 받으면 메인이 설치를 요청한다(onUpdateInstallRequest)
  }
  const c = UPD.check = { state: 'checking' }; renderUpdate();
  let r; try { r = await N.checkUpdate(); } catch (e) { r = { state: 'error', message: e.message }; }
  if (UPD.check !== c) return;
  if (['ready', 'available', 'downloading'].includes(r.state)) { UPD.s = { ...UPD.s, ...r }; UPD.check = null; }
  else UPD.check = r;
  renderUpdate();
  if (UPD.check) setTimeout(() => { if (UPD.check === r) { UPD.check = null; renderUpdate(); } }, r.state === 'error' ? 8000 : 4000);
};
N.onUpdateStatus(u => {
  if (u.state === 'error') { if (UPD.s?.state === 'downloading') UPD.s = null; renderUpdate(); return; }  // 자동 확인 실패는 조용히
  UPD.s = u; UPD.check = null;
  renderUpdate();
});
N.onUpdateInstallRequest?.(() => installUpdate());
N.updateState().then(u => { if (u?.state) { UPD.s = u; renderUpdate(); } });
renderUpdate();


// ---- 시작 ----
applyReaderPrefs();
setView(prefs.view);
renderSidebar();
const pending = await N.pendingOpen();
const startDir = (store.lastDir != null && store.lastDir !== '' && (await N.stat(store.lastDir))?.isDir) ? store.lastDir : (await N.places()).home;
await navigate(pending ? (IMAGE.test(pending) ? dirName(dirName(pending)) : dirName(pending)) : startDir, pending && IMAGE.test(pending) ? dirName(pending) : pending);
if (pending) openPath(pending);
else if (sessionStorage.getItem('reopen')) { const p = sessionStorage.getItem('reopen'); sessionStorage.removeItem('reopen'); openReader(p, { page: progressOf(p)?.page || 0 }); }
filesEl.focus();
// =====================================================================
// 설정 창: 클릭으로 쪽 넘기기 · 휠 방향 · 자동 업데이트
// =====================================================================
function openSettings(){
  $('setClick').checked = !!prefs.clickTurn;
  $('setWheel').checked = !!prefs.wheelReverse;
  $('setAuto').checked = N.getAutoUpdate ? N.getAutoUpdate() : true;
  $('settings').hidden = false;
  $('setClose').focus();
}
const closeSettings = () => { $('settings').hidden = true; };
$('btnSettings').onclick = openSettings;
$('rSettings').onclick = openSettings;
$('setClose').onclick = closeSettings;
$('settings').addEventListener('mousedown', e => { if (e.target.id === 'settings') closeSettings(); });
$('settings').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeSettings(); } });
$('setClick').onchange = e => { prefs.clickTurn = e.target.checked; savePrefs(); };
$('setWheel').onchange = e => { prefs.wheelReverse = e.target.checked; savePrefs(); };
// 언어: 바꾸면 화면을 다시 그린다(보던 만화는 그 쪽 그대로 다시 연다)
$('setLangH').textContent = t('언어') === 'Language' ? 'Language' : t('언어') + ' · Language';
for (const [code, name] of LANGS) $('setLang').add(new Option(name, code));
$('setLang').value = prefs.lang || guessLang();
async function chooseLang(code){
  const same = code === (prefs.lang || '') ;
  prefs.lang = code; await savePrefs();
  if (same) return;
  if (R.book) { saveProgress(true); await N.storeSet('recent', recent); sessionStorage.setItem('reopen', R.path); }
  N.reload();
}
$('setLang').onchange = e => chooseLang(e.target.value);
$('setAuto').onchange = async e => {
  const on = await N.setAutoUpdate(e.target.checked);
  toast(on ? t('자동 업데이트를 켰습니다. 켤 때와 켜 둔 동안 새 버전을 확인합니다.') : t('자동 업데이트를 껐습니다. ‘업데이트 확인’을 누를 때만 확인합니다.'));
};

// 처음 켤 때(설치할 때 고르지 않았으면): 언어 고르기
if (!prefs.lang) {
  const cur = guessLang(), list = $('lpList');
  for (const [code, name] of LANGS) {
    const b = document.createElement('button'); b.textContent = name; b.dataset.lang = code;
    if (code === cur) b.className = 'primary';
    b.onclick = () => { $('langPick').hidden = true; if (code === cur) { prefs.lang = code; savePrefs(); } else chooseLang(code); };
    list.appendChild(b);
  }
  $('langPick').hidden = false;
  list.querySelector('.primary')?.focus();
}

window.__reader = { forgetRecent, getRecent: () => recent, UPD, renderUpdate, R, lib, prefs, openReader, openPath, goTo, next, prev, backToLibrary, navigate }; // 시험용
