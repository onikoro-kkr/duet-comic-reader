// 책(만화 한 권) 열기 · 쪽 읽기 · 미리 읽기 · 표지
//
// 느린 외장 HDD 대책:
//  1) 지금 보려는 쪽을 가장 먼저 읽어 바로 보여 준다.
//  2) 그다음 뒤에서 '읽는 방향 그대로' 한 장씩 순서대로 미리 읽어 메모리에 둔다.
//     HDD는 순차 읽기는 빠르고 여기저기 건너뛰는 읽기가 느리므로, 한 번에 하나씩 차례대로 읽는다.
//  3) 한 권을 다 읽어 두면 그 뒤로 쪽 넘김은 디스크를 전혀 건드리지 않는다.
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { isImageName, naturalCompare, mimeOf } = require('./common');
const { ZipArchive, readAt } = require('./zip');
const rar = require('./rar');
const sz = require('./sevenzip');

const BUDGET = Math.min(2048, Math.max(256, Math.floor(os.totalmem() / 1048576 / 4))) * 1048576;

const COMIC_EXT = /\.(zip|cbz|rar|cbr|7z|cb7|tar|cbt|pdf)$/i;

async function sniff(file){
  const fh = await fs.open(file, 'r');
  try {
    const b = await readAt(fh, 0, 512);
    if (b[0] === 0x50 && b[1] === 0x4b) return 'zip';
    if (b.slice(0, 4).toString('latin1') === 'Rar!') return 'rar';
    if (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) return '7z';
    if (b.slice(0, 1024).toString('latin1').includes('%PDF')) return 'pdf';
    if (b.length >= 262 && b.slice(257, 262).toString('latin1') === 'ustar') return 'tar';
  } finally { await fh.close(); }
  const ext = path.extname(file).toLowerCase();
  if (/^\.(zip|cbz)$/.test(ext)) return 'zip';
  if (/^\.(rar|cbr)$/.test(ext)) return 'rar';
  if (/^\.(7z|cb7)$/.test(ext)) return '7z';
  if (/^\.(tar|cbt)$/.test(ext)) return 'tar';
  if (ext === '.pdf') return 'pdf';
  return null;
}

const sortPages = entries => entries.filter(e => isImageName(e.name)).sort((a, b) => naturalCompare(a.name, b.name));

// ---- 목록 캐시 (RAR·7Z는 목록을 만드는 데도 파일 곳곳을 읽어야 하므로 기억해 둔다) ----
const listCache = new Map();
async function cachedList(file, kind){
  const st = await fs.stat(file);
  const key = kind + '|' + file + '|' + st.size + '|' + st.mtimeMs;
  if (listCache.has(key)) { const v = listCache.get(key); listCache.delete(key); listCache.set(key, v); return v; }
  let v;
  if (kind === 'rar') {
    const r = await rar.list(file);
    if (r.headerEncrypted) throw new Error('암호가 걸린 RAR은 열 수 없습니다');
    v = { entries: r.entries, solid: r.solid };
  } else {
    v = { entries: await sz.list(file), solid: true };
  }
  listCache.set(key, v);
  while (listCache.size > 64) listCache.delete(listCache.keys().next().value);
  return v;
}

// ---------------------------------------------------------------------------
class Book {
  constructor(file, kind){
    this.file = file; this.kind = kind; this.name = path.basename(file);
    this.pages = []; this.cache = new Map(); this.bytes = 0;
    this.inflight = new Map(); this.pos = 0; this.closed = false; this.waiters = new Map();
  }
  info(){ return { kind: this.kind, name: this.name, file: this.file, pages: this.pages.map(p => p.name) }; }
  mime(i, buf){ return mimeOf(this.pages[i].name, buf); }

  _store(i, buf){
    if (this.closed || this.cache.has(i)) return;
    this.cache.set(i, buf); this.bytes += buf.length;
    const w = this.waiters.get(i);
    if (w) { this.waiters.delete(i); w.forEach(f => f.resolve(buf)); }
    this._evict();
  }
  // 예산을 넘으면 지금 위치에서 가장 먼 쪽부터 버린다
  _evict(){
    if (this.bytes <= BUDGET) return;
    const far = [...this.cache.keys()].sort((a, b) => Math.abs(b - this.pos) - Math.abs(a - this.pos));
    for (const i of far) {
      if (this.bytes <= BUDGET * 0.9 || Math.abs(i - this.pos) < 8) break;
      this.bytes -= this.cache.get(i).length; this.cache.delete(i);
    }
  }
  full(){ return this.bytes > BUDGET * 0.9; }
  _wait(i){ return new Promise((resolve, reject) => { if (!this.waiters.has(i)) this.waiters.set(i, []); this.waiters.get(i).push({ resolve, reject }); }); }

  async page(i){
    if (i < 0 || i >= this.pages.length) throw new Error('쪽 번호가 범위를 벗어났습니다');
    const c = this.cache.get(i);
    if (c) return c;
    if (this.inflight.has(i)) return this.inflight.get(i);
    const p = this._fetch(i).then(buf => { this.inflight.delete(i); this._store(i, buf); return buf; },
      e => { this.inflight.delete(i); throw e; });
    this.inflight.set(i, p);
    return p;
  }

