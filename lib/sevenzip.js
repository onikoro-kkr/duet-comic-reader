// 7Z/CB7/TAR(그리고 직접 못 읽는 ZIP) — 내장 7-Zip(7za)으로 메모리에 바로 꺼낸다 (임시 폴더 없음)
const { spawn } = require('child_process');
let bin;
function binPath(){
  if (!bin) bin = require('7zip-bin').path7za.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  return bin;
}

function run(args, { onData } = {}){
  const child = spawn(binPath(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = [], err = [];
  child.stdout.on('data', d => onData ? onData(d) : out.push(d));
  child.stderr.on('data', d => err.push(d));
  const p = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0 || code === 1) resolve(Buffer.concat(out));
      else if (child.killed) resolve(null);
      else reject(new Error('7-Zip 오류(' + code + '): ' + Buffer.concat(err).toString().trim().split('\n').pop()));
    });
  });
  p.kill = () => { try { child.kill(); } catch {} };
  return p;
}

// 목록: 압축 파일 안의 순서 그대로
async function list(file){
  const txt = (await run(['l', '-slt', '-ba', '-sccUTF-8', '--', file])).toString('utf8');
  const entries = [];
  for (const block of txt.split(/\r?\n\r?\n/)) {
    const f = {};
    for (const line of block.split(/\r?\n/)) { const i = line.indexOf(' = '); if (i > 0) f[line.slice(0, i)] = line.slice(i + 3); }
    if (!f.Path) continue;
    if ((f.Attributes || '').startsWith('D') || f.Folder === '+') continue;
    entries.push({ name: f.Path.replace(/\\/g, '/'), raw: f.Path, size: Number(f.Size) || 0, encrypted: f.Encrypted === '+' });
  }
  return entries;
}

// 한 파일만 꺼내기
function extractOne(file, rawName){
  return run(['e', '-so', '-sccUTF-8', '-spd', '--', file, rawName]);
}

// 전부를 순서대로 한 번에 흘려 받아 크기대로 잘라 전달 (느린 HDD에서 가장 빠른 순차 읽기)
function extractAll(file, entries, onFile){
  let i = 0, cur = [], have = 0;
  const skipEmpty = () => { while (i < entries.length && entries[i].size === 0) { onFile(i, Buffer.alloc(0)); i++; } };
  skipEmpty();
  const p = run(['e', '-so', '-sccUTF-8', '--', file], {
    onData(d){
      let off = 0;
      while (off < d.length && i < entries.length) {
        const need = entries[i].size - have;
        const take = Math.min(need, d.length - off);
        cur.push(d.subarray(off, off + take)); have += take; off += take;
        if (have === entries[i].size) { onFile(i, Buffer.concat(cur, have)); cur = []; have = 0; i++; skipEmpty(); }
      }
    },
  });
  return p;
}

module.exports = { list, extractOne, extractAll, binPath };
