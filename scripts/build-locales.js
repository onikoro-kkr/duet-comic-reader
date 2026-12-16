// locales-src/keys.json(한국어 원문) + <언어>.txt(한 줄에 하나, 같은 순서) → app/i18n-data.js
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'locales-src');
const keys = JSON.parse(fs.readFileSync(path.join(dir, 'keys.json'), 'utf8'));
const ph = s => (s.match(/\{\w+\}/g) || []).sort().join(',');
const langs = {}; let bad = 0;
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.txt')).sort()) {
  const code = f.slice(0, -4);
  const lines = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r/g, '').replace(/\n$/, '').split('\n');
  if (lines.length !== keys.length) { console.error(`${f}: ${lines.length}줄 — ${keys.length}줄이어야 합니다`); bad++; continue; }
  lines.forEach((l, i) => { if (ph(l) !== ph(keys[i])) { console.error(`${f}:${i + 1} 자리표시 다름: ${keys[i]} → ${l}`); bad++; } });
  langs[code] = lines;
}
if (bad) process.exit(1);
fs.writeFileSync(path.join(__dirname, '..', 'app', 'i18n-data.js'),
  '// 자동 생성 파일 — locales-src 를 고치고 npm run locales\nexport default ' + JSON.stringify({ keys, langs }) + ';\n');
console.log('locales:', Object.keys(langs).join(' '), keys.length + '개');
