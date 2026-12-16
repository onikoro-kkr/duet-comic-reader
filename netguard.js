// ---- 외부 접속 차단 — Duet 세 프로그램 공통 ----
// 이 프로그램이 인터넷에 나가는 길은 아래 목록뿐이다. 그 밖의 주소는 프로그램 안의 어떤 코드
// (화면, 내장 라이브러리, 메인 프로세스의 net.fetch 포함)가 요청해도 나가기 전에 막는다.
//  - 업데이트 확인·받기: GitHub Releases (보내는 것은 ‘지금 버전’뿐, 어떤 파일을 열었는지는 보내지 않는다)
//  - 프로그램별로 더 허용하는 곳 (extra): 만화 번역기의 모델 받기(Hugging Face) 등
//  - 사용자가 AI 번역을 눌렀을 때 그 요청을 보내는 AI 주소 (allowOnce 로 그때그때 연다)
// 파일·화면 안의 주소(file:, book:, data:, blob:, devtools: 등)는 인터넷이 아니므로 상관없다.
// 맞춤법 사전처럼 Chromium 이 스스로 받으려는 것도 끈다.
const { app, session } = require('electron');

const UPDATE_HOSTS = ['github.com', 'api.github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'github-releases.githubusercontent.com'];

module.exports = function netGuard({ extra = [], log = false } = {}){
  const fixed = [...UPDATE_HOSTS, ...extra];
  const once = new Map();                // host → 남은 허용 시간(ms 시각). AI 요청을 보낼 때 잠깐 연다
  const match = (host, rule) => rule.startsWith('*.') ? host === rule.slice(2) || host.endsWith(rule.slice(1)) : host === rule;
  const allowed = host => fixed.some(r => match(host, r)) || (once.get(host) || 0) > Date.now();
  const blocked = [];

  function install(ses){
    ses.setSpellCheckerEnabled?.(false);                    // 맞춤법 사전을 Google 서버에서 받지 않는다
    ses.setSpellCheckerDictionaryDownloadURL?.('https://0.0.0.0/');
    ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => {
      let host = '';
      try { host = new URL(d.url).hostname.toLowerCase(); } catch {}
      const ok = !!host && allowed(host);
      if (!ok) { blocked.push(host); if (blocked.length > 50) blocked.shift(); if (log) console.warn('[netguard] blocked', host); }
      cb({ cancel: !ok });
    });
  }
  app.whenReady().then(() => install(session.defaultSession));
  app.on('session-created', s => { if (s !== session.defaultSession) install(s); });
  // 렌더러(화면)에서 직접 바깥으로 나가는 창·이동도 막는다 (링크는 사용자의 브라우저로 연다)
  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-navigate', (ev, url) => { if (/^https?:/i.test(url)) ev.preventDefault(); });
  });

  return {
    // AI 번역 요청처럼 사용자가 직접 시킨 요청: 그 주소를 잠깐(2분) 연다. 응답을 다 받을 때까지 이어서 연다
    allowOnce(url, ms = 120000){
      try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) return false; once.set(u.hostname.toLowerCase(), Date.now() + ms); return true; } catch { return false; }
    },
    isAllowed: url => { try { return allowed(new URL(url).hostname.toLowerCase()); } catch { return false; } },
    blocked: () => blocked.slice(),
  };
};
