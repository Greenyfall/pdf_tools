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
const PDF_TOOL_LIBS = path.join(REPO_ROOT, "pdf-tool", "app", "src", "libs");
const SRC_DIR = path.join(TOOL_ROOT, "src");
const OUT_HTML = path.join(TOOL_ROOT, "app", "src", "index.html");
const OUT_LIBS = path.join(TOOL_ROOT, "app", "src", "libs");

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
        const m = line.match(new RegExp(`^const ${name}=([\\s\\S]*);$`));
        found[name] = m ? m[1] : line;
      }
    }
  }
  const missing = NEEDED_CONSTS.filter((k) => !found[k]);
  if (missing.length) {
    throw new Error(`pdf-tool/app/src/index.html에서 다음 내장 리소스를 찾지 못했습니다: ${missing.join(", ")}`);
  }
  return found;
}

function unquoteJsonStr(expr) {
  return JSON.parse(expr);
}

function writeSeparatedLibs(found) {
  fs.mkdirSync(OUT_LIBS, { recursive: true });
  const decode = (k) => Buffer.from(unquoteJsonStr(found[k]), "base64");

  const files = [
    ["pdf.min.js", decode("PDFJS_B64")],
    ["pdf.worker.min.js", decode("WORKER_B64")],
    ["zip.min.js", decode("ZIPJS_B64")],
    ["tesseract.min.js", decode("TESS_B64")],
    [
      "tesseract-worker.js",
      Buffer.concat([
        decode("TESSCORE_B64"),
        Buffer.from("\n;self.TesseractCore=TesseractCore;\n", "utf8"),
        decode("TESSWORKER_B64"),
      ]),
    ],
    // file:// 환경에서도 CORS 없이 지연 로드할 수 있도록 JS 래퍼로 저장
    ["kor.traineddata.js", Buffer.from(`window.KOR_B64=${found.KOR_B64};\n`, "utf8")],
    ["builtin-forms.js", Buffer.from(`window.BUILTIN_FORMS=${found.BUILTIN_FORMS};\n`, "utf8")],
  ];

  let totalBytes = 0;
  for (const [name, buf] of files) {
    const outPath = path.join(OUT_LIBS, name);
    fs.writeFileSync(outPath, buf);
    totalBytes += buf.length;
  }
  return { count: files.length, totalMB: (totalBytes / 1024 / 1024).toFixed(2) };
}

function escapeScriptClose(js) {
  return js.replace(/<\/script/gi, "<\\/script");
}

const NEEDED_LIB_FILES = [
  "pdf.min.js",
  "pdf.worker.min.js",
  "zip.min.js",
  "tesseract.min.js",
  "tesseract-worker.js",
  "kor.traineddata.js",
  "builtin-forms.js",
];

function copyLibsFromPdfTool() {
  if (!NEEDED_LIB_FILES.every((f) => fs.existsSync(path.join(PDF_TOOL_LIBS, f)))) {
    return null;
  }
  fs.mkdirSync(OUT_LIBS, { recursive: true });
  let totalBytes = 0;
  for (const name of NEEDED_LIB_FILES) {
    const src = path.join(PDF_TOOL_LIBS, name);
    const dst = path.join(OUT_LIBS, name);
    fs.copyFileSync(src, dst);
    totalBytes += fs.statSync(dst).size;
  }
  return { count: NEEDED_LIB_FILES.length, totalMB: (totalBytes / 1024 / 1024).toFixed(2) };
}

function main() {
  const t0 = Date.now();
  const libInfo = copyLibsFromPdfTool() || writeSeparatedLibs(extractEmbeddedLibs(PDF_TOOL_HTML));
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
  out = out.replace("/*__APP_SCRIPTS__*/", () => combinedJs);

  fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true });
  fs.writeFileSync(OUT_HTML, out, "utf8");
  const kb = (fs.statSync(OUT_HTML).size / 1024).toFixed(1);
  console.log(`번들 완료: ${OUT_HTML} (${kb} KB) + libs ${libInfo.count}개 (${libInfo.totalMB} MB), ${Date.now() - t0} ms`);
}

main();
