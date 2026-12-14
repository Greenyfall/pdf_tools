// 내장 서식(pdf-tool/forms-src)의 특징값을 Headless Chrome으로 사전 계산해 index.html의 BUILTIN_FORMS를 갱신한다.
// 사용법: node pdf-tool/build/precompute_refs.mjs [--dry-run]
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const HTML_PATH = path.join(ROOT, "app", "src", "index.html");
const FORMS_DIR = path.join(ROOT, "forms-src");
const MANIFEST_PATH = path.join(FORMS_DIR, "manifest.json");
const DRY_RUN = process.argv.includes("--dry-run");

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("Chrome 또는 Edge 실행 파일을 찾을 수 없습니다. CHROME_PATH를 지정해 주세요.");
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const waiters = [];

    ws.onopen = () => {
      resolve({
        send(method, params = {}, sessionId) {
          const id = ++seq;
          const payload = { id, method, params };
          if (sessionId) payload.sessionId = sessionId;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej, method });
            ws.send(JSON.stringify(payload));
          });
        },
        waitEvent(method, timeoutMs = 60000) {
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((w) => w.fn === handler);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error(`CDP 이벤트 대기 시간 초과: ${method}`));
            }, timeoutMs);
            const handler = (msg) => {
              if (msg.method === method) {
                clearTimeout(timer);
                const i = waiters.findIndex((w) => w.fn === handler);
                if (i >= 0) waiters.splice(i, 1);
                res(msg);
              }
            };
            waiters.push({ fn: handler });
          });
        },
        close() {
          try { ws.close(); } catch {}
        },
      });
    };

    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(`${p.method}: ${msg.error.message}`));
        else p.res(msg.result);
      } else if (msg.method) {
        for (const w of waiters.slice()) w.fn(msg);
      }
    };

    ws.onerror = (e) => reject(new Error(`CDP WebSocket 오류: ${e.message || e}`));
  });
}

