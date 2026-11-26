# PDF 도구 — 작업 인수인계서 (기준: 1.0.10, 2026-11-26)

> 1.0.9 인수인계서를 이어받아 갱신한 문서입니다. 바뀐 곳 위주로 적고, 나머지(서식 분류 세부, 1.0.6~1.0.9 이력)는 1.0.9 문서와 같습니다.

## 1. 프로젝트 한눈에 보기
- **프로젝트명:** PDF 도구 (PDF도구.exe). 기능: 이미지 변환, 서식 분류, 암호 설정·변경·**해제**(1.0.10에서 해제 추가).
- **기술:** Electron 33.4.11, electron-builder 25 **portable** 대상(겉은 NSIS, 안에 `$PLUGINSDIR/app-64.7z`).
  - 소스: `resources/app.asar` 안의 `package.json`, `src/index.html`(약 15.6MB 단일 파일), `src/main.js`, `src/preload.js`, `src/icon.png`.
- **정정:** 1.0.9 문서에 "암호 설정·해제·변경"이라 적혀 있었지만 실제 1.0.9 소스에는 **해제가 없었습니다**(설정·변경만). 1.0.10에서 실제로 추가했습니다.
- **주의:** `D:\AI 프로젝트\PDF암호설정\PDF_도구.html`은 **구버전**(권한 설정 있음, 원본 덮어쓰기 없음)이므로 기준으로 쓰지 않습니다. 이 저장소의 `pdf-tool/app`이 최신 소스입니다.

## 2. 이번(1.0.10) 추가 요구사항
- 암호 창에 **암호 해제** 기능 추가. 현재 암호를 아는 파일만 처리(모르는 암호를 푸는 기능 아님).

## 3. 1.0.10 반영 내용
| 항목 | 내용 |
|---|---|
| UI | 암호 창 맨 위에 「작업: ○ 암호 설정·변경 ○ 암호 해제」 라디오. 해제 선택 시 새 암호/확인 칸 숨김, 현재 암호 칸 표시, 버튼 「암호 해제」 |
| PDF 해제 | 현재 암호로 pdf-lib(내장 패치판) `load({password})` → `encrypt` 없이 `save` |
| ZIP 해제 | `zipRepack(raw, 현재암호, "", mode)` — 새 암호가 비면 암호 없이 다시 묶도록 zipRepack 수정(폴더 구조·수정 날짜·한글 파일명 유지) |
| 파일명 | 기본 `원본이름_암호해제.pdf/.zip`. 여러 파일·꼬리말·원본 덮어쓰기·저장 폴더 지정은 기존 그대로 |
| 검증 | 현재 암호 미입력 차단, 암호 없는 파일은 "암호가 걸려 있지 않음"으로 건너뜀, 틀린 암호는 "현재 암호가 맞지 않음" |
| 메시지 | 해제 완료 시 "암호를 해제한 파일을 저장했습니다"(암호 분실 경고 문구는 해제 때 표시 안 함) |
| 초기화 | 「초기화」 누르면 모드도 설정·변경으로 되돌림 |
| 버그 수정 | 원본 덮어쓰기로 해제한 뒤 상태가 '암호 있음'으로 남던 문제 → `it.enc=!remove` |
| 버전 | package.json 1.0.10, 하단 「버전 1.0.10 · 최종 수정 2026-11-26」, 내부·외부 exe 파일 버전 1,0,10,0 |

- **수정 범위:** index.html 하단 버전 줄, 암호 팝업 HTML, 암호 JS 블록만. 서식 분류 코드·BUILTIN_FORMS·판정 기준값은 원본과 **바이트 단위로 동일**(diff 확인).

## 4. 테스트 결과 (헤드리스 Chrome)
- 브라우저 경로 33/33 통과 (`pdf-tool/tests/run_e2e.py`): 단일·다중 PDF 해제(쪽수 보존), ZIP 해제, 틀린 암호·미입력·무암호 차단, 기존 설정·변경 회귀, 4자 미만 차단, JS 오류 없음.
- exe 경로(window.native 모의) 18/18 통과 (`pdf-tool/tests/run_native.py`): 원본 옆 저장, 같은 이름 덮어쓰기 확인, **원본 덮어쓰기 해제**, 덮어쓴 뒤 같은 파일 재암호화, ZIP 해제, 변경 회귀.
- **미실시:** 27종 서식 회귀(테스트용 실제 스캔이 남아 있지 않음 — 대신 분류 코드 무변경을 diff로 확인), Windows에서 exe 실제 실행.

## 5. 파일 및 배포
- **최신 배포본:** `D:\AI 프로젝트\PDF암호설정\PDF도구_1.0.10.zip` (안에 `PDF도구.exe`).
- 저장소에는 exe/zip을 넣지 않습니다(74MB). 배포본은 GitHub Releases에 올립니다.

### 재빌드 절차 (prepackaged 방식)
1. 기존 exe에서 Electron 런타임 폴더 확보: `7z x PDF도구.exe` → `$PLUGINSDIR/app-64.7z` → `7z x app-64.7z -oappdir`
2. 소스는 이 저장소 `pdf-tool/app` 사용 (또는 `npx @electron/asar extract appdir/resources/app.asar app_src`)
3. 버전: `pdf-tool/app/package.json`, index.html 하단 문구, `pdf-tool/build/package.json` 변경
4. 내부 exe 버전: `node pdf-tool/build/setver.mjs "appdir/PDF 도구.exe" 1.0.x` (아이콘 7종 유지)
5. `npx @electron/asar pack pdf-tool/app appdir/resources/app.asar`
6. `cd pdf-tool/build && npm i && npx electron-builder --win portable --x64 --prepackaged ../../appdir` → `dist/PDF도구.exe`
   - `icon.ico`는 이전 exe의 아이콘(16~256px 7종)을 `geticon.mjs`로 추출한 것
7. 검증: 결과 exe에서 asar를 다시 꺼내 index.html이 소스와 같은지 `cmp`, `node readver.mjs dist/PDF도구.exe`로 버전 확인 → zip

## 6. 유지해야 할 사항 (1.0.9와 동일 + 추가)
- 기존 기능·27종 서식·사용자 서식·저장 상태 유지(마이그레이션 방식).
- 암호: 4자 이상, 권한 설정 UI 없음, 원본 덮어쓰기·이름 바꿔 저장·암호 보이기(기본 선택)·초기화·1단계 PDF 사용 유지. **해제는 현재 암호를 아는 파일만.**
- 버전 올릴 때 package.json, 하단 문구, 내부·외부 exe 파일 버전을 함께 변경. 결과는 zip.

## 7. 기타 기록
- `pdf_password/`는 별도 소형 도구(PDFPassword.exe, Python+tkinter)의 소스입니다. 이번에 해제 탭을 추가했습니다. PDF 도구 본체와는 무관합니다.

## 8. 향후 작업 (제안 단계, 미확정)
- Windows에서 1.0.10 실행 확인(특히 해제·원본 덮어쓰기).
- 1.0.9 문서의 제안(분류 속도, 다른 은행 통장·임대차 표본, '확인 필요' 줄이기) 그대로 유효.
