# PDF 도구 — 최근 변경사항 및 작업 인수인계서 (기준: 1.0.16, 2026-12-26)

> `docs/인수인계_PDF도구_1.0.13.md` 이후(`1.0.14` ~ `1.0.16`)의 모든 변경사항과 빌드·릴리즈·보안 점검 내역을 정리했습니다.

---

## 1. 버전별 주요 변경사항 요약

### v1.0.16 (2026-12-26) — 초기 실행 속도 대폭 개선 · NSIS 설치형 추가 · PDF/A 암호화 오류 수정
1. **한글(HWP) 저장 PDF/A 문서 암호 설정 실패 해결** (`85aebe5`)
   - **원인**: 한글(HWP)에서 PDF로 저장 시 포함되는 PDF/A 규격(`pdfaid` XMP 메타데이터) 때문에 내장 `PDFLib`의 `doc.encrypt()`가 `Cannot encrypt a PDF/A document` 오류를 발생시킴.
   - **해결**: `pdf-tool/app/src/index.html`의 암호 설정 로직에서 `PDF/A` 오류 발생 시 `doc.catalog.delete(PDFName.of("Metadata"))`로 PDF/A XMP 메타데이터를 제거한 뒤 암호화를 재시도하도록 수정 (일반 PDF는 기존과 동일).
2. **내장 라이브러리 파일 분리 (`pdf-tool/app/src/libs/`) 및 지연 로드** (`96796e2`)
   - `index.html`에 Base64/JSON으로 인라인되어 있던 9개 리소스(약 11.5MB)를 `pdf-tool/app/src/libs/` 8개 파일로 분리하여 **`index.html` 크기를 11.7MB → 184.1KB(98.4% 축소)**로 경량화.
   - 분리 파일: `pdf.min.js`, `pdf.worker.min.js`, `pdf-lib.min.js`, `zip.min.js`, `tesseract.min.js`, `tesseract-worker.js`, `kor.traineddata.js`, `builtin-forms.js`.
   - `main.js`·`preload.js`에 `readLib` IPC를 추가하여 Electron `file://` 환경에서도 Worker(`pdf.worker.min.js`, `tesseract-worker.js`)를 CORS 제약 없이 Blob URL로 즉시 로드.
   - 앱 시작 시 `loadPdfJs()`·`ensureRefs()` 동기 대기를 제거해 첫 화면 표시 시간(`readyMs`)을 **약 20ms**로 단축 (`PDF.js`는 200ms 뒤 백그라운드 프리로드, `PDF-Lib`·`zip.js`·`Tesseract OCR`·`내장 서식`은 기능 진입 시 지연 로드).
   - `consultation-script/build/bundle.mjs`도 `pdf-tool/app/src/libs/`에서 직접 복사하도록 호환성 반영.
3. **NSIS 설치형 빌드 타깃 추가** (`96796e2`)
   - 기존 `portable` 단일 exe는 실행 시마다 내부 7z 아카이브(~220MB+)를 `%TEMP%`에 압축 해제해 콜드 스타트가 느렸음.
   - `pdf-tool/build/package.json`에 `nsis` 타깃 추가 (`oneClick: false`, 설치 폴더 지정 가능, 바탕화면·시작 메뉴 바로가기 생성, 제거 시 사용자 서식·설정 보존).
   - 설치형(`PDF도구_설치_v1.0.16.exe`)과 포터블(`PDF도구.exe`) 두 가지 배포본을 함께 빌드.
4. **Public 저장소 전환 대비 개인정보·직인 정리** (`4b8d791`~`96796e2` 히스토리 정리)
   - `pdf-tool/forms-src/`의 스캔 기준 서식 3종(`28_가족관계증명서.pdf`, `29_혼인관계증명서.pdf`, `31_통장사본.pdf`)에 남아 있던 발급기관 직인·구청장명·기관 마크·은행 지점명(`미금역`)을 픽셀 레벨에서 완전 마스킹.
   - 전체 커밋 이력에서 원본 PDF blob을 마스킹본으로 교체하고, 커밋 작성자 이메일을 `Greenyfall@users.noreply.github.com`으로 통일.

### v1.0.15 (2026-12-16) — 「🖼 이미지→PDF」 기능 추가 (`c4da0c9`)
- 상단 헤더에 **「🖼 이미지→PDF」** 메뉴 추가 (`JPG`, `PNG`, `WebP`, `BMP`, `GIF` 지원).
- EXIF Orientation 자동 보정, 90° 회전, 미리보기, 순서 변경(▲▼·드래그·자연 숫자 이름순 정렬), 용지 크기(A4/Letter/이미지 크기 맞춤)·방향(자동/세로/가로)·여백 설정, 저장 파일명 자동/직접 입력 지원.
- `main.js`·`preload.js`에 `openImages` IPC 추가, E2E 테스트 `pdf-tool/tests/test_img2pdf.mjs` 추가.
- 별도 오프라인 도구 **`consultation-script` (상담내용 자동스크립트 제작기)** 추가 (이후 `d9be263`에서 `v1.1.1`로 라이브러리 분리 및 NSIS 설치형 빌드 적용).

