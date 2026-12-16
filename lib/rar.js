// RAR 작업자 스레드 관리. 스레드 둘: 'fg'(지금 보려는 쪽·표지), 'bg'(뒤에서 미리 읽기)
const path = require('path');
const { Worker } = require('worker_threads');

const WORKER = path.join(__dirname, 'rar-worker.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const workers = {};
let seq = 0;

function getWorker(kind){
  let w = workers[kind];
  if (w) return w;
  const worker = new Worker(WORKER);
  w = workers[kind] = { worker, jobs: new Map() };
  worker.on('message', m => {
    const job = w.jobs.get(m.id);
    if (!job) return;
    if (m.error) { w.jobs.delete(m.id); job.reject(new Error(m.error)); }
    else if (m.entries) { w.jobs.delete(m.id); job.resolve(m); }
    else if (m.data) job.onFile && job.onFile(m.name, Buffer.from(m.data.buffer, m.data.byteOffset, m.data.byteLength));
    else if (m.done) { w.jobs.delete(m.id); job.resolve(); }
  });
  const fail = err => {
    for (const job of w.jobs.values()) job.reject(err instanceof Error ? err : new Error('RAR 작업자가 멈췄습니다'));
    if (workers[kind] === w) delete workers[kind];
  };
  worker.on('error', fail);
  worker.on('exit', code => fail(new Error('RAR 작업자 종료: ' + code)));
  return w;
}

function call(kind, msg, onFile){
  const w = getWorker(kind);
  const id = ++seq;
  const p = new Promise((resolve, reject) => w.jobs.set(id, { resolve, reject, onFile }));
  w.worker.postMessage({ ...msg, id });
  p.cancel = () => w.worker.postMessage({ op: 'cancel', id });
  return p;
}

const list = file => call('fg', { op: 'list', file });
// names: 원래 이름(raw). onFile(rawName, buffer)
const extract = (file, names, onFile, kind = 'fg') => call(kind, { op: 'extract', file, names }, onFile);

module.exports = { list, extract };
