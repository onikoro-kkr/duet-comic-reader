// 압축 엔진 시험: node test/run-tests.js  (먼저 python3 test/make-fixtures.py 로 시험 파일을 만든다)
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const books = require('../lib/books');
const rar = require('../lib/rar');

const FX = process.env.FX || path.join(require('os').tmpdir(), 'comic-reader-fixtures');
if (!fs.existsSync(path.join(FX, 'big.cbz'))) {
  execFileSync('python3', ['-I', path.join(__dirname, 'make-fixtures.py'), FX], { stdio: 'inherit' });
  const z = require('7zip-bin').path7za;
  try { fs.chmodSync(z, 0o755); } catch {}
  execFileSync(z, ['a', '-bd', path.join(FX, 'book.cb7'), '.'], { cwd: path.join(FX, 'src7z') });
  execFileSync(z, ['a', '-bd', '-ttar', path.join(FX, 'book.cbt'), '.'], { cwd: path.join(FX, 'src7z') });
}
const f = n => path.join(FX, n);
const isJpeg = b => b[0] === 0xff && b[1] === 0xd8;
let failed = 0;
async function t(name, fn){
  const s = Date.now();
  try { await fn(); console.log('✓', name, (Date.now() - s) + 'ms'); }
  catch (e) { failed++; console.log('✗', name, '\n ', e.stack); }
}

