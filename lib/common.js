// 공통: 이미지 판별, 자연 정렬, 파일 이름 디코딩
const IMAGE_EXT = /\.(jpe?g|jfif|png|gif|webp|avif|bmp)$/i;
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp' };

// 맥 압축 찌꺼기·숨김 파일 제외
const isJunk = name => /(^|\/)(__MACOSX|\.[^/]*)(\/|$)/.test(name) || /(^|\/)thumbs\.db$/i.test(name);
const isImageName = name => IMAGE_EXT.test(name) && !isJunk(name.replace(/\\/g, '/'));

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
// 폴더 단위로 나눠 비교 (01/10.jpg 가 01/9.jpg 뒤에, 폴더 01 이 폴더 02 앞에)
function naturalCompare(a, b){
  const pa = a.replace(/\\/g, '/').split('/'), pb = b.replace(/\\/g, '/').split('/');
  const n = Math.min(pa.length, pb.length);
  for (let i = 0; i < n - 1; i++) { const c = collator.compare(pa[i], pb[i]); if (c) return c; }
  if (pa.length !== pb.length) return pa.length - pb.length; // 상위 폴더의 그림이 먼저
  return collator.compare(pa[n - 1], pb[n - 1]) || (a < b ? -1 : a > b ? 1 : 0);
}

function mimeOf(name, bytes){
  if (bytes && bytes.length >= 12) {
    const b = bytes;
    if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
    if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
    if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
    if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
    if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
    if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'image/avif';
  }
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return (m && MIME[m[1].toLowerCase()]) || 'application/octet-stream';
}

// 압축 파일 안 이름: UTF-8이 아니면 한국어(CP949) → 일본어(Shift_JIS) 순으로 시도
const decoders = [];
for (const enc of ['utf-8', 'euc-kr', 'shift_jis']) { try { decoders.push(new TextDecoder(enc, { fatal: true })); } catch {} }
const latin1 = new TextDecoder('latin1');
function decodeName(bytes, utf8Flag){
  if (utf8Flag) { try { return decoders[0].decode(bytes); } catch {} }
  for (const d of decoders) { try { return d.decode(bytes); } catch {} }
  return latin1.decode(bytes);
}

// 비동기 작업을 한 번에 하나씩 (느린 HDD는 동시에 여러 곳을 읽으면 오히려 느려진다)
function serialQueue(){
  let tail = Promise.resolve();
  return fn => { const p = tail.then(fn, fn); tail = p.catch(() => {}); return p; };
}

module.exports = { IMAGE_EXT, isImageName, isJunk, naturalCompare, mimeOf, decodeName, serialQueue };