  // 읽는 순서: 지금 쪽 → 뒤로 끝까지 → 앞쪽 (앞쪽은 가까운 것부터)
  readOrder(){
    const n = this.pages.length, out = [];
    for (let i = this.pos; i < n; i++) out.push(i);
    for (let i = this.pos - 1; i >= 0; i--) out.push(i);
    return out;
  }
  setPosition(i){ this.pos = Math.max(0, Math.min(this.pages.length - 1, i | 0)); this._kick(); }
  progress(){ return { cached: this.cache.size, total: this.pages.length }; }
  close(){
    this.closed = true; this.cache.clear(); this.bytes = 0;
    for (const ws of this.waiters.values()) ws.forEach(w => w.reject(new Error('closed')));
    this.waiters.clear();
  }
}

// ---- ZIP: 필요한 위치만 골라 읽는다 ----
class ZipBook extends Book {
  async open(){
    this.zip = await ZipArchive.open(this.file);
    this.pages = sortPages(this.zip.entries);
    if (this.pages.some(e => !this.zip.supports(e))) return false; // 7-Zip 필요
    this._kick();
    return true;
  }
  _fetch(i){ return this.zip.read(this.pages[i]); }
  // 미리 읽기: 읽는 순서대로, 파일 안에서 이어 붙은 쪽들은 최대 8MB씩 한 번에
  _kick(){
    if (this.running) { this.restart = true; return; }
    this.running = true;
    (async () => {
      do {
        this.restart = false;
        const order = this.readOrder();
        for (let k = 0; k < order.length; k++) {
          if (this.closed || this.restart) break;
          const i = order[k];
          if (this.full() && Math.abs(i - this.pos) > 8) break;
          if (this.cache.has(i) || this.inflight.has(i)) continue;
          const batch = [i];
          let size = this.pages[i].csize, prev = this.pages[i];
          // 지금 보는 쪽은 혼자 먼저 (화면에 바로 나오도록), 그다음부터 묶어 읽기
          while (i !== this.pos && k + 1 < order.length && size < 8 * 1048576) {
            const j = order[k + 1], e = this.pages[j];
            const prevEnd = prev.offset + 30 + prev.nameLen + prev.csize;
            if (this.cache.has(j) || this.inflight.has(j) || e.offset < prevEnd || e.offset - prevEnd > 65536) break;
            batch.push(j); size += e.csize; prev = e; k++;
          }
          if (batch.length === 1) { try { await this.page(i); } catch {} continue; }
          const p = this.zip.readSpan(batch.map(j => this.pages[j]));
          // 읽는 동안 같은 쪽을 요청하면 이 읽기를 기다리게 한다
          const each = batch.map((j, n) => {
            const q = p.then(raws => this.zip.decode(this.pages[j], raws[n]));
            const w = q.then(buf => { this.inflight.delete(j); this._store(j, buf); return buf; }, e => { this.inflight.delete(j); throw e; });
            this.inflight.set(j, w);
            return w.catch(() => {});
          });
          await Promise.all(each);
        }
      } while (this.restart && !this.closed);
      this.running = false;
    })();
  }
  close(){ super.close(); this.zip && this.zip.close(); }
}

// ---- 낱장 그림 폴더 ----
class FolderBook extends Book {
  async open(){
    const names = (await fs.readdir(this.file, { withFileTypes: true })).filter(d => d.isFile() && isImageName(d.name)).map(d => ({ name: d.name }));
    this.pages = sortPages(names);
    this._kick();
    return true;
  }
  _fetch(i){ return fs.readFile(path.join(this.file, this.pages[i].name)); }
}
FolderBook.prototype._kick = function(){
  if (this.running) { this.restart = true; return; }
  this.running = true;
  (async () => {
    do {
      this.restart = false;
      for (const i of this.readOrder()) {
        if (this.closed || this.restart) break;
        if (this.full() && Math.abs(i - this.pos) > 8) break;
        if (!this.cache.has(i)) { try { await this.page(i); } catch {} }
      }
    } while (this.restart && !this.closed);
    this.running = false;
  })();
};

