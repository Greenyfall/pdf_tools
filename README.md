# pdf_tools

행정망(오프라인) Windows PC에서 쓰는 PDF 업무 도구 모음입니다.

## PDF 도구 (`pdf-tool/`) — 현재 1.0.13
PDF 미리보기, PDF 병합(순서·쪽 지정·암호 PDF), 스캔 PDF 이미지 변환, 서식 분류(쪽별로 서식과 대조해 서식 이름으로 저장), PDF·ZIP 암호 설정·변경·해제를 한 프로그램에서 제공합니다. Electron 포터블 exe로 배포합니다.

| 폴더 | 내용 |
|---|---|
| `pdf-tool/app` | 앱 소스 (`app.asar` 안의 내용): `src/index.html`(단일 파일, 라이브러리·기준 서식 내장), `src/main.js`, `src/preload.js`, `src/icon.png` |
| `pdf-tool/build` | 빌드 설정(electron-builder 25 portable), 아이콘, exe 버전 기록 도구(`setver.mjs`, `readver.mjs`, `geticon.mjs`) |
| `pdf-tool/tests` | 헤드리스 Chrome 테스트 (`run_e2e.py`: 브라우저 경로, `run_native.py`: exe 경로 모의), 테스트 파일 생성 `mk.mjs` · PDF 병합 테스트 `run_merge.py`(먼저 `mk_merge.py`) |
| `docs` | 작업 인수인계서 (1.0.9 ~ 1.0.13) |

빌드 방법은 `docs/인수인계_PDF도구_1.0.10.md` 5장과 `1.0.11.md` 4장 메모를 보세요. 배포용 exe/zip은 저장소에 넣지 않고 Releases에 올립니다.

## PDF 암호 도구 (`pdf_password/`)
PDF 암호 설정·해제 단독 프로그램(Python + tkinter + pypdf). `build_exe.bat`로 PyInstaller exe를 만듭니다.

---
제작: 푸른가을