(async () => {
  await t('ZIP: 자연 정렬·찌꺼기 제외·저장/압축 섞임', async () => {
    const b = await books.openBook(f('mixed.cbz'));
    assert.strictEqual(b.kind, 'zip');
    assert.deepStrictEqual(b.info().pages, ['vol/1.jpg', 'vol/2.jpg', 'vol/3.jpg', 'vol/10.jpg', 'vol/11.jpg', 'vol/12.png']);
    for (let i = 0; i < 6; i++) { const buf = await b.page(i); assert.ok(buf.length > 1000); }
    assert.strictEqual(b.mime(5, await b.page(5)), 'image/png');
    b.close();
  });
  await t('ZIP: CP949 한글 이름', async () => {
    const b = await books.openBook(f('korean.zip'));
    assert.deepStrictEqual(b.info().pages, ['002.jpg', '003.webp', '표지.jpg']);
    assert.strictEqual(b.mime(1, await b.page(1)), 'image/webp');
    b.close();
  });
  await t('ZIP: 미리 읽기로 한 권 전체가 메모리에', async () => {
    const b = await books.openBook(f('big.cbz'));
    assert.strictEqual(b.pages.length, 120);
    b.setPosition(50);
    for (let k = 0; k < 100 && b.cache.size < 120; k++) await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(b.cache.size, 120);
    assert.ok(isJpeg(await b.page(119)));
    b.close();
  });
  await t('표지: ZIP은 첫 쪽만', async () => {
    const c = await books.cover(f('mixed.cbz'));
    assert.strictEqual(c.pages, 6); assert.strictEqual(c.mime, 'image/jpeg');
  });
  await t('느린 HDD 대책: 표지 하나에 읽는 양 = 목차 + 첫 쪽뿐', async () => {
    const fsp = require('fs/promises');
    const fh = await fsp.open(f('big.cbz'), 'r');
    const proto = Object.getPrototypeOf(fh); await fh.close();
    const orig = proto.read; let bytes = 0, calls = 0;
    proto.read = async function(...a){ const r = await orig.apply(this, a); bytes += r.bytesRead; calls++; return r; };
    try {
      const c = await books.cover(f('big.cbz'));
      const total = fs.statSync(f('big.cbz')).size;
      console.log(`   파일 ${(total / 1048576).toFixed(1)}MB 중 ${(bytes / 1024).toFixed(0)}KB만 읽음 (${calls}번)`);
      assert.ok(bytes < c.data.length + 64 * 1024 + 16 * 1024, '표지 외에 너무 많이 읽음');
      assert.ok(calls <= 5);
    } finally { proto.read = orig; }
  });
  await t('느린 HDD 흉내 (읽을 때마다 12ms 탐색 + 초당 80MB): 첫 쪽 빨리, 이후 쪽은 메모리에서', async () => {
    const fsp = require('fs/promises');
    const fh = await fsp.open(f('big.cbz'), 'r');
    const proto = Object.getPrototypeOf(fh); await fh.close();
    const orig = proto.read;
    proto.read = async function(buf, off, len, pos){ await new Promise(r => setTimeout(r, 12 + len / 80e6 * 1000)); return orig.call(this, buf, off, len, pos); };
    try {
      let s = Date.now();
      const b = await books.openBook(f('big.cbz'));
      await b.page(0);
      const first = Date.now() - s;
      while (b.cache.size < b.pages.length) await new Promise(r => setTimeout(r, 50));
      const all = Date.now() - s;
      s = Date.now();
      for (let i = 0; i < b.pages.length; i++) await b.page(i);
      const flips = Date.now() - s;
      console.log(`   첫 쪽 ${first}ms · 한 권 전부 미리 읽기 ${all}ms · 이후 120쪽 넘김 합계 ${flips}ms`);
      assert.ok(first < 200); assert.ok(flips < 50);
      b.close();
    } finally { proto.read = orig; }
  });
  await t('7Z(CB7): 목록·흘려 읽기·표지', async () => {
    const b = await books.openBook(f('book.cb7'));
    assert.deepStrictEqual(b.info().pages, ['ch1/1.jpg', 'ch1/2.jpg', 'ch1/10.jpg']);
    for (let i = 2; i >= 0; i--) assert.ok(isJpeg(await b.page(i)));
    b.close();
    const c = await books.cover(f('book.cb7'));
    assert.strictEqual(c.pages, 3); assert.ok(isJpeg(c.data));
  });
  await t('TAR(CBT)', async () => {
    const b = await books.openBook(f('book.cbt'));
    assert.strictEqual(b.pages.length, 3);
    assert.ok(isJpeg(await b.page(2)));
    b.close();
  });
  await t('그림 폴더', async () => {
    const b = await books.openBook(f('folder-book'));
    assert.deepStrictEqual(b.info().pages, ['1.png', '2.png', '10.png']);
    assert.ok((await b.page(2)).length > 100);
    b.close();
    assert.strictEqual((await books.cover(f('folder-book'))).pages, 3);
  });
  await t('PDF는 화면 쪽(pdf.js)에서 처리', async () => {
    const b = await books.openBook(f('book.pdf'));
    assert.strictEqual(b.kind, 'pdf');
    assert.deepStrictEqual(await books.cover(f('book.pdf')), { pdf: true });
  });
  await t('확장자가 틀려도 내용으로 판별 (.cbr 인데 실은 ZIP)', async () => {
    const p = f('really-zip.cbr'); fs.copyFileSync(f('mixed.cbz'), p);
    const b = await books.openBook(p); assert.strictEqual(b.kind, 'zip'); b.close();
  });
  const R = path.join(__dirname, 'fixtures');
  await t('RAR: 목록·메모리로 꺼내기 (작업자 스레드)', async () => {
    const r = await rar.list(path.join(R, 'sample.rar'));
    assert.ok(r.entries.length > 0);
    const got = [];
    await rar.extract(path.join(R, 'sample.rar'), r.entries.map(e => e.raw), (n, b) => got.push([n, b.length]));
    assert.strictEqual(got.length, r.entries.length);
    assert.strictEqual(got[0][1], r.entries[0].size);
  });
  await t('RAR: 암호 걸린 파일은 오류로', async () => {
    await assert.rejects(books.openBook(path.join(R, 'encrypted.rar')));
  });
  console.log(failed ? `\n${failed}개 실패` : '\n모두 통과');
  process.exit(failed ? 1 : 0);
})();
