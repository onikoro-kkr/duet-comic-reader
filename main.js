// Duet Comic Reader — Electron 메인 프로세스
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fss = require('fs');
const crypto = require('crypto');
const books = require('./lib/books');
const { naturalCompare, isImageName } = require('./lib/common');

protocol.registerSchemesAsPrivileged([{ scheme: 'book', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

let win = null;
let pendingOpen = null;
const isComic = n => books.COMIC_EXT.test(n);
// 만화 파일이나 그림 파일(→ 그 그림이 든 폴더를 한 권으로)
const fileArg = argv => argv.slice(1).find(a => !a.startsWith('--') && a !== '.' && (isComic(a) || isImageName(path.basename(a))) && fss.existsSync(a));

if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', (_e, argv) => {
  const f = fileArg(argv);
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  if (f) win.webContents.send('open-path', f);
});

function createWindow(){
  const st = store.data.window || {};
  win = new BrowserWindow({
    width: st.width || 1280, height: st.height || 860, x: st.x, y: st.y, minWidth: 720, minHeight: 480,
    backgroundColor: '#16171b', title: 'Duet 만화 리더', show: false,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: false },
  });
  if (st.maximized) win.maximize();
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // 파일을 창에 끌어다 놓으면 브라우저가 그 파일로 이동하려 한다 → 막고 렌더러가 처리
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.control && input.shift && input.key.toLowerCase() === 'i') win.webContents.toggleDevTools();
  });
  const saveBounds = () => {
    if (win.isFullScreen()) return;
    store.data.window = { ...(win.isMaximized() ? store.data.window : win.getBounds()), maximized: win.isMaximized() };
    store.save();
  };
  win.on('close', saveBounds);
  win.on('enter-full-screen', () => win.webContents.send('fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('fullscreen', false));
}

// ---- 설정·읽던 위치 저장 ----
const store = {
  file: null, data: {}, timer: null,
  load(){
    this.file = path.join(app.getPath('userData'), 'reader.json');
    try { this.data = JSON.parse(fss.readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
  },
  save(){
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  },
  flush(){
    clearTimeout(this.timer);
    try { fss.writeFileSync(this.file + '.tmp', JSON.stringify(this.data)); fss.renameSync(this.file + '.tmp', this.file); } catch {}
  },
};

// ---- 썸네일 디스크 캐시 (한 번 만든 표지는 다음부터 HDD를 건드리지 않고 바로) ----
let thumbDir;
const thumbKey = (p, size, mtime) => crypto.createHash('sha1').update(p + '|' + size + '|' + Math.round(mtime)).digest('hex');

// ---- 표지 읽기 줄 세우기: 한 번에 하나, 사용자가 누른 것(우선)을 먼저 ----
const coverJobs = [];
let coverBusy = false;
function queueCover(file, pri){
  return new Promise((resolve, reject) => {
    coverJobs.push({ file, pri, resolve, reject, t: Date.now() });
    pumpCovers();
  });
}
async function pumpCovers(){
  if (coverBusy || !coverJobs.length) return;
  coverBusy = true;
  coverJobs.sort((a, b) => b.pri - a.pri || a.t - b.t);
  const job = coverJobs.shift();
  try { job.resolve(await books.cover(job.file)); } catch (e) { job.reject(e); }
  coverBusy = false;
  pumpCovers();
}

// ---- 열린 책 ----
const opened = new Map();
let bookSeq = 0;

function setupProtocol(){
  protocol.handle('book', async req => {
    const u = new URL(req.url);
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Pages, X-Kind', 'Cache-Control': 'no-store' };
    try {
      if (u.host === 'page') {
        const [, id, idx] = u.pathname.split('/');
        const b = opened.get(Number(id));
        if (!b) return new Response('closed', { status: 404, headers });
        const i = Number(idx);
        const buf = await b.page(i);
        return new Response(buf, { headers: { ...headers, 'Content-Type': b.mime(i, buf), 'Cache-Control': 'max-age=3600' } });
      }
      if (u.host === 'cover') {
        const file = u.searchParams.get('p');
        const c = await queueCover(file, Number(u.searchParams.get('pri') || 0));
        if (!c) return new Response('none', { status: 404, headers });
        if (c.pdf) return new Response(null, { status: 204, headers: { ...headers, 'X-Kind': 'pdf' } });
        if (!c.data) return new Response(null, { status: 204, headers: { ...headers, 'X-Pages': String(c.pages || 0) } });
        return new Response(c.data, { headers: { ...headers, 'Content-Type': c.mime, 'X-Pages': String(c.pages) } });
      }
      if (u.host === 'thumb') {
        const key = u.pathname.slice(1).replace(/[^0-9a-f]/g, '');
        const buf = await fs.readFile(path.join(thumbDir, key + '.jpg'));
        return new Response(buf, { headers: { ...headers, 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' } });
      }
    } catch (e) {
      return new Response(String(e && e.message || e), { status: 500, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    return new Response('not found', { status: 404, headers });
  });
}

// ---- 폴더 탐색 ----
async function listRoots(){
  if (process.platform !== 'win32') return [{ name: '/', path: '/', isDir: true }];
  const out = [];
  await Promise.all('CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('').map(async (L, i) => {
    const p = L + ':\\';
    try { await fs.access(p); out[i] = { name: L + ':', path: p, isDir: true, drive: true }; } catch {}
  }));
  return out.filter(Boolean);
}

ipcMain.handle('places', async () => {
  const get = n => { try { return app.getPath(n); } catch { return null; } };
  const places = [
    { name: '바탕 화면', path: get('desktop') }, { name: '문서', path: get('documents') },
    { name: '다운로드', path: get('downloads') }, { name: '사진', path: get('pictures') },
  ].filter(p => p.path && fss.existsSync(p.path));
  return { places, drives: await listRoots(), home: get('home') };
});

ipcMain.handle('list-dir', async (_e, dir) => {
  if (!dir) return { dir: '', parent: null, items: await listRoots() };
  const ents = await fs.readdir(dir, { withFileTypes: true });
  const items = [];
  await Promise.all(ents.map(async d => {
    if (d.name.startsWith('.') || d.name.startsWith('$')) return;
    const p = path.join(dir, d.name);
    let isDir = d.isDirectory();
    if (d.isSymbolicLink()) { try { isDir = (await fs.stat(p)).isDirectory(); } catch { return; } }
    if (!isDir && !isComic(d.name)) return;
    try {
      const st = await fs.stat(p);
      items.push({ name: d.name, path: p, isDir, size: st.size, mtime: st.mtimeMs });
    } catch {}
  }));
  items.sort((a, b) => (b.isDir - a.isDir) || naturalCompare(a.name, b.name));
  const parent = path.dirname(dir);
  return { dir, parent: parent === dir ? '' : parent, items, sep: path.sep };
});

// 폴더에 그림이 들어 있는지 (그림 폴더를 만화처럼 열 수 있게)
ipcMain.handle('folder-images', async (_e, dir) => {
  try { return (await fs.readdir(dir)).filter(isImageName).length; } catch { return 0; }
});

ipcMain.handle('stat', async (_e, p) => {
  try { const st = await fs.stat(p); return { path: p, name: path.basename(p), isDir: st.isDirectory(), size: st.size, mtime: st.mtimeMs, dir: path.dirname(p) }; }
  catch { return null; }
});

// 같은 폴더의 앞·뒤 권
ipcMain.handle('siblings', async (_e, p, sort = 'name-asc') => {
  // 서재에서 고른 정렬 순서대로 앞·뒤 권을 정한다. 그림 폴더 책이면 옆 폴더 중 그림이 든 것들 사이에서
  try {
    const dir = path.dirname(p), isDir = (await fs.stat(p)).isDirectory();
    const ents = await fs.readdir(dir, { withFileTypes: true });
    const list = [];
    await Promise.all(ents.map(async d => {
      if (d.name.startsWith('.') || d.name.startsWith('$')) return;
      const q = path.join(dir, d.name);
      try {
        const st = await fs.stat(q);
        if (isDir ? !st.isDirectory() : (st.isDirectory() || !isComic(d.name))) return;
        if (isDir && q !== p && !(await fs.readdir(q)).some(isImageName)) return;
        list.push({ name: d.name, path: q, size: st.size, mtime: st.mtimeMs, isDir });
      } catch {}
    }));
    list.sort(sortItems(sort));
    const i = list.findIndex(x => x.path === p);
    return { prev: i > 0 ? list[i - 1].path : null, next: i >= 0 && i < list.length - 1 ? list[i + 1].path : null };
  } catch { return { prev: null, next: null }; }
});
// 정렬: name-asc/desc · date-asc/desc · size-asc/desc. 폴더는 크기가 없으니 크기순일 때 이름순. 같으면 이름순
function sortItems(sort){
  const [key, dir] = String(sort).split('-'), k = dir === 'desc' ? -1 : 1;
  return (a, b) => {
    let c = 0;
    if (key === 'date') c = a.mtime - b.mtime;
    else if (key === 'size' && !a.isDir && !b.isDir) c = a.size - b.size;
    else c = naturalCompare(a.name, b.name);
    return c * k || naturalCompare(a.name, b.name);
  };
}

// ---- 책 열기/닫기 ----
ipcMain.handle('book-open', async (_e, file) => {
  const b = await books.openBook(file);
  // 새 책이 열리면 이전 책은 닫는다 (한 번에 한 권만 메모리에). 열기에 실패하면 보던 책은 그대로
  for (const [id, old] of opened) { old.close && old.close(); opened.delete(id); }
  if (b.kind === 'pdf') { const st = await fs.stat(file); return { kind: 'pdf', file, name: b.name, size: st.size }; }
  if (!b.pages.length) { b.close(); throw new Error('이 파일에는 그림이 없습니다'); }
  const id = ++bookSeq;
  opened.set(id, b);
  return { id, ...b.info() };
});
ipcMain.handle('book-pos', (_e, id, i) => { const b = opened.get(id); if (b) b.setPosition(i); return b ? b.progress() : null; });
ipcMain.handle('book-progress', (_e, id) => { const b = opened.get(id); return b ? b.progress() : null; });
ipcMain.handle('book-close', (_e, id) => { const b = opened.get(id); if (b) { b.close(); opened.delete(id); } });

// PDF: pdf.js가 필요한 부분만 요청한다 (전체를 읽지 않음)
const pdfHandles = new Map();
ipcMain.handle('pdf-read', async (_e, file, begin, end) => {
  if (!/\.pdf$/i.test(file) && (await books.sniff(file)) !== 'pdf') throw new Error('PDF가 아닙니다');
  let h = pdfHandles.get(file);
  if (!h) {
    h = await fs.open(file, 'r');
    pdfHandles.set(file, h);
    while (pdfHandles.size > 4) { const [k, v] = pdfHandles.entries().next().value; pdfHandles.delete(k); v.close().catch(() => {}); }
  }
  const len = end - begin;
  const buf = Buffer.allocUnsafe(len);
  let got = 0;
  while (got < len) { const { bytesRead } = await h.read(buf, got, len - got, begin + got); if (!bytesRead) break; got += bytesRead; }
  return new Uint8Array(buf.buffer, buf.byteOffset, got);
});

// ---- 썸네일 ----
ipcMain.handle('thumb-get', async (_e, p, size, mtime) => {
  const key = thumbKey(p, size, mtime);
  try { await fs.access(path.join(thumbDir, key + '.jpg')); return 'book://thumb/' + key; } catch { return null; }
});
ipcMain.handle('thumb-put', async (_e, p, size, mtime, bytes, pages) => {
  const key = thumbKey(p, size, mtime);
  await fs.writeFile(path.join(thumbDir, key + '.jpg'), Buffer.from(bytes));
  if (pages) { store.data.pages = store.data.pages || {}; store.data.pages[key] = pages; store.save(); }
  return 'book://thumb/' + key;
});
ipcMain.handle('thumb-pages', (_e, p, size, mtime) => (store.data.pages || {})[thumbKey(p, size, mtime)] || 0);
ipcMain.handle('thumb-clear', async () => {
  await fs.rm(thumbDir, { recursive: true, force: true }); await fs.mkdir(thumbDir, { recursive: true });
  store.data.pages = {}; store.save();
});

// ---- 설정 ----
ipcMain.handle('store-get', () => store.data);
ipcMain.handle('store-set', (_e, key, value) => { store.data[key] = value; store.save(); });

// ---- 창·대화 상자 ----
ipcMain.handle('pending-open', () => { const p = pendingOpen; pendingOpen = null; return p; });
ipcMain.handle('choose-file', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: '만화·그림 (ZIP·CBZ·RAR·CBR·7Z·PDF·JPG·PNG·WEBP…)', extensions: ['zip', 'cbz', 'rar', 'cbr', '7z', 'cb7', 'tar', 'cbt', 'pdf', 'jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'avif', 'bmp'] }, { name: '모든 파일', extensions: ['*'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('choose-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('fullscreen', (_e, on) => { if (on == null) on = !win.isFullScreen(); win.setFullScreen(!!on); return on; });
ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));

// ---- 자동 업데이트 (GitHub Releases) ----
// 설치판: 새 버전을 백그라운드에서 받아 두고, 사용자가 ‘다시 시작해서 업데이트’를 누르거나 앱을 끌 때 설치
// 포터블판: 스스로 바꿀 수 없으므로 새 버전이 있다는 것만 알리고 다운로드 페이지를 연다
const RELEASES_URL = 'https://github.com/onikoro-kkr/duet-comic-reader/releases/latest';
let updater = null, updState = null;
const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
const errMsg = e => String(e?.message || e).split('\n')[0].slice(0, 200);
const sendUpdate = info => { if (info.state !== 'error') updState = info; if (win && !win.isDestroyed()) win.webContents.send('update-status', info); };
ipcMain.on('app-version', e => { e.returnValue = app.getVersion(); });
function setupUpdater(){
  if (!app.isPackaged) return;                       // 개발 모드(npm start)에서는 확인하지 않는다
  try { updater = require('electron-updater').autoUpdater; } catch { return; }
  updater.autoDownload = !portable;
  updater.autoInstallOnAppQuit = !portable;
  updater.on('update-available', i => sendUpdate({ state: portable ? 'available' : 'downloading', version: i.version, percent: 0 }));
  updater.on('download-progress', p => sendUpdate({ state: 'downloading', version: updState?.version, percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', i => sendUpdate({ state: 'ready', version: i.version }));
  updater.on('error', e => sendUpdate({ state: 'error', message: errMsg(e) }));
  const check = () => { if (updState?.state !== 'ready') updater.checkForUpdates().catch(e => sendUpdate({ state: 'error', message: errMsg(e) })); };
  setTimeout(check, 8000);
  setInterval(check, 4 * 3600e3);                    // 켜 둔 채로 오래 써도 하루 몇 번 확인
}
// ‘업데이트 확인’ 버튼: 지금 바로 확인해서 결과를 돌려준다
// latest = 최신 / downloading = 받는 중(설치판) / ready = 설치 준비됨 / available = 새 버전 있음(포터블) / dev = 개발 모드 / error
ipcMain.handle('update-state', () => ({ ...(updState || {}), current: app.getVersion(), portable, dev: !updater }));
ipcMain.handle('update-check', async () => {
  const current = app.getVersion();
  if (!updater) return { state: 'dev', current };
  if (updState?.state === 'ready') return { ...updState, current };
  try {
    const r = await updater.checkForUpdates();
    const v = r?.updateInfo?.version;
    const newer = r && (r.isUpdateAvailable ?? (v && v !== current));
    if (!newer) return { state: 'latest', current };
    if (updState?.state === 'ready' && updState.version === v) return { ...updState, current };
    return portable ? { state: 'available', version: v, current } : { state: 'downloading', version: v, percent: updState?.percent || 0, current };
  } catch (e) { return { state: 'error', message: errMsg(e), current }; }
});
// 렌더러가 읽던 위치를 저장한 뒤 호출: 바로 설치하고 앱을 다시 켠다
ipcMain.handle('update-install', () => {
  if (!updater || updState?.state !== 'ready') return false;
  store.flush();
  setImmediate(() => updater.quitAndInstall(true, true));
  return true;
});
ipcMain.handle('open-releases', () => shell.openExternal(RELEASES_URL));

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  store.load();
  thumbDir = path.join(app.getPath('userData'), 'thumbs');
  await fs.mkdir(thumbDir, { recursive: true });
  setupProtocol();
  pendingOpen = fileArg(process.argv);
  createWindow();
  setupUpdater();
});
app.on('before-quit', () => store.flush());
app.on('window-all-closed', () => app.quit());