// ---- RAR · 7Z · TAR: 압축 파일 안 순서대로 한 번에 흘려 읽고, 급한 쪽은 따로 꺼낸다 ----
class StreamBook extends Book {
  async open(){
    const { entries, solid } = await cachedList(this.file, this.kind === 'rar' ? 'rar' : '7z');
    if (entries.some(e => e.encrypted && isImageName(e.name))) throw new Error('암호가 걸린 압축 파일은 열 수 없습니다');
    this.solid = solid;
    this.pages = sortPages(entries);
    this.byRaw = new Map(this.pages.map((p, i) => [p.raw, i]));
    this.archiveOrder = entries; // 압축 파일 안 순서
    this.arcIndex = new Map(entries.map((e, k) => [e.raw, k]));
    this.streamAt = -1; // 흘려 읽기가 지금 압축 파일 안 몇 번째 항목까지 왔는지
    this._kick();
    return true;
  }
  _kick(){
    if (this.stream || this.closed) return;
    const missing = this.pages.filter((p, i) => !this.cache.has(i));
    if (!missing.length || this.full()) return;
    const onFile = (raw, buf) => {
      this.streamAt = this.arcIndex.get(raw);
      const i = this.byRaw.get(raw);
      if (i == null) return;
      if (!this.full() || Math.abs(i - this.pos) < 8 || this.waiters.has(i)) this._store(i, buf);
    };
    let job;
    if (this.kind === 'rar') {
      job = rar.extract(this.file, missing.map(p => p.raw), onFile, 'bg');
    } else {
      const imgs = this.archiveOrder; // 7za는 전부를 순서대로 내보낸다
      job = sz.extractAll(this.file, imgs, (k, buf) => onFile(imgs[k].raw, buf));
    }
    this.stream = job;
    const end = () => {
      if (this.stream === job) this.stream = null;
      // 흘려 읽기가 끝났는데 기다리는 쪽이 남았으면 따로 꺼낸다
      for (const i of [...this.waiters.keys()]) this._single(i);
    };
    job.then(end, end);
  }
  // 흘려 읽기가 곧 닿을 쪽이면 기다리고, 아니면 그 한 장만 따로 꺼낸다
  _fetch(i){
    const ahead = this.stream && this.arcIndex.get(this.pages[i].raw) > this.streamAt;
    // 비고체(non-solid) RAR은 한 장만 바로 꺼낼 수 있다. 고체 압축은 앞부분을 다 풀어야 하므로 흘려 읽기를 기다린다
    if (ahead && (this.solid || this.kind !== 'rar')) return this._wait(i);
    return this._extractOne(i);
  }
  _single(i){
    if (this.cache.has(i)) return;
    this._extractOne(i).then(buf => this._store(i, buf), e => {
      const w = this.waiters.get(i); if (w) { this.waiters.delete(i); w.forEach(f => f.reject(e)); }
    });
  }
  async _extractOne(i){
    const raw = this.pages[i].raw;
    if (this.kind === 'rar') {
      let got = null;
      await rar.extract(this.file, [raw], (_n, buf) => { got = buf; }, 'fg');
      if (!got) throw new Error('쪽을 꺼내지 못했습니다');
      return got;
    }
    return sz.extractOne(this.file, raw);
  }
  close(){
    super.close();
    const s = this.stream; this.stream = null;
    if (s) { s.cancel && s.cancel(); s.kill && s.kill(); }
  }
}

class SevenZipBook extends StreamBook {}

async function openBook(file){
  const st = await fs.stat(file);
  if (st.isDirectory()) { const b = new FolderBook(file, 'folder'); await b.open(); return b; }
  const kind = await sniff(file);
  if (!kind) throw new Error('지원하지 않는 파일입니다');
  if (kind === 'pdf') return { kind: 'pdf', file, name: path.basename(file) };
  let b;
  if (kind === 'zip') {
    b = new ZipBook(file, 'zip');
    if (await b.open()) return b;
    b.close();
    b = new SevenZipBook(file, '7z');
  } else if (kind === 'rar') b = new StreamBook(file, 'rar');
  else b = new SevenZipBook(file, kind);
  await b.open();
  return b;
}

// ---- 표지(첫 쪽) — 미리보기·썸네일용. 그 한 장만 읽는다 ----
async function cover(file){
  const st = await fs.stat(file);
  if (st.isDirectory()) {
    const names = (await fs.readdir(file)).filter(isImageName).sort(naturalCompare);
    if (!names.length) return { pages: 0 };             // 그림이 없는 폴더: 표지 없음 (폴더 아이콘 그대로)
    const data = await fs.readFile(path.join(file, names[0]));
    return { data, mime: mimeOf(names[0], data), pages: names.length };
  }
  if (isImageName(path.basename(file))) { const data = await fs.readFile(file); return { data, mime: mimeOf(file, data), pages: 0 }; }
  const kind = await sniff(file);
  if (kind === 'pdf') return { pdf: true };
  if (kind === 'zip') {
    const zip = await ZipArchive.open(file);
    try {
      const pages = sortPages(zip.entries);
      if (!pages.length) return { pages: 0 };
      if (zip.supports(pages[0])) { const data = await zip.read(pages[0]); return { data, mime: mimeOf(pages[0].name, data), pages: pages.length }; }
    } finally { await zip.close(); }
  }
  if (!kind) return null;
  const { entries } = await cachedList(file, kind === 'rar' ? 'rar' : '7z');
  const pages = sortPages(entries);
  if (!pages.length) return { pages: 0 };
  let data = null;
  if (kind === 'rar') await rar.extract(file, [pages[0].raw], (_n, b) => { data = b; }, 'fg');
  else data = await sz.extractOne(file, pages[0].raw);
  if (!data) return null;
  return { data, mime: mimeOf(pages[0].name, data), pages: pages.length };
}

module.exports = { openBook, cover, sniff, COMIC_EXT, isImageName, BUDGET };
