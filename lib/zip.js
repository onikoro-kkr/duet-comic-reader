// ZIP/CBZ 리더 — 압축을 풀지 않고 필요한 그림만 읽는다.
// 파일 끝의 목차(central directory)만 읽어 쪽 목록을 만들고, 각 그림은 그 위치만 골라 읽는다.
// 그래서 수백 MB짜리 파일도 표지 한 장은 몇백 KB만 읽으면 나온다.
const fs = require('fs/promises');
const zlib = require('zlib');
const { promisify } = require('util');
const { decodeName } = require('./common');
const inflateRaw = promisify(zlib.inflateRaw);

const SIG_EOCD = 0x06054b50, SIG_EOCD64 = 0x06064b50, SIG_LOC64 = 0x07064b50, SIG_CEN = 0x02014b50, SIG_LOC = 0x04034b50;

class UnsupportedZip extends Error {}

async function readAt(fh, pos, len){
  const buf = Buffer.allocUnsafe(len);
  let got = 0;
  while (got < len) {
    const { bytesRead } = await fh.read(buf, got, len - got, pos + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return got === len ? buf : buf.subarray(0, got);
}

const u64 = (buf, off) => Number(buf.readBigUInt64LE(off));

class ZipArchive {
  static async open(file){
    const fh = await fs.open(file, 'r');
    try {
      const z = new ZipArchive(fh, file);
      await z._readDirectory();
      return z;
    } catch (e) { await fh.close().catch(() => {}); throw e; }
  }

  constructor(fh, file){ this.fh = fh; this.file = file; this.entries = []; }

  async _readDirectory(){
    const { size } = await this.fh.stat();
    this.size = size;
    // 끝부분(주석 최대 64KB 포함)에서 목차 끝 표시를 찾는다
    const tailLen = Math.min(size, 65557 + 20);
    const tail = await readAt(this.fh, size - tailLen, tailLen);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === SIG_EOCD) { e = i; break; }
    if (e < 0) throw new Error('ZIP 파일이 아니거나 손상되었습니다');
    let count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    // ZIP64 (4GB 넘는 파일·65535개 넘는 항목)
    if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
      const l = e - 20;
      if (l >= 0 && tail.readUInt32LE(l) === SIG_LOC64) {
        const eocd64Off = u64(tail, l + 8);
        const r = await readAt(this.fh, eocd64Off, 56);
        if (r.readUInt32LE(0) === SIG_EOCD64) { count = u64(r, 32); cdSize = u64(r, 40); cdOff = u64(r, 48); }
      }
    }
    // 앞에 다른 데이터가 붙은 ZIP(자동 압축 풀림 등) 보정
    const eocdPos = size - tailLen + e;
    const shift = eocdPos - cdSize - cdOff;
    const fix = shift > 0 && cdOff + cdSize <= eocdPos ? shift : 0;
    const cd = await readAt(this.fh, cdOff + fix, cdSize);
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== SIG_CEN) break;
      const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10);
      let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
      let offset = cd.readUInt32LE(p + 42);
      const nameBytes = cd.subarray(p + 46, p + 46 + nameLen);
      let name = null;
      // 확장 필드: ZIP64 크기, 유니코드 경로(0x7075)
      let x = p + 46 + nameLen; const xEnd = x + extraLen;
      while (x + 4 <= xEnd) {
        const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2); let q = x + 4;
        if (id === 0x0001) {
          if (usize === 0xffffffff) { usize = u64(cd, q); q += 8; }
          if (csize === 0xffffffff) { csize = u64(cd, q); q += 8; }
          if (offset === 0xffffffff) { offset = u64(cd, q); q += 8; }
        } else if (id === 0x7075 && len > 5) {
          try { name = new TextDecoder('utf-8', { fatal: true }).decode(cd.subarray(x + 9, x + 4 + len)); } catch {}
        }
        x += 4 + len;
      }
      if (name == null) name = decodeName(nameBytes, (flags & 0x800) !== 0);
      name = name.replace(/\\/g, '/');
      if (!name.endsWith('/')) this.entries.push({ name, method, flags, csize, usize, offset: offset + fix, nameLen });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  // 그림 한 장의 압축된 원본 바이트 (로컬 헤더 + 데이터를 한 번에 읽는다)
  async readRaw(entry){
    const guess = 30 + entry.nameLen + 64;
    let buf = await readAt(this.fh, entry.offset, guess + entry.csize);
    if (buf.length < 30 || buf.readUInt32LE(0) !== SIG_LOC) throw new Error('ZIP 항목이 손상되었습니다: ' + entry.name);
    const start = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
    if (start + entry.csize > buf.length) buf = await readAt(this.fh, entry.offset, start + entry.csize);
    return buf.subarray(start, start + entry.csize);
  }

  // 파일 안에 붙어 있는 여러 장을 한 번에 읽는다 (HDD 탐색 횟수 줄이기). → [압축된 데이터...]
  async readSpan(list){
    const first = list[0], last = list[list.length - 1];
    const end = last.offset + 30 + last.nameLen + 64 + last.csize;
    const buf = await readAt(this.fh, first.offset, end - first.offset);
    return Promise.all(list.map(async e => {
      const o = e.offset - first.offset;
      if (o + 30 > buf.length || buf.readUInt32LE(o) !== SIG_LOC) return this.readRaw(e);
      const start = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28);
      if (start + e.csize > buf.length) return this.readRaw(e);
      return buf.subarray(start, start + e.csize);
    }));
  }

  async decode(entry, raw){
    if (entry.method === 0) return raw;
    if (entry.method === 8) return inflateRaw(raw);
    throw new UnsupportedZip('지원하지 않는 압축 방식: ' + entry.method);
  }

  async read(entry){
    if (entry.flags & 1) throw new UnsupportedZip('암호가 걸린 ZIP은 열 수 없습니다');
    return this.decode(entry, await this.readRaw(entry));
  }

  // 이 ZIP을 직접 읽을 수 있는지 (Deflate64·암호 등은 7-Zip으로 넘긴다)
  supports(entry){ return !(entry.flags & 1) && (entry.method === 0 || entry.method === 8); }

  async close(){ await this.fh.close().catch(() => {}); }
}

module.exports = { ZipArchive, UnsupportedZip, readAt };