function launchBrowser(browserPath, userDataDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      browserPath,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--remote-debugging-port=0",
        `--user-data-dir=${userDataDir}`,
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    let stderr = "";
    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      reject(new Error(`브라우저 기동 시간 초과\n${stderr}`));
    }, 15000);

    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, wsUrl: m[1] });
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`브라우저가 예기치 않게 종료됨 (code ${code})\n${stderr}`));
    });
  });
}

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/index.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(HTML_PATH).pipe(res);
        return;
      }
      if (u.pathname.startsWith("/forms/")) {
        const name = path.basename(decodeURIComponent(u.pathname.slice(7)));
        const filePath = path.join(FORMS_DIR, name);
        if (filePath.startsWith(FORMS_DIR) && fs.existsSync(filePath)) {
          res.writeHead(200, { "Content-Type": "application/pdf" });
          fs.createReadStream(filePath).pipe(res);
          return;
        }
      }
      res.writeHead(404);
      res.end("Not found");
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      resolve({ srv, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function main() {
  const t0 = Date.now();
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const browserPath = findBrowser();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdftool-precompute-"));
  const { srv, baseUrl } = await startServer();
  let proc = null;
  let cdp = null;

  try {
    const launched = await launchBrowser(browserPath, userDataDir);
    proc = launched.proc;
    cdp = await createCdpClient(launched.wsUrl);

    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    const loadPromise = cdp.waitEvent("Page.loadEventFired", 60000);
    await cdp.send("Page.navigate", { url: `${baseUrl}/index.html` }, sessionId);
    await loadPromise;

    // window.__ready 대기
    const readyRes = await cdp.send(
      "Runtime.evaluate",
      {
        expression: `(async () => {
          const deadline = Date.now() + 60000;
          while (!window.__ready) {
            if (Date.now() > deadline) throw new Error("window.__ready timeout");
            await new Promise(r => setTimeout(r, 50));
          }
          return true;
        })()`,
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId
    );
    if (readyRes.exceptionDetails) {
      throw new Error("페이지 초기화 오류: " + JSON.stringify(readyRes.exceptionDetails));
    }

    const precomputed = [];
    let totalPages = 0;

    for (let i = 0; i < manifest.length; i++) {
      const entry = manifest[i];
      const expr = `(async () => {
        const roundArr = (arr, k) => arr.map(v => Math.round(v * k) / k);
        const compactBox = (b) => b ? {
          ink: b.ink.map(v => Math.round(v)),
          lin: b.lin.map(v => Math.round(v)),
          hp: roundArr(b.hp, 100),
          vp: roundArr(b.vp, 100),
          aspect: Math.round(b.aspect * 100000) / 100000
        } : null;
        const compactFeat = (f) => {
          if (!f) return null;
          const out = { ink: compactBox(f.ink), page: compactBox(f.page) };
          if (f.line) out.line = compactBox(f.line);
          if (f.angle != null) out.angle = Math.round(f.angle * 100) / 100;
          return out;
        };
        const r = await fetch(${JSON.stringify("/forms/" + encodeURIComponent(entry.file))});
        if (!r.ok) throw new Error("HTTP " + r.status);
        const bytes = new Uint8Array(await r.arrayBuffer());
        const doc = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
        const refs = [];
        for (let p = 1; p <= doc.numPages; p++) {
          const pg = await doc.getPage(p);
          const G = await renderGray(pg, FEAT_W);
          const feat = compactFeat(featuresFromGray(G));
          const text = await pageText(pg);
          refs.push({ page: p, feat, text });
        }
        const pages = doc.numPages;
        doc.destroy();
        return { pages, refs };
      })()`;

      const ev = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
      if (ev.exceptionDetails) {
        throw new Error(`[${entry.name}] 추출 실패: ${JSON.stringify(ev.exceptionDetails)}`);
      }
      const { pages, refs } = ev.result.value;
      totalPages += pages;

      const outItem = { name: entry.name, pages, refs };
      if (entry.flex !== undefined) outItem.flex = entry.flex;
      if (entry.kw !== undefined) outItem.kw = entry.kw;
      if (entry.kwMin !== undefined) outItem.kwMin = entry.kwMin;
      if (entry.kwFull !== undefined) outItem.kwFull = entry.kwFull;
      precomputed.push(outItem);
      console.log(`  [${String(i + 1).padStart(2, "0")}/${manifest.length}] ${entry.name} (${pages}쪽)`);
    }

    // HTML <script> 태그 안전 이스케이프
    const jsonStr = JSON.stringify(precomputed).replace(/<\//g, "<\\/");
    const jsonKB = (Buffer.byteLength(jsonStr, "utf8") / 1024).toFixed(1);
    console.log(`\n총 ${precomputed.length}종 ${totalPages}쪽 사전 계산 완료 (${jsonKB} KB, ${Date.now() - t0} ms)`);

    if (!DRY_RUN) {
      const html = fs.readFileSync(HTML_PATH, "utf8");
      const re = /^const BUILTIN_FORMS=\[.*?\];$/m;
      if (!re.test(html)) throw new Error("index.html에서 BUILTIN_FORMS 선언을 찾지 못했습니다.");
      const updated = html.replace(re, () => `const BUILTIN_FORMS=${jsonStr};`);
      fs.writeFileSync(HTML_PATH, updated, "utf8");
      const newSizeMB = (fs.statSync(HTML_PATH).size / 1024 / 1024).toFixed(2);
      console.log(`index.html 갱신 완료 (파일 크기: ${newSizeMB} MB)`);
    } else {
      console.log("--dry-run 모드: index.html을 수정하지 않았습니다.");
    }
  } finally {
    if (cdp) cdp.close();
    if (proc && proc.exitCode === null) {
      await new Promise((r) => {
        const t = setTimeout(r, 2000);
        proc.once("exit", () => { clearTimeout(t); r(); });
        try { proc.kill(); } catch { clearTimeout(t); r(); }
      });
    }
    srv.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
