// 화면 글자 번역. 원문(한국어)을 그대로 열쇠로 쓴다: t('원문', { n: 3 }) — 없으면 원문을 그대로 보인다.
// 번역은 locales-src/<언어>.tsv 에서 scripts/build-locales.js 가 만든 i18n-data.js 에 들어 있다.
import DATA from './i18n-data.js';

export const LANGS = [
  ['ko', '한국어'], ['en', 'English'], ['ja', '日本語'], ['zh-CN', '简体中文'], ['zh-TW', '繁體中文'],
  ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['pt', 'Português'], ['ru', 'Русский'],
  ['vi', 'Tiếng Việt'], ['id', 'Bahasa Indonesia'],
];
let map = null;
export let lang = 'ko';

export function setLang(l){
  lang = LANGS.some(x => x[0] === l) ? l : 'en';
  map = null;
  const arr = DATA.langs[lang];
  if (arr) { map = new Map(); DATA.keys.forEach((k, i) => { if (arr[i]) map.set(k, arr[i]); }); }
  document.documentElement.lang = lang;
}

export function t(s, v){
  let r = (map && map.get(s)) || s;
  if (v) r = r.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
  return r;
}

// 운영체제 언어에서 짐작 (처음 켤 때 고르는 창의 기본 선택)
export function guessLang(){
  for (const x of navigator.languages || [navigator.language || 'en']) {
    const lo = String(x).toLowerCase();
    if (lo.startsWith('zh')) return /tw|hk|mo|hant/.test(lo) ? 'zh-TW' : 'zh-CN';
    const b = lo.split('-')[0];
    if (LANGS.some(l => l[0] === b)) return b;
  }
  return 'en';
}

// HTML에 적힌 글자(글 조각과 title·placeholder·aria-label)를 바꾼다. 켤 때 한 번.
export function applyDom(root){
  if (!map) return;
  const w = document.createTreeWalker(root.body || root, NodeFilter.SHOW_TEXT);
  const nodes = []; while (w.nextNode()) nodes.push(w.currentNode);
  for (const n of nodes) {
    if (n.parentNode?.closest?.('script,style')) continue;
    const k = n.nodeValue.trim(); if (!k) continue;
    const v = map.get(k); if (v) n.nodeValue = n.nodeValue.replace(k, v);
  }
  for (const el of (root.body || root).querySelectorAll('[title],[placeholder],[aria-label]')) {
    for (const a of ['title', 'placeholder', 'aria-label']) {
      const k = el.getAttribute(a); const v = k && map.get(k.trim()); if (v) el.setAttribute(a, v);
    }
  }
  const tv = map.get(document.title); if (tv) document.title = tv;
}