### v1.0.14 (2026-12-14) — 서식 사전 계산·캐시 및 암호 팝업 UI 개선 (`4b8d791`)
- 내장 서식 31종 원본 PDF를 `pdf-tool/forms-src/`로 분리하고 사전 계산 스크립트(`pdf-tool/build/precompute_refs.mjs`) 추가.
- `BUILTIN_FORMS`를 사전 계산 특징값으로 교체하여 초기 서식 로딩 속도 대폭 개선.
- 사용자 추가·교체 서식 IndexedDB(`refCache`) 캐싱, 증분 갱신 및 미사용 캐시 자동 정리 구현.
- 암호 설정 팝업 「작업」 라디오 줄을 한 줄 버튼형 스타일로 개선.
- 회귀·캐시 검증 테스트 `pdf-tool/tests/test_ref_cache.mjs` 추가.

---

## 2. 검증 및 테스트 결과 (v1.0.16 기준)

| 테스트 / 검증 항목 | 결과 | 비고 |
|---|---|---|
| `node pdf-tool/tests/test_img2pdf.mjs` | **23/23 통과** | exe 경로(NATIVE 모의) + 브라우저 경로, JS 오류 0건 |
| `node pdf-tool/tests/test_ref_cache.mjs` | **14/15 통과** | 31종 47쪽 분류 100% 일치(`maxDiff=0`), `readyMs` 20~21ms, `file://` JS 오류 0건 (1건은 HEAD가 이미 사전 계산본이라 `orig=0ms`인 기준선 항목) |
| PDF/A(한글 저장 PDF) 암호 설정 E2E | **통과** | `pdfaid` XMP 포함 PDF/A-1b 샘플 암호화·복호화 검증 |
| `node consultation-script/build/bundle.mjs` | **통과** | `pdf-tool/app/src/libs/` 7개 파일 정상 복사 |
| 빌드·패키징 무결성 | **통과** | 설치형·포터블·내부 `PDF 도구.exe` 모두 버전 `1.0.16.0`, 아이콘 7종, `app.asar` SHA-256 일치(`FA41ACB6...`), ZIP 무결성(`7za t`) 통과 |

---

## 3. 배포 및 릴리즈 (GitHub Releases)

- **릴리즈 페이지**: https://github.com/Greenyfall/pdf_tools/releases/tag/pdf-tool-v1.0.16
- **태그**: `pdf-tool-v1.0.16` (`main` @ `96796e2`)
- **배포 파일**:
  - **설치형 (권장)**: `PDF도구_설치_v1.0.16.exe` (GitHub 에셋명 `PDF-Tool-Setup-v1.0.16.exe`, `77,922,085 bytes`)
  - **포터블**: `PDF도구.exe` (GitHub 에셋명 `PDF-Tool-Portable-v1.0.16.exe`, `77,701,480 bytes`)
  - 로컬 ZIP 배포본: `PDF도구_설치_v1.0.16.zip`, `PDF도구_1.0.16.zip`

---

## 4. 빌드 절차 요약 (prepackaged 방식)

1. 기존 `PDF도구.exe`에서 `7za.exe`로 unpacked 디렉터리 추출 (추출 후 `$PLUGINSDIR` 제거).
2. `pdf-tool/app`을 `asar.cmd pack`으로 패킹해 `<unpacked>\resources\app.asar` 교체 (`src/index.html`, `src/libs/*`, `src/main.js`, `src/preload.js` 포함).
3. `node pdf-tool/build/setver.mjs "<unpacked>\PDF 도구.exe" <버전>`으로 내부 실행 파일 버전 기록.
4. `pdf-tool/build`에서 `.\node_modules\.bin\electron-builder.cmd --win nsis portable --x64 --prepackaged "<unpacked>"` 실행.
5. `node pdf-tool/build/readver.mjs`로 내·외부 exe 버전·아이콘 7종 및 `app.asar` SHA-256 일치 확인.

---

## 5. [새 대화 시작용 인수인계 프롬프트]

```
"PDF 도구"(D:\AI 프로젝트\PDF 도구, 원격: https://github.com/Greenyfall/pdf_tools.git) 작업을 이어서 한다.
- 최신 상태: v1.0.16 (2026-12-26), main @ 96796e2, GitHub Release pdf-tool-v1.0.16 발행 완료.
- 구조: Electron 33.4.11, electron-builder 25 (nsis 설치형 + portable 병행).
  * 앱 소스: pdf-tool/app/src/index.html (184KB), main.js, preload.js, libs/ (8개 분리 라이브러리·지연 로드).
  * 기준 서식: pdf-tool/forms-src/ 31종 (스캔 서식 28·29·31 직인·지점명 마스킹 완료), 사전 계산: pdf-tool/build/precompute_refs.mjs.
  * 연계 프로젝트: consultation-script (v1.1.1, bundle.mjs가 pdf-tool/app/src/libs/를 참조).
- 환경 메모: Windows PowerShell 5.1에서는 npm.cmd/npx.cmd 사용, git 실행 시 -c 'safe.directory=*' 필요, GitHub 플러그인(gh.cmd) 연결 완료.
- 지킬 것: 버전 변경 시 pdf-tool/app/package.json, pdf-tool/build/package.json, index.html 하단 문구, 내부·외부 exe 파일 버전을 함께 갱신하고 test_img2pdf.mjs·test_ref_cache.mjs로 회귀 검증.
```
