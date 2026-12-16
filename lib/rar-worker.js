// RAR/CBR 해제 작업자 (별도 스레드) — 디스크에 풀지 않고 메모리로 바로 꺼낸다.
// unrar(WASM)는 동기식이라 메인 프로세스에서 돌리면 앱이 멈추므로 스레드를 따로 쓴다.
const { parentPort } = require('worker_threads');
const fs = require('fs');
const { Extractor } = require('node-unrar-js/dist/js/Extractor');
const { getUnrar } = require('node-unrar-js/dist/js/unrar.singleton');

// 원본은 파일에서 필요한 부분만 읽고(시크), 풀린 그림은 메모리에 모은다
class MemoryExtractor extends Extractor {
  constructor(unrar, filepath){
    super(unrar, '');
    this._filePath = filepath;
    this.files = {};
    this.out = new Map(); // fd → { name, chunks }
    this.done = [];       // 다 풀린 { name, data }
    this.nextOut = 1 << 20;
  }
  open(filename){
    const fd = fs.openSync(filename, 'r');
    this.files[fd] = { size: fs.fstatSync(fd).size, pos: 0 };
    return fd;
  }
  create(filename){
    const fd = this.nextOut++;
    this.out.set(fd, { name: filename, chunks: [], size: 0 });
    return fd;
  }
  closeFile(fd){
    const o = this.out.get(fd);
    if (o) { this.out.delete(fd); this.done.push({ name: o.name, data: Buffer.concat(o.chunks, o.size) }); return; }
    if (this.files[fd]) { delete this.files[fd]; fs.closeSync(fd); }
  }
  read(fd, buf, size){
    const f = this.files[fd];
    const b = Buffer.allocUnsafe(size);
    const n = fs.readSync(fd, b, 0, size, f.pos);
    this.unrar.HEAPU8.set(n === size ? b : b.subarray(0, n), buf);
    f.pos += n;
    return n;
  }
  write(fd, buf, size){
    const o = this.out.get(fd);
    o.chunks.push(Buffer.from(this.unrar.HEAPU8.subarray(buf, buf + size)));
    o.size += size;
    return true;
  }
  tell(fd){ return this.files[fd] ? this.files[fd].pos : 0; }
  seek(fd, pos, method){
    const f = this.files[fd];
    let p = method === 'SET' ? 0 : method === 'END' ? f.size : f.pos;
    p += pos;
    if (p < 0 || p > f.size) return false;
    f.pos = p;
    return true;
  }
}

const cancelled = new Set();
let queue = Promise.resolve();
const tick = () => new Promise(r => setImmediate(r));
const norm = n => n.replace(/\\/g, '/');

async function makeExtractor(file){
  const unrar = await getUnrar();
  const ex = new MemoryExtractor(unrar, file);
  unrar.extractor = ex;
  return ex;
}

async function list(id, file){
  const ex = await makeExtractor(file);
  const { arcHeader, fileHeaders } = ex.getFileList();
  const entries = [];
  for (const h of fileHeaders) {
    if (h.flags.directory) continue;
    entries.push({ name: norm(h.name), raw: h.name, size: h.unpSize, packSize: h.packSize, encrypted: h.flags.encrypted });
  }
  parentPort.postMessage({ id, entries, solid: arcHeader.flags.solid, headerEncrypted: arcHeader.flags.headerEncrypted });
}

async function extract(id, file, names){
  const ex = await makeExtractor(file);
  const want = new Set(names);
  const { files } = ex.extract({ files: h => want.has(h.name) });
  let left = want.size;
  try {
    for (const f of files) {
      void f;
      for (const d of ex.done.splice(0)) {
        parentPort.postMessage({ id, name: d.name, data: d.data }, [d.data.buffer]);
        left--;
      }
      if (left <= 0) break;
      await tick(); // 취소 메시지를 받을 틈
      if (cancelled.has(id)) break;
    }
  } finally {
    // 중간에 멈추면 아카이브를 닫아 준다
    if (ex._archive) { try { ex.closeArc(); } catch {} }
    cancelled.delete(id);
  }
  parentPort.postMessage({ id, done: true });
}

parentPort.on('message', msg => {
  if (msg.op === 'cancel') { cancelled.add(msg.id); return; }
  queue = queue.then(async () => {
    try {
      if (cancelled.has(msg.id)) { cancelled.delete(msg.id); parentPort.postMessage({ id: msg.id, done: true }); return; }
      if (msg.op === 'list') await list(msg.id, msg.file);
      else if (msg.op === 'extract') await extract(msg.id, msg.file, msg.names);
    } catch (e) {
      parentPort.postMessage({ id: msg.id, error: (e && (e.reason || e.message)) || String(e) });
    }
  });
});
