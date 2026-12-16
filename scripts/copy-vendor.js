// pdf.js(PDF 보기)를 app/vendor/pdfjs 로 복사
const fs = require('fs'), path = require('path');
const src = path.dirname(require.resolve('pdfjs-dist/package.json'));
const dst = path.join(__dirname, '..', 'app', 'vendor', 'pdfjs');
fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) fs.copyFileSync(path.join(src, 'build', f), path.join(dst, f));
for (const d of ['cmaps', 'standard_fonts']) fs.cpSync(path.join(src, d), path.join(dst, d), { recursive: true });
fs.copyFileSync(path.join(src, 'LICENSE'), path.join(dst, 'LICENSE'));
console.log('pdfjs copied');
