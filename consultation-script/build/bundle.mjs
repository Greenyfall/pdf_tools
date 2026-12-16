// consultation-script 오프라인 단일 HTML 조립 스크립트
// pdf-tool의 오프라인 라이브러리(PDF.js, Tesseract.js, kor.traineddata, BUILTIN_FORMS)와
// consultation-script/src/* 모듈을 합쳐 consultation-script/app/src/index.html을 생성한다.
// 사용법: node consultation-script/build/bundle.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(TOOL_ROOT, "..");
const PDF_TOOL_HTML = path.join(REPO_ROOT, "pdf-tool", "app", "src", "index.html");
const SRC_DIR = path.join(TOOL_ROOT, "src");
const OUT_HTML = path.join(TOOL_ROOT, "app", "src", "index.html");

const NEEDED_CONSTS = [
  "PDFJS_B64",
  "WORKER_B64",
  "ZIPJS_B64",
  "TESS_B64",
  "TESSWORKER_B64",
  "TESSCORE_B64",
  "KOR_B64",
  "BUILTIN_FORMS",
];

function extractEmbeddedLibs(htmlPath) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const lines = html.split(/\r?\n/);
  const found = {};
  for (const line of lines) {
    for (const name of NEEDED_CONSTS) {
      if (found[name]) continue;
      if (line.startsWith(`const ${name}=`)) {
        found[name] = line;
      }
    }
  }
  const missing = NEEDED_CONSTS.filter((k) => !found[k]);
  if (missing.length) {
    throw new Error(`pdf-tool/app/src/index.html에서 다음 내장 리소스를 찾지 못했습니다: ${missing.join(", ")}`);
  }
  const expose = NEEDED_CONSTS.map((k) => `window.${k}=${k};`).join("");
  return NEEDED_CONSTS.map((k) => found[k]).join("\n") + "\n" + expose;
}

function escapeScriptClose(js) {
  return js.replace(/<\/script/gi, "<\\/script");
}

function main() {
  const t0 = Date.now();
  const embeddedLibs = extractEmbeddedLibs(PDF_TOOL_HTML);
  const template = fs.readFileSync(path.join(SRC_DIR, "template.html"), "utf8");
  const css = fs.readFileSync(path.join(SRC_DIR, "styles.css"), "utf8");

  const jsFiles = [
    "classifier.js",
    "ocr-engine.js",
    "form-parsers.js",
    "script-generator.js",
    "app.js",
  ];
  const combinedJs = jsFiles
    .map((f) => {
      const content = fs.readFileSync(path.join(SRC_DIR, f), "utf8");
      return `/* ==================== ${f} ==================== */\n${escapeScriptClose(content)}`;
    })
    .join("\n\n");

  let out = template;
  out = out.replace("/*__STYLES__*/", () => css);
  out = out.replace("/*__EMBEDDED_LIBS__*/", () => embeddedLibs);
  out = out.replace("/*__APP_SCRIPTS__*/", () => combinedJs);

  fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true });
  fs.writeFileSync(OUT_HTML, out, "utf8");
  const mb = (fs.statSync(OUT_HTML).size / 1024 / 1024).toFixed(2);
  console.log(`번들 완료: ${OUT_HTML} (${mb} MB, ${Date.now() - t0} ms)`);
}

main();
