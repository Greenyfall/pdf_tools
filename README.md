# pdf_tools

행정망(오프라인) Windows PC에서 쓰는 PDF 업무 도구 모음입니다.

## PDF 도구 (`pdf-tool/`) — 현재 1.0.16
PDF 미리보기, PDF 병합(순서·쪽 지정·암호 PDF), 이미지→PDF 변환, 스캔 PDF 이미지 변환, 서식 분류(31종 사전 계산·캐시), PDF·ZIP 암호 설정·변경·해제(한글 PDF/A 지원)를 한 프로그램에서 제공합니다. Electron **NSIS 설치형(권장)**과 **포터블 exe**로 배포합니다.

| 폴더 | 내용 |
|---|---|
| `pdf-tool/app` | 앱 소스 (`app.asar` 안의 내용): `src/index.html`(184KB), `src/libs/`(PDF.js·PDF-Lib·zip.js·Tesseract·내장 서식 8개 파일 지연 로드), `src/main.js`, `src/preload.js`, `src/icon.png` |
| `pdf-tool/build` | 빌드 설정(electron-builder 25 nsis + portable), 아이콘, 서식 사전 계산(`precompute_refs.mjs`), exe 버전 기록 도구(`setver.mjs`, `readver.mjs`, `geticon.mjs`) |
| `pdf-tool/forms-src` | 내장 서식 31종 기준 PDF 및 `manifest.json` |
| `pdf-tool/tests` | 헤드리스 Chrome 테스트 (`test_img2pdf.mjs`: 이미지→PDF, `test_ref_cache.mjs`: 서식 캐시·분류 정확도, `run_e2e.py`, `run_native.py`, `run_merge.py`) |
| `docs` | 작업 인수인계서 (`1.0.9` ~ `1.0.16`) |

최근 변경사항과 빌드 방법은 `docs/인수인계_PDF도구_1.0.16.md`를 보세요. 배포용 exe/zip은 저장소에 넣지 않고 [GitHub Releases](https://github.com/Greenyfall/pdf_tools/releases)에 올립니다.

## 상담내용 자동스크립트 제작기 (`consultation-script/`) — 1.1.1
`pdf-tool`의 서식 자동 분류를 기반으로 사회보장급여 신청서(1쪽 신청인·가족사항 OCR, 2쪽 체크내용 기반 맞춤형급여신청·기초연금·장애인연금 등 구분)와 임대차계약서(보증금·월세·계약기간)를 자동 분석해 초기상담 스크립트를 생성하는 별도 오프라인 도구입니다. 자세한 내용은 `consultation-script/README.md`를 보세요.

## PDF 암호 도구 (`pdf_password/`)
PDF 암호 설정·해제 단독 프로그램(Python + tkinter + pypdf). `build_exe.bat`로 PyInstaller exe를 만듭니다.

---
## 라이선스
- 본 프로젝트의 소스코드는 [MIT License](LICENSE)를 따릅니다.
- 내장된 오픈소스 라이브러리(PDF.js, @cantoo/pdf-lib, @zip.js/zip.js, Tesseract.js 등)의 저작권 및 라이선스 고지는 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)를 참고하세요.

제작: 푸른가을