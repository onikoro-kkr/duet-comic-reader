<p align="center">
  <img src="build/icon.png" alt="" width="96">
</p>

# Duet 만화 리더 (Duet Comic Reader)

**Nyan☆Signal Studio**에서 만든 만화 리더입니다. 압축을 풀지 않고 바로 보는 만화 리더입니다. 스튜디오의 다른 프로그램 [Duet 소설 번역](https://github.com/onikoro-kkr/duet-translator), [Duet 만화 번역](https://github.com/onikoro-kkr/duet-comic-translator)과는 **별개의 프로그램**입니다.

## 설치
[Releases](../../releases)에서 `DuetComicReader-Setup-x.y.z.exe`(설치판) 또는 `DuetComicReader-Portable-x.y.z.exe`(포터블)를 받아 실행하세요. 서명되지 않은 앱이라 Windows 경고가 뜨면 **추가 정보 → 실행**을 누르면 됩니다.

ZIP · CBZ · RAR · CBR · 7Z · CB7 · TAR · CBT · PDF, 그리고 그림만 든 폴더를 **압축을 풀지 않고 바로** 보는 Windows 만화 리더입니다.

## 쓰는 법
- **끌어다 놓기** — 만화 파일을 창(서재든 보는 중이든)에 놓으면 바로 열립니다. 폴더를 놓으면 그 폴더로 이동하고, 그림만 든 폴더면 바로 만화로 엽니다.
- **한 번 클릭 = 첫 페이지 미리보기** — 서재에서 파일을 누르면 오른쪽에 첫 페이지가 크게 나오고(쪽수·크기·읽은 위치 함께), 표지 보기(▦)에서는 모든 파일의 첫 페이지가 바둑판으로 보입니다.
- **더블클릭 · Enter · ‘읽기’** — 엽니다. 읽던 책은 마지막으로 본 쪽부터 이어집니다(‘처음부터’ 버튼도 있음).
- 마지막 쪽에서 한 번 더 넘기면 같은 폴더의 **다음 권**이 열립니다.

### 리더 단축키
| 키 | 동작 |
|---|---|
| ← → | 넘기기 (일본식이면 ←가 다음 쪽) |
| Space · PageDown / Shift+Space · PageUp | 다음 / 이전 |
| 마우스 휠, 화면 왼쪽·오른쪽 클릭 | 넘기기 (가운데 클릭 = 메뉴 보이기/숨기기, 오른쪽 클릭 = 이전) |
| Home / End | 처음 / 끝 |
| F · F11 · Enter · 가운데 더블클릭 | 전체 화면 |
| 1 / 2 | 한 쪽 / 두 쪽 보기 (두 쪽 보기에서 표지와 가로로 긴 쪽은 혼자) |
| R | 넘기는 방향 바꾸기 (일본식 ←, 한국식 →) — 책마다 기억 |
| W | 화면 맞춤 ↔ 너비 맞춤(세로 스크롤) |
| Esc · Backspace | 서재로 (전체 화면이면 먼저 전체 화면 끄기) |

서재: 방향키로 고르기, Enter 열기, Backspace 상위 폴더, Ctrl+F 이름 찾기, Ctrl+O 파일 열기.

## 느린 외장 HDD에서도 빠른 이유
- **표지(미리보기)는 그 한 장만 읽습니다.** ZIP은 파일 끝의 목차와 첫 그림만 읽어(6.5MB 파일에서 128KB, 4번 읽기), 몇 GB짜리 파일도 표지가 바로 나옵니다.
- **만든 표지는 디스크에 저장**해 두어, 다음부터는 외장 HDD를 전혀 읽지 않고 즉시 보여 줍니다.
- **책을 열면 지금 쪽을 먼저** 읽어 보여 주고, 뒤에서 **읽는 방향 그대로 순차 읽기**(파일 안에서 이어 붙은 쪽은 최대 8MB씩 한 번에)로 한 권 전체를 메모리에 올려 둡니다. HDD는 순차 읽기가 빠르고 여기저기 건너뛰는 읽기가 느리기 때문입니다. 그 뒤로 쪽 넘김은 디스크를 건드리지 않습니다. (메모리 예산: PC 메모리의 1/4, 최대 2GB — 넘으면 먼 쪽부터 버림)
- 화면에 붙이기 전에 다음 몇 쪽을 **미리 해독**해 두어 넘길 때 깜빡임이 없습니다.
- RAR는 별도 스레드에서, 7Z·TAR는 내장 7-Zip으로 **임시 폴더 없이 메모리로** 바로 꺼냅니다. PDF는 pdf.js가 필요한 부분만 요청해 읽습니다.
- 시험(느린 HDD 흉내: 읽을 때마다 12ms 탐색 + 초당 80MB): 120쪽짜리 책의 첫 쪽 약 50ms, 한 권 전체 미리 읽기 약 0.15초.

## 알아 둘 점
- 암호가 걸린 압축 파일은 열 수 없습니다.
- 확장자가 틀려도(예: 실제로는 ZIP인 .cbr) 내용을 보고 판별합니다.
- 압축 파일 안 이름이 한국어(CP949)·일본어(Shift_JIS)여도 순서대로 정렬합니다(1, 2, …, 10 순서).
- 설치판은 .cbz · .cbr · .cb7 · .cbt 파일을 더블클릭하면 이 리더로 열리게 등록합니다(.zip · .pdf는 다른 프로그램과 겹쳐서 등록하지 않음 — ‘연결 프로그램’에서 고를 수 있음).

## 개발
```bash
npm install
npm start      # pdf.js 복사 후 실행
npm test       # 압축 엔진 시험 (python3 + Pillow로 시험 파일을 만듦)
npm run dist   # Windows 설치판·포터블 exe (dist/)
```
화면 시험: `xvfb-run node test/e2e.js` (FX=시험 파일 폴더, 결과 화면은 test/out/).

배포: `package.json`의 `version`을 올리고 `v1.0.1` 같은 태그를 push하면 GitHub Actions가 시험 → 빌드 → Releases 공개까지 합니다. Actions 탭에서 **Release → Run workflow**를 눌러도 같은 일을 합니다(그 버전의 태그를 만들어 줌).

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/nyan-signal-studio-wide-white.svg">
    <img src="branding/nyan-signal-studio-wide.svg" alt="Nyan☆Signal Studio" width="360">
  </picture>
</p>
