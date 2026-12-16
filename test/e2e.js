// 실제 앱을 띄워 서재·미리보기·리더를 확인하고 화면을 찍는다
//   FX=<시험 파일 폴더> xvfb-run node test/e2e.js
const { _electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const FX = process.env.FX;
const OUT = path.join(__dirname, 'out');
(async () => {
  const userData = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cr-ud-'));
  fs.writeFileSync(path.join(userData, 'reader.json'), JSON.stringify({ lastDir: FX }));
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
  console.log(logs.join('\n'));
  await app.close();
})().catch(e => { console.error(e); console.log(global.__logs && global.__logs.join('\n')); process.exit(1); });
