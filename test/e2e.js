// 실제 앱을 띄워 서재·미리보기·리더를 확인하고 화면을 찍는다
//   FX=<시험 파일 폴더> xvfb-run node test/e2e.js
const { _electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const FX = process.env.FX;
const OUT = path.join(__dirname, 'out');
(async () => {
  const userData = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cr-ud-'));
  fs.writeFileSync(path.join(userData, 'reader.json'), JSON.stringify({ lastDir: FX, prefs: { lang: 'ko' } }));
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + userData],
  });
  const win = await app.firstWindow();
  const logs = global.__logs = [];
  win.on('console', m => logs.push(m.type() + ': ' + m.text()));
  win.on('pageerror', e => logs.push('pageerror: ' + e.message));
  await win.setViewportSize({ width: 1280, height: 820 });
  await win.waitForSelector('.item');
  await win.waitForTimeout(1500);
  await win.screenshot({ path: path.join(OUT, '1-library.png') });
  // 한 번 클릭 → 미리보기
  await win.click('.item[title="big.cbz"]');
  await win.waitForSelector('#pvImg.ok', { timeout: 5000 });
  await win.screenshot({ path: path.join(OUT, '2-preview.png') });
  // 더블클릭 → 리더
  await win.dblclick('.item[title="big.cbz"]');
  await win.waitForSelector('#reader.active #spread img');
  await win.waitForTimeout(400);
  await win.mouse.move(600, 400); await win.mouse.move(640, 420);
  await win.screenshot({ path: path.join(OUT, '3-reader.png') });
  const t0 = Date.now();
  for (let k = 0; k < 10; k++) await win.keyboard.press('ArrowLeft');
  await win.waitForTimeout(300);
  const st = await win.evaluate(() => ({ shown: window.__reader.R.shown, n: window.__reader.R.n, mode: window.__reader.prefs.mode }));
  console.log('10번 넘김', Date.now() - t0, 'ms', JSON.stringify(st));
  await win.keyboard.press('End');
  await win.waitForTimeout(300);
  await win.keyboard.press('ArrowLeft');
  await win.waitForTimeout(300);
  await win.screenshot({ path: path.join(OUT, '4-end.png') });
  await win.keyboard.press('Escape');
  await win.waitForSelector('#library.active');
  // PDF
  await win.click('.item[title="book.pdf"]');
  await win.waitForSelector('#pvImg.ok', { timeout: 8000 });
  await win.screenshot({ path: path.join(OUT, '2b-pdf-preview.png') });
  await win.dblclick('.item[title="book.pdf"]');
  await win.waitForSelector('#reader.active #spread img', { timeout: 8000 });
  await win.waitForTimeout(500);
  await win.screenshot({ path: path.join(OUT, '5-pdf.png') });
  console.log('pdf', JSON.stringify(await win.evaluate(() => ({ shown: window.__reader.R.shown, n: window.__reader.R.n }))));
  await win.keyboard.press('Escape');
  await win.waitForSelector('#library.active');
  // CB7, 한글 ZIP, 그림 폴더
  for (const name of ['book.cb7', 'korean.zip', 'mixed.cbz']) {
    await win.dblclick(`.item[title="${name}"]`);
    await win.waitForSelector('#reader.active #spread img', { timeout: 8000 });
    await win.waitForTimeout(200);
    console.log(name, JSON.stringify(await win.evaluate(() => ({ shown: window.__reader.R.shown, n: window.__reader.R.n, w: document.querySelector('#spread img').naturalWidth }))));
    await win.keyboard.press('Escape');
    await win.waitForSelector('#library.active');
  }
  // 끌어다 놓기와 같은 경로: 그림만 든 폴더 → 바로 만화로
  await win.evaluate(p => window.__reader.openPath(p), path.join(FX, 'folder-book'));
  await win.waitForSelector('#reader.active #spread img', { timeout: 8000 });
  console.log('folder-book', JSON.stringify(await win.evaluate(() => ({ n: window.__reader.R.n }))));
  await win.keyboard.press('Escape');
  await win.waitForSelector('#library.active');
  await win.click('#viewList');
  await win.waitForTimeout(800);
  await win.click('.item[title="mixed.cbz"]');
  await win.waitForTimeout(500);
  await win.screenshot({ path: path.join(OUT, '6-list.png') });
  // 업데이트 버튼: 개발 모드 → 확인 안 함 / 받는 중 / 준비됨(알림 + 버튼) / 읽는 중엔 알리지 않음
  await win.click('#updBtn');
  await win.waitForFunction(() => document.getElementById('updNote').textContent.includes('개발 모드'));
  const send = u => app.evaluate(({ BrowserWindow }, u) => BrowserWindow.getAllWindows()[0].webContents.send('update-status', u), u);
  await send({ state: 'downloading', version: '9.9.9', percent: 42 });
  await win.waitForTimeout(100);
  const dl = await win.evaluate(() => ({ t: updBtn.textContent, d: updBtn.disabled, bar: !!document.querySelector('.upd-bar b[style*="42%"]') }));
  if (!dl.d || !dl.t.includes('9.9.9') || !dl.bar) throw new Error('downloading UI ' + JSON.stringify(dl));
  await win.dblclick('.item[title="mixed.cbz"]');
  await win.waitForSelector('#reader.active #spread img', { timeout: 8000 });
  // 클릭으로 넘기기 끔 → 양옆을 눌러도 그대로 / 휠 반대로
  {
    const shown = () => win.evaluate(() => window.__reader.R.shown.join());
    await win.evaluate(() => { const r = window.__reader; r.prefs.mode = 'single'; r.goTo(2); });
    await win.waitForTimeout(300);
    const s0 = await shown();
    await win.evaluate(() => { window.__reader.prefs.clickTurn = false; });
    const vp = win.viewportSize() || { width: 1280, height: 800 };
    await win.mouse.click(vp.width * 0.1, vp.height * 0.5); await win.mouse.click(vp.width * 0.9, vp.height * 0.5, { button: 'right' }); await win.waitForTimeout(250);
    const s1 = await shown();
    await win.evaluate(() => { window.__reader.prefs.clickTurn = true; });
    await win.mouse.click(vp.width * 0.9, vp.height * 0.5, { button: 'right' }); await win.waitForTimeout(300);
    const s2 = await shown();
    await win.evaluate(() => { window.__reader.prefs.wheelReverse = true; window.__reader.prefs.fit = 'fit'; });
    await win.mouse.move(vp.width * 0.5, vp.height * 0.5); await win.mouse.wheel(0, 120); await win.waitForTimeout(300);
    const s3 = await shown();
    await win.evaluate(() => { window.__reader.prefs.wheelReverse = false; });
    if (s1 !== s0 || s2 === s0 || +s3 >= +s2) throw new Error('click/wheel ' + [s0, s1, s2, s3]);
    console.log('click/wheel ok', [s0, s1, s2, s3].join(' → '));
  }
  await send({ state: 'ready', version: '9.9.9' });
  await win.waitForTimeout(150);
  await win.keyboard.press('Escape');
  await win.waitForSelector('#library.active');
  await win.waitForTimeout(100);
  const rd = await win.evaluate(() => ({ t: updBtn.textContent, cls: updBtn.className, auto: true }));
  if (rd.cls !== 'primary' || !rd.t.includes('업데이트') || !rd.auto) throw new Error('ready UI ' + JSON.stringify(rd));
  // 자동 업데이트 끄기 → userData/update-prefs.json 에 저장
  await win.click('#btnSettings'); await win.waitForSelector('#settings:not([hidden])');
  if (!(await win.isChecked('#setAuto')) || !(await win.isChecked('#setClick')) || (await win.isChecked('#setWheel'))) throw new Error('settings defaults');
  await win.screenshot({ path: path.join(OUT, '7b-settings.png') });
  await win.click('#setAuto');
  await win.waitForTimeout(200);
  const saved = fs.readFileSync(path.join(userData, 'update-prefs.json'), 'utf8');
  if (!saved.includes('"auto":false')) throw new Error('auto pref ' + saved);
  await win.click('#setAuto'); await win.click('#setClose');
  await win.screenshot({ path: path.join(OUT, '7-update.png') });
  console.log('update ui ok', JSON.stringify(rd));
  // 최근 본 기록 지우기: 하나 → 되돌리기 → 모두 지우기
  const rc = () => win.evaluate(() => ({ n: window.__reader.getRecent().length, rows: document.querySelectorAll('#recent .r').length, bars: document.querySelectorAll('#files .bar').length }));
  const r0 = await rc();
  await win.hover('#recent .r'); await win.click('#recent .r .x');
  const r1 = await rc();
  if (r1.n !== r0.n - 1 || (await win.textContent('#toastAct')) !== '되돌리기') throw new Error('forget one ' + JSON.stringify([r0, r1]));
  await win.click('#toastAct');
  const r2 = await rc();
  if (r2.n !== r0.n) throw new Error('undo ' + JSON.stringify([r0, r2]));
  await win.click('#recentClear');
  const r3 = await rc();
  if (r3.n !== 0 || r3.rows !== 0 || r3.bars !== 0 || !(await win.isHidden('#recentClear'))) throw new Error('clear all ' + JSON.stringify(r3));
  await win.click('#toastAct');
  const r4 = await rc();
  if (r4.n !== r0.n) throw new Error('undo all ' + JSON.stringify(r4));
  await win.click('.item[title="mixed.cbz"]'); await win.waitForTimeout(200);
  await win.click('#pvForget');
  if (!(await win.isHidden('#pvForget')) || (await win.evaluate(() => window.__reader.getRecent().some(r => r.path.endsWith('mixed.cbz'))))) throw new Error('preview forget');
  await win.screenshot({ path: path.join(OUT, '8-forget.png') });
  console.log('recent forget ok', JSON.stringify({ r0, r1, r3 }));
  // 그림 파일 하나를 넣으면 → 그 폴더 전체를 한 권으로, 그 그림 쪽부터
  const imgs = fs.readdirSync(path.join(FX, 'folder-book')).filter(n => /\.(png|jpe?g|webp)$/i.test(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  await win.evaluate(p => window.__reader.openPath(p), path.join(FX, 'folder-book', imgs[1]));
  await win.waitForSelector('#reader.active #spread img', { timeout: 8000 });
  await win.waitForTimeout(200);
  const ib = await win.evaluate(() => ({ path: window.__reader.R.path, shown: window.__reader.R.shown, n: window.__reader.R.n }));
  if (!ib.path.endsWith('folder-book') || ib.shown[0] !== 1 || ib.n !== imgs.length) throw new Error('image → folder book ' + JSON.stringify(ib));
  await win.keyboard.press('Escape');
  await win.waitForSelector('#library.active');
  console.log('image file ok', JSON.stringify(ib));
  // 정렬: 크기 큰 것 먼저 → 서재 순서와 ‘다음 권’이 같은 순서를 따른다
  await win.selectOption('#sortSel', 'size-desc');
  const order = await win.evaluate(() => window.__reader.lib.shown.filter(x => !x.isDir).map(x => x.name));
  if (order[0] !== 'big.cbz' || order[1] !== 'book.pdf' || order[order.length - 1] !== 'book.cb7') throw new Error('sort ' + order);
  await win.evaluate(p => window.__reader.openPath(p), path.join(FX, 'big.cbz'));
  await win.waitForSelector('#reader.active #spread img', { timeout: 8000 });
  const sib = await win.evaluate(() => window.__reader.R.siblings);
  if (!sib.next?.endsWith('book.pdf') || sib.prev) throw new Error('siblings by size ' + JSON.stringify(sib));
  // 첫 쪽에서 앞으로: 이전 권이 없으면 알리기만, 있으면 묻는 창 → 한 번 더 넘기면 이전 권
  await win.evaluate(() => window.__reader.goTo(0)); await win.waitForTimeout(300);
  await win.evaluate(() => window.__reader.prev()); await win.waitForTimeout(300);
  const np = await win.evaluate(() => ({ msg: document.getElementById('toastMsg').textContent, card: !document.getElementById('endCard').hidden, path: window.__reader.R.path }));
  if (np.msg !== '이전 파일이 없습니다' || np.card || !np.path.endsWith('big.cbz')) throw new Error('no prev ' + JSON.stringify(np));
  await win.evaluate(p => window.__reader.openReader(p, { page: 0 }), path.join(FX, 'book.pdf'));
  await win.waitForSelector('#reader.active #spread img, #reader.active #spread canvas', { timeout: 8000 }); await win.waitForTimeout(300);
  await win.evaluate(() => window.__reader.prev()); await win.waitForTimeout(300);
  const pc = await win.evaluate(() => document.getElementById('endCard').textContent);
  if (!pc.includes('이전 권: big.cbz')) throw new Error('prev card ' + pc);
  await win.evaluate(() => window.__reader.prev()); await win.waitForTimeout(800);
  const pp = await win.evaluate(() => window.__reader.R.path);
  if (!pp.endsWith('big.cbz')) throw new Error('prev open ' + pp);
  console.log('prev book ok');
  await win.keyboard.press('Escape'); await win.waitForSelector('#library.active');
  await win.selectOption('#sortSel', 'name-asc');
  console.log('sort ok', order.join(','));
  console.log(logs.join('\n'));
  await app.close();
})().catch(e => { console.error(e); console.log(global.__logs && global.__logs.join('\n')); process.exit(1); });
