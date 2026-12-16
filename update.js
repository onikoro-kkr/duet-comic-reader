// ---- 자동 업데이트 (GitHub Releases) — Duet 세 프로그램 공통 ----
// 설정의 ‘자동 업데이트’(기본 켬)에 따라 동작한다. 이 설정은 userData/update-prefs.json 에 저장되어
// 껐다 켜도, 업데이트해도 그대로 남는다.
//  켬:  프로그램을 켤 때마다 확인 → 새 버전이 있으면 알림 창을 띄우고 바로 받아서 다시 시작해 설치
//       켜 둔 동안에는 주기적으로 확인 → 새 버전을 받아 두고 알림 창으로 ‘업데이트하세요’ 안내
//  끔:  스스로는 아무것도 확인하지 않고 알리지도 않는다. 사용자가 ‘업데이트 확인’을 누르면 확인만 하고,
//       ‘업데이트’를 눌러야 그때 받아서 설치한다.
// 포터블판은 스스로 바꿀 수 없으므로 새 버전이 있다는 것과 다운로드 페이지만 알려 준다.
const { app, ipcMain, BrowserWindow, Notification, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const PERIOD = 2 * 3600e3;          // 켜 둔 동안 확인 간격
const STARTUP_DELAY = 3000;         // 켠 뒤 첫 확인까지
const COUNTDOWN = 5;                // 켤 때 받은 업데이트: 몇 초 뒤 다시 시작

const DEFAULT_LABELS = {
  foundTitle: '업데이트가 있습니다',
  startupBody: '새 버전 v{v}이(가) 나와서 지금 업데이트합니다. 다 받으면 프로그램이 다시 켜집니다.',
  startupReady: '다 받았습니다. {n}초 뒤 다시 시작해서 업데이트합니다.',
  periodicTitle: '새 업데이트가 나왔습니다',
  periodicBody: '새 버전 v{v}을(를) 받아 두었습니다. 업데이트하세요. 지금 하지 않으면 프로그램을 끌 때 설치됩니다.',
  portableBody: '새 버전 v{v}이(가) 나왔습니다. 포터블판은 다운로드 페이지에서 새 파일을 받아 바꿔 주세요.',
  downloading: '받는 중… {p}%',
  updateNow: '지금 업데이트',
  restartNow: '지금 다시 시작',
  later: '나중에',
  openPage: '다운로드 페이지 열기',
};

module.exports = function setupUpdates({ releasesUrl, getWin, beforeInstall = () => {}, theme = {} }){
  const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
  const prefFile = path.join(app.getPath('userData'), 'update-prefs.json');
  let prefs = { auto: true };
  try { prefs = { ...prefs, ...JSON.parse(fs.readFileSync(prefFile, 'utf8')) }; } catch {}
  const savePrefs = () => { try { fs.writeFileSync(prefFile, JSON.stringify(prefs)); } catch {} };
  const labels = { ...DEFAULT_LABELS };

  let updater = null, state = null, timer = null, startTimer = null;
  let mode = 'manual';              // 지금 진행 중인 확인이 무엇 때문인지: startup | periodic | manual
  let installWhenReady = false;     // 사용자가 ‘업데이트’를 눌러 받는 중이면 다 받는 즉시 설치
  let notified = '';                // 같은 버전으로 알림 창을 두 번 띄우지 않는다
  let notice = null, noticeData = null;

  const errMsg = e => String(e?.message || e).split('\n')[0].slice(0, 200);
  // 릴리스를 찾지 못함(저장소 비공개·아직 릴리스 없음 등)은 오류가 아니라 ‘새 업데이트 없음’으로 본다
  const notFound = e => /ERR_UPDATER_(LATEST_VERSION_NOT_FOUND|CHANNEL_FILE_NOT_FOUND|NO_PUBLISHED_VERSIONS|INVALID_RELEASE_FEED)/.test(e?.code || '')
    || /\b40[134]\b|not found|cannot find|unable to find|no published versions/i.test(String(e?.message || e));
  const win = () => { const w = getWin(); return w && !w.isDestroyed() ? w : null; };
  const send = info => {
    if (info.state !== 'error') state = info;
    win()?.webContents.send('update-status', { ...info, auto: prefs.auto, portable });
  };

  ipcMain.on('app-version', e => { e.returnValue = app.getVersion(); });
  ipcMain.on('update-auto-get', e => { e.returnValue = prefs.auto; });
  ipcMain.handle('update-auto-set', (_e, on) => { prefs.auto = !!on; savePrefs(); apply(); return prefs.auto; });
  ipcMain.on('update-labels', (_e, l) => { for (const k of Object.keys(DEFAULT_LABELS)) if (typeof l?.[k] === 'string') labels[k] = l[k]; });
  ipcMain.handle('update-state', () => ({ ...(state || {}), current: app.getVersion(), portable, dev: !updater, auto: prefs.auto }));
  ipcMain.handle('open-releases', () => shell.openExternal(releasesUrl));

  // ‘업데이트 확인’ 버튼: 지금 바로 확인해서 결과를 돌려준다
  // latest = 최신 / downloading = 받는 중 / ready = 설치 준비됨 / available = 새 버전 있음(아직 안 받음) / dev = 개발 모드 / error
  ipcMain.handle('update-check', async () => {
    const current = app.getVersion();
    if (!updater) return { state: 'dev', current };
    if (state?.state === 'ready' || state?.state === 'downloading') return { ...state, current, portable, auto: prefs.auto };
    mode = 'manual';
    try {
      const r = await updater.checkForUpdates();
      const v = r?.updateInfo?.version;
      const newer = r && (r.isUpdateAvailable ?? (v && v !== current));
      if (!newer) return { state: 'latest', current };
      if (state?.state === 'ready' && state.version === v) return { ...state, current, portable, auto: prefs.auto };
      if (!portable && updater.autoDownload) return { state: 'downloading', version: v, percent: state?.percent || 0, current, portable, auto: prefs.auto };
      return { state: 'available', version: v, url: releasesUrl, current, portable, auto: prefs.auto };
    } catch (e) { return notFound(e) ? { state: 'latest', current } : { state: 'error', message: errMsg(e), current }; }
  });
  // ‘업데이트’ 버튼(아직 안 받은 새 버전): 받기 시작하고, 다 받으면 렌더러에 저장 후 설치를 요청한다
  ipcMain.handle('update-download', async () => {
    if (!updater) return false;
    if (portable) { shell.openExternal(releasesUrl); return true; }
    if (state?.state === 'ready') { requestInstall(); return true; }
    installWhenReady = true;
    if (state?.state === 'downloading') return true;
    send({ state: 'downloading', version: state?.version, percent: 0 });
    updater.downloadUpdate().catch(e => { installWhenReady = false; send({ state: 'error', message: errMsg(e) }); });
    return true;
  });
  // 렌더러가 작업을 저장한 뒤 호출: 바로 설치하고 앱을 다시 켠다
  ipcMain.handle('update-install', () => {
    if (!updater || state?.state !== 'ready') return false;
    try { beforeInstall(); } catch {}
    closeNotice();
    setImmediate(() => updater.quitAndInstall(true, true));
    return true;
  });

  // 설치는 렌더러가 저장을 마친 뒤 update-install 을 불러서 한다. 렌더러가 답하지 않으면 직접 설치
  function requestInstall(){
    const w = win();
    if (!w) { try { beforeInstall(); } catch {} return updater.quitAndInstall(true, true); }
    w.webContents.send('update-install-request');
  }

  function apply(){
    if (!updater) return;
    updater.autoDownload = prefs.auto && !portable;
    updater.autoInstallOnAppQuit = !portable;      // 이미 받아 둔 것은 끌 때 설치(자동 끔이면 받아 둘 일이 없다)
    clearInterval(timer); timer = null;
    if (prefs.auto) timer = setInterval(() => check('periodic'), PERIOD);
    else { clearTimeout(startTimer); closeNotice(); }
  }
  function check(why){
    if (!updater || !prefs.auto) return;
    if (state?.state === 'ready') { if (why === 'periodic') announce(state.version); return; }
    if (state?.state === 'downloading') return;
    mode = why;
    updater.checkForUpdates().catch(e => { if (!notFound(e)) send({ state: 'error', message: errMsg(e) }); });
  }

  // ---- 알림 창 ----
  function announce(version, kind){
    kind ||= portable ? 'portable' : mode === 'startup' ? 'startup' : 'periodic';
    if (notified === kind + version && kind !== 'startup') return;
    notified = kind + version;
    showNotice({ kind, version, percent: state?.percent || 0, ready: state?.state === 'ready' });
    const w = win();
    if (w && !w.isFocused()) {
      w.flashFrame(true);
      if (Notification.isSupported()) {
        const n = new Notification({ title: kind === 'startup' ? labels.foundTitle : labels.periodicTitle, body: fill(kind === 'portable' ? labels.portableBody : kind === 'startup' ? labels.startupBody : labels.periodicBody, version) });
        n.on('click', () => { w.show(); w.focus(); });
        n.show();
      }
    }
  }
  const fill = (s, v, p, n) => s.replace('{v}', v ?? '').replace('{p}', p ?? 0).replace('{n}', n ?? '');
  function noticeText(d){
    const t = d.kind === 'startup' ? labels.foundTitle : labels.periodicTitle;
    const body = d.kind === 'portable' ? labels.portableBody : d.kind === 'startup' ? (d.ready ? labels.startupReady : labels.startupBody) : labels.periodicBody;
    return {
      ...d, title: t, body: fill(body, d.version, d.percent, d.count),
      progress: d.kind === 'startup' && !d.ready ? fill(labels.downloading, d.version, d.percent) : '',
      primary: d.kind === 'portable' ? labels.openPage : d.kind === 'startup' ? labels.restartNow : labels.updateNow,
      showPrimary: d.kind !== 'startup' || d.ready,
      later: labels.later, accent: theme.accent || '#b5502b', dark: !!theme.dark,
    };
  }
  function showNotice(d){
    noticeData = d;
    const w = win();
    if (notice && !notice.isDestroyed()) { renderNotice(); notice.show(); return; }
    notice = new BrowserWindow({
      width: 440, height: 214, parent: w || undefined, frame: false, resizable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, show: false, backgroundColor: theme.dark ? '#22242b' : '#ffffff',
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    if (w) { const b = w.getBounds(); notice.setPosition(Math.round(b.x + (b.width - 440) / 2), Math.round(b.y + Math.min(140, (b.height - 214) / 2))); }
    notice.webContents.on('will-navigate', e => e.preventDefault());
    notice.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // 버튼은 창 제목을 바꿔서 알린다 (preload 없이 안전하게)
    notice.on('page-title-updated', (e, title) => { e.preventDefault(); const m = /^act:(\w+)/.exec(title); if (m) onNoticeAction(m[1]); });
    notice.on('closed', () => { notice = null; });
    notice.loadFile(path.join(__dirname, 'update-notice.html'));
    notice.webContents.once('did-finish-load', () => { renderNotice(); notice?.showInactive(); });
  }
  function renderNotice(){
    if (!notice || notice.isDestroyed() || !noticeData) return;
    notice.webContents.executeJavaScript(`render(${JSON.stringify(noticeText(noticeData))})`).catch(() => {});
  }
  let countdown = null;
  function closeNotice(){ clearInterval(countdown); countdown = null; if (notice && !notice.isDestroyed()) notice.close(); notice = null; noticeData = null; }
  function onNoticeAction(a){
    const d = noticeData || {};
    if (a === 'later') {
      if (d.kind === 'startup') installWhenReady = false;   // 받기는 계속하고, 끌 때 설치
      notified = (d.kind === 'portable' ? 'portable' : 'periodic') + d.version;   // 이번에 켜 둔 동안은 다시 묻지 않는다
      return closeNotice();
    }
    if (a === 'primary') {
      if (d.kind === 'portable') { shell.openExternal(releasesUrl); return closeNotice(); }
      clearInterval(countdown); countdown = null;
      requestInstall();
    }
  }
  function startCountdown(){
    if (!noticeData) return;
    let n = COUNTDOWN;
    noticeData = { ...noticeData, ready: true, count: n }; renderNotice();
    clearInterval(countdown);
    countdown = setInterval(() => {
      n -= 1;
      if (!noticeData) return clearInterval(countdown);
      if (n <= 0) { clearInterval(countdown); countdown = null; requestInstall(); return; }
      noticeData = { ...noticeData, count: n }; renderNotice();
    }, 1000);
  }

  if (!app.isPackaged) return;                     // 개발 모드(npm start)에서는 확인하지 않는다
  try { updater = require('electron-updater').autoUpdater; } catch { return; }
  apply();
  updater.on('update-available', i => {
    if (portable) {
      send({ state: 'available', version: i.version, url: releasesUrl });
      if (mode !== 'manual') announce(i.version, 'portable');
      return;
    }
    if (updater.autoDownload || installWhenReady) {
      send({ state: 'downloading', version: i.version, percent: 0 });
      if (mode === 'startup') { installWhenReady = true; announce(i.version, 'startup'); }
    } else send({ state: 'available', version: i.version, url: releasesUrl });
  });
  updater.on('download-progress', p => {
    const percent = Math.round(p.percent || 0);
    send({ state: 'downloading', version: state?.version, percent });
    if (noticeData?.kind === 'startup' && !noticeData.ready) { noticeData = { ...noticeData, percent }; renderNotice(); }
  });
  updater.on('update-downloaded', i => {
    send({ state: 'ready', version: i.version });
    if (installWhenReady && noticeData?.kind === 'startup') return startCountdown();
    if (installWhenReady) { installWhenReady = false; return requestInstall(); }
    if (prefs.auto && mode !== 'manual') announce(i.version, 'periodic');
  });
  updater.on('error', e => {
    if (notFound(e)) { if (state?.state === 'downloading') state = null; if (noticeData?.kind === 'startup') closeNotice(); return; }   // 업데이트 없음: 조용히
    send({ state: 'error', message: errMsg(e) });
    if (noticeData?.kind === 'startup') closeNotice();    // 켤 때 받다가 실패하면 조용히 넘어간다(다음 확인 때 다시)
  });
  if (prefs.auto) startTimer = setTimeout(() => check('startup'), STARTUP_DELAY);
};
