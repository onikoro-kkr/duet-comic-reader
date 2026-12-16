// PDF — pdf.js가 필요한 부분만 디스크에서 읽어 오게 한다 (전체 파일을 읽지 않음)
const native = window.native;
let pdfjsP = null;
const vendor = p => new URL('vendor/pdfjs/' + p, location.href).href;
function loadPdfjs(){
  return pdfjsP ||= import('./vendor/pdfjs/pdf.min.mjs').then(m => { m.GlobalWorkerOptions.workerSrc = vendor('pdf.worker.min.mjs'); return m; })
    .catch(e => { pdfjsP = null; throw e; });
}

// thumb: true 면 표지만 필요 → 뒤에서 나머지를 읽어 오지 않는다
export async function openPdf(file, size, { thumb = false } = {}){
  const pdfjs = await loadPdfjs();
  const transport = new pdfjs.PDFDataRangeTransport(size, null);
  transport.requestDataRange = (begin, end) => {
    native.pdfRead(file, begin, end).then(d => transport.onDataRange(begin, d), () => {});
  };
  const task = pdfjs.getDocument({
    range: transport, length: size,
    rangeChunkSize: thumb ? 256 * 1024 : 1024 * 1024,
    disableAutoFetch: thumb, disableStream: true,
    cMapUrl: vendor('cmaps/'), cMapPacked: true, standardFontDataUrl: vendor('standard_fonts/'),
    isEvalSupported: false,
  });
  const doc = await task.promise;
  doc._task = task;
  return doc;
}

export function closePdf(doc){
  try { (doc._task || doc.loadingTask || doc).destroy(); } catch {}
}

// 한 쪽을 그려 그림(blob)으로. box: 화면에서 차지할 최대 크기(px)
export async function renderPage(doc, i, box, type = 'image/jpeg', quality = 0.92){
  const page = await doc.getPage(i + 1);
  const vp1 = page.getViewport({ scale: 1 });
  let scale = Math.min(box.w / vp1.width, box.h / vp1.height);
  const maxPx = 16e6;
  if (vp1.width * vp1.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (vp1.width * vp1.height));
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
  page.cleanup();
  const blob = await new Promise(r => canvas.toBlob(r, type, quality));
  canvas.width = canvas.height = 0;
  return { blob, w: vp1.width, h: vp1.height };
}

export async function pageAspect(doc, i){
  const page = await doc.getPage(i + 1);
  const vp = page.getViewport({ scale: 1 });
  return vp.width / vp.height;
}
