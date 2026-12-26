// 서식 사전 계산(방법 1) 및 IndexedDB 캐시·증분 갱신(방법 2) 검증 + 성능 벤치마크
// 사용법: node pdf-tool/tests/test_ref_cache.mjs
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "..");
const HTML_PATH = path.join(ROOT, "app", "src", "index.html");
const FORMS_DIR = path.join(ROOT, "forms-src");
const MANIFEST_PATH = path.join(FORMS_DIR, "manifest.json");

const results = [];
function check(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? "PASS " : "FAIL ") + name + (detail ? `  (${detail})` : ""));
}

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
  throw new Error("Chrome/Edge를 찾을 수 없습니다.");
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const listeners = [];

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
        waitEvent(method, timeoutMs = 120000) {
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = listeners.findIndex((w) => w.fn === handler);
              if (i >= 0) listeners.splice(i, 1);
              rej(new Error(`CDP 이벤트 시간 초과: ${method}`));
            }, timeoutMs);
            const handler = (msg) => {
              if (msg.method === method) {
                clearTimeout(timer);
                const i = listeners.findIndex((w) => w.fn === handler);
                if (i >= 0) listeners.splice(i, 1);
                res(msg);
              }
            };
            listeners.push({ fn: handler });
          });
        },
        onEvent(fn) {
          listeners.push({ fn });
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
        for (const w of listeners.slice()) w.fn(msg);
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
        "--allow-file-access-from-files",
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
      reject(new Error(`브라우저 종료됨 (code ${code})\n${stderr}`));
    });
  });
}

function startServer(origHtmlPath) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname === "/index.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(HTML_PATH).pipe(res);
        return;
      }
      if (u.pathname === "/orig.html" && origHtmlPath) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(origHtmlPath).pipe(res);
        return;
      }
      if (u.pathname.startsWith("/libs/")) {
        const name = path.basename(decodeURIComponent(u.pathname.slice(6)));
        const libsDir = path.join(path.dirname(HTML_PATH), "libs");
        const fp = path.join(libsDir, name);
        if (fp.startsWith(libsDir) && fs.existsSync(fp)) {
          res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
          fs.createReadStream(fp).pipe(res);
          return;
        }
      }
      if (u.pathname.startsWith("/forms/")) {
        const name = path.basename(decodeURIComponent(u.pathname.slice(7)));
        const fp = path.join(FORMS_DIR, name);
        if (fp.startsWith(FORMS_DIR) && fs.existsSync(fp)) {
          res.writeHead(200, { "Content-Type": "application/pdf" });
          fs.createReadStream(fp).pipe(res);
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

async function evalJs(cdp, sessionId, expr) {
  const res = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
  if (res.exceptionDetails) {
    throw new Error("JS 예외: " + JSON.stringify(res.exceptionDetails));
  }
  return res.result ? res.result.value : undefined;
}

async function navigateAndWaitReady(cdp, sessionId, url) {
  const loadP = cdp.waitEvent("Page.loadEventFired", 60000);
  await cdp.send("Page.navigate", { url }, sessionId);
  await loadP;
  return await evalJs(cdp, sessionId, `(async () => {
    const t0 = performance.now();
    while (!window.__ready) await new Promise(r => setTimeout(r, 20));
    const tReady = performance.now();
    await ensureRefs();
    const tRefs = performance.now();
    return { readyMs: Math.round(tReady - t0), refsMs: Math.round(tRefs - tReady), forms: FORMS.length, refs: REFS.length, calls: window.__getDocCalls || 0 };
  })()`);
}

async function reloadAndWaitReady(cdp, sessionId) {
  const loadP = cdp.waitEvent("Page.loadEventFired", 60000);
  await cdp.send("Page.reload", {}, sessionId);
  await loadP;
  return await evalJs(cdp, sessionId, `(async () => {
    const t0 = performance.now();
    while (!window.__ready) await new Promise(r => setTimeout(r, 20));
    const tReady = performance.now();
    await ensureRefs();
    const tRefs = performance.now();
    return { readyMs: Math.round(tReady - t0), refsMs: Math.round(tRefs - tReady), forms: FORMS.length, refs: REFS.length, calls: window.__getDocCalls || 0 };
  })()`);
}

async function setFileInput(cdp, sessionId, selector, files) {
  const { root } = await cdp.send("DOM.getDocument", { depth: 1 }, sessionId);
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
  if (!nodeId) throw new Error("DOM 요소를 찾을 수 없음: " + selector);
  await cdp.send("DOM.setFileInputFiles", { nodeId, files }, sessionId);
}

const HOOK_SCRIPT = `(() => {
  window.__getDocCalls = 0;
  const wrapLib = (v) => {
    if (!v || typeof v.getDocument !== "function" || v.__hooked) return v;
    return new Proxy(v, {
      get(target, prop, receiver) {
        if (prop === "__hooked") return true;
        if (prop === "getDocument") {
          return function(...args) {
            window.__getDocCalls++;
            return target.getDocument.apply(target, args);
          };
        }
        return Reflect.get(target, prop, receiver);
      }
    });
  };
  for (const prop of ["pdfjs-dist/build/pdf", "pdfjsLib"]) {
    let val = window[prop];
    Object.defineProperty(window, prop, {
      configurable: true,
      get() { return val; },
      set(v) { val = wrapLib(v); }
    });
  }
})();`;

async function main() {
  const browserPath = findBrowser();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdftool-test-"));
  const origHtmlPath = path.join(tmpDir, "orig_index.html");
  const customPdfPath = path.join(tmpDir, "테스트_사용자서식.pdf");
  const replacePdfPath = path.join(tmpDir, "교체용_서식.pdf");
  const userDataDir1 = path.join(tmpDir, "profile1");
  const userDataDir2 = path.join(tmpDir, "profile2");
  const userDataDir3 = path.join(tmpDir, "profile3");
  fs.mkdirSync(userDataDir1);
  fs.mkdirSync(userDataDir2);
  fs.mkdirSync(userDataDir3);

  // git HEAD의 원본 index.html 추출 + 테스트용 PDF 준비
  const origBuf = execFileSync("git", ["show", "HEAD:pdf-tool/app/src/index.html"], { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(origHtmlPath, origBuf);
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  fs.copyFileSync(path.join(FORMS_DIR, manifest[0].file), customPdfPath);
  fs.copyFileSync(path.join(FORMS_DIR, manifest[3].file), replacePdfPath);

  const { srv, baseUrl } = await startServer(origHtmlPath);
  let proc = null;
  let cdp = null;

  try {
    // =========================================================
    // 1) 원본(HEAD) 기준선 측정 및 31종 분류 기준 확보
    // =========================================================
    {
      const launched = await launchBrowser(browserPath, userDataDir1);
      proc = launched.proc;
      cdp = await createCdpClient(launched.wsUrl);
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Runtime.enable", {}, sessionId);
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK_SCRIPT }, sessionId);

      const origTiming = await navigateAndWaitReady(cdp, sessionId, `${baseUrl}/orig.html`);
      console.log(`[기준선 - 원본] ensureRefs: ${origTiming.refsMs} ms (${origTiming.forms}종 ${origTiming.refs}쪽, getDocument ${origTiming.calls}회)`);
      check("원본 기준선 로드(31종 47쪽)", origTiming.forms === 31 && origTiming.refs === 47, `${origTiming.forms}종 ${origTiming.refs}쪽`);

      // 원본 REFS로 31종 47쪽 전체 분류 결과 수집
      const origScores = await evalJs(cdp, sessionId, `(async () => {
        const manifest = ${JSON.stringify(manifest)};
        if (typeof ensurePdfJs === "function") await ensurePdfJs();
        const out = [];
        for (const entry of manifest) {
          const r = await fetch("/forms/" + encodeURIComponent(entry.file));
          const bytes = new Uint8Array(await r.arrayBuffer());
          const doc = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
          let prev = null;
          for (let p = 1; p <= doc.numPages; p++) {
            const pg = await doc.getPage(p);
            const G = await renderGray(pg, FEAT_W);
            const feat = featuresFromGray(G);
            const text = await pageText(pg);
            const c = classifyOne(feat, text, prev);
            if (feat && needKw(c.res)) await kwCheck(c, { doc }, p, text);
            out.push({ expectedForm: entry.name, expectedPage: p, form: c.best ? c.best.form : null, page: c.best ? c.best.page : null, score: c.score });
            prev = c.best && c.score >= TH_OK && c.gap >= TH_GAP ? c.best : null;
          }
          doc.destroy();
        }
        return out;
      })()`);

      fs.writeFileSync(path.join(tmpDir, "orig_scores.json"), JSON.stringify({ origTiming, origScores }));

      cdp.close();
      cdp = null;
      await new Promise((r) => {
        const t = setTimeout(r, 2000);
        proc.once("exit", () => { clearTimeout(t); r(); });
        try { proc.kill(); } catch { clearTimeout(t); r(); }
      });
      proc = null;
    }

    const { origTiming, origScores } = JSON.parse(fs.readFileSync(path.join(tmpDir, "orig_scores.json"), "utf8"));

    // =========================================================
    // 2) 개선본(사전 계산 + IndexedDB 캐시·증분 갱신) 검증
    // =========================================================
    {
      const launched = await launchBrowser(browserPath, userDataDir2);
      proc = launched.proc;
      cdp = await createCdpClient(launched.wsUrl);
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("DOM.enable", {}, sessionId);
      await cdp.send("Runtime.enable", {}, sessionId);
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK_SCRIPT }, sessionId);

      const pageErrors = [];
      cdp.onEvent((msg) => {
        if (msg.method === "Runtime.exceptionDetails" || msg.method === "Runtime.exceptionThrown") {
          pageErrors.push(JSON.stringify(msg.params));
        }
      });
      await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, sessionId).catch(() => {});

      const newTiming = await navigateAndWaitReady(cdp, sessionId, `${baseUrl}/index.html`);
      const speedup = origTiming.refsMs > 0 ? (origTiming.refsMs / Math.max(1, newTiming.refsMs)).toFixed(1) : "inf";
      console.log(`[개선본 - 콜드 스타트] ensureRefs: ${newTiming.refsMs} ms (${newTiming.forms}종 ${newTiming.refs}쪽, getDocument ${newTiming.calls}회) — ${speedup}배 단축`);

      check("개선본 콜드 스타트 31종 47쪽 로드", newTiming.forms === 31 && newTiming.refs === 47, `${newTiming.forms}종 ${newTiming.refs}쪽`);
      check("개선본 콜드 스타트 getDocument 호출 0회", newTiming.calls === 0, `calls=${newTiming.calls}`);
      check("콜드 스타트 로딩 속도 개선 (orig > 1000ms, new < 500ms)", origTiming.refsMs > 1000 && newTiming.refsMs < 500, `orig=${origTiming.refsMs}ms → new=${newTiming.refsMs}ms`);

      // 정확도 회귀 검증 (31종 47쪽)
      const newScores = await evalJs(cdp, sessionId, `(async () => {
        const manifest = ${JSON.stringify(manifest)};
        if (typeof ensurePdfJs === "function") await ensurePdfJs();
        const out = [];
        for (const entry of manifest) {
          const r = await fetch("/forms/" + encodeURIComponent(entry.file));
          const bytes = new Uint8Array(await r.arrayBuffer());
          const doc = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
          let prev = null;
          for (let p = 1; p <= doc.numPages; p++) {
            const pg = await doc.getPage(p);
            const G = await renderGray(pg, FEAT_W);
            const feat = featuresFromGray(G);
            const text = await pageText(pg);
            const c = classifyOne(feat, text, prev);
            if (feat && needKw(c.res)) await kwCheck(c, { doc }, p, text);
            out.push({ expectedForm: entry.name, expectedPage: p, form: c.best ? c.best.form : null, page: c.best ? c.best.page : null, score: c.score });
            prev = c.best && c.score >= TH_OK && c.gap >= TH_GAP ? c.best : null;
          }
          doc.destroy();
        }
        return out;
      })()`);

      let matchCount = 0;
      let maxDiff = 0;
      const diffs = [];
      for (let i = 0; i < origScores.length; i++) {
        const a = origScores[i];
        const b = newScores[i];
        const d = Math.abs(a.score - b.score);
        if (d > maxDiff) maxDiff = d;
        if (a.form === b.form && a.page === b.page && d < 0.001) {
          matchCount++;
        } else {
          diffs.push(`${a.expectedForm} p${a.expectedPage}: orig=(${a.form} p${a.page}, ${a.score.toFixed(4)}) vs new=(${b.form} p${b.page}, ${b.score.toFixed(4)})`);
        }
      }
      check("31종 47쪽 분류 결과·점수 100% 일치 (오차 < 0.001)", matchCount === origScores.length, `${matchCount}/${origScores.length}, maxDiff=${maxDiff.toFixed(6)}${diffs.length ? " | " + diffs[0] : ""}`);

      // 시나리오 E: 서식 관리 창 열기 (getDocument 0회, 31종 쪽수 확인)
      await evalJs(cdp, sessionId, `window.__getDocCalls = 0;`);
      await evalJs(cdp, sessionId, `openFm()`);
      const fmPagesOk = await evalJs(cdp, sessionId, `({ open: $("#fmModal").classList.contains("show"), calls: window.__getDocCalls, count: FM.length, allPagesSet: FM.every(s => typeof s.pages === "number" && s.pages >= 1) })`);
      check("시나리오 E: openFm() getDocument 0회 및 31종 쪽수 표시", fmPagesOk.open && fmPagesOk.calls === 0 && fmPagesOk.count === 31 && fmPagesOk.allPagesSet, JSON.stringify(fmPagesOk));

      // 시나리오 A: 커스텀 PDF 1종 추가 → 적용 → 재로딩 캐시 히트
      await setFileInput(cdp, sessionId, "#fmAddInput", [customPdfPath]);
      await evalJs(cdp, sessionId, `(async () => {
        const t0 = Date.now();
        while (!FM.some(s => s.src === "custom") && Date.now() - t0 < 10000) await sleep(20);
      })()`);
      await evalJs(cdp, sessionId, `window.__getDocCalls = 0; $("#fmApply").click();`);
      const applyARes = await evalJs(cdp, sessionId, `(async () => {
        const t0 = Date.now();
        while (($("#fmApply").disabled || FORMS.length !== 32) && Date.now() - t0 < 15000) await sleep(20);
        await ensureRefs();
        const rc = await kvGet("refCache");
        return { calls: window.__getDocCalls, forms: FORMS.length, refs: REFS.length, cacheKeys: rc ? Object.keys(rc.entries).length : 0, ver: rc && rc.ver };
      })()`);
      check("시나리오 A1: 커스텀 서식 1종 추가 적용 시 getDocument 1회만 호출", applyARes.calls === 1 && applyARes.forms === 32 && applyARes.cacheKeys === 1 && applyARes.ver === 1, JSON.stringify(applyARes));

      // 페이지 완전 새로고침 후 IndexedDB 캐시 히트 검증
      const reloadA = await reloadAndWaitReady(cdp, sessionId);
      check("시나리오 A2: 새로고침 후 IndexedDB 캐시 히트 (getDocument 0회, 32종 로드)", reloadA.calls === 0 && reloadA.forms === 32 && reloadA.refs === 48, JSON.stringify(reloadA));

      // 시나리오 B: 서식 이름 변경 후 적용 (getDocument 0회)
      await evalJs(cdp, sessionId, `openFm()`);
      await evalJs(cdp, sessionId, `(() => {
        const target = FM.find(s => s.src === "custom");
        target.name = "변경된_사용자서식";
        window.__getDocCalls = 0;
        $("#fmApply").click();
      })()`);
      const applyBRes = await evalJs(cdp, sessionId, `(async () => {
        const t0 = Date.now();
        while (($("#fmApply").disabled || !FORMS.some(f => f.name === "변경된_사용자서식")) && Date.now() - t0 < 10000) await sleep(20);
        await ensureRefs();
        return { calls: window.__getDocCalls, hasRenamed: REFS.some(r => r.form === "변경된_사용자서식") };
      })()`);
      check("시나리오 B: 서식 이름 변경 적용 시 getDocument 0회", applyBRes.calls === 0 && applyBRes.hasRenamed, JSON.stringify(applyBRes));

      // 시나리오 C: 내장 서식 1종 PDF 교체 → 적용 시 증분 추출(getDocument 1회)
      await evalJs(cdp, sessionId, `openFm()`);
      await evalJs(cdp, sessionId, `fmAction(FM[0], "replace")`);
      await setFileInput(cdp, sessionId, "#fmReplaceInput", [replacePdfPath]);
      await evalJs(cdp, sessionId, `(async () => {
        const t0 = Date.now();
        while (!(FM[0].bytes && FM[0].bytes.byteLength) && Date.now() - t0 < 10000) await sleep(20);
      })()`);
      await evalJs(cdp, sessionId, `window.__getDocCalls = 0; $("#fmApply").click();`);
      const applyCRes = await evalJs(cdp, sessionId, `(async () => {
        const t0 = Date.now();
        while ($("#fmApply").disabled && Date.now() - t0 < 15000) await sleep(20);
        await ensureRefs();
        const rc = await kvGet("refCache");
        return { calls: window.__getDocCalls, forms: FORMS.length, cacheKeys: rc ? Object.keys(rc.entries).length : 0 };
      })()`);
      check("시나리오 C: 내장 서식 1종 교체 적용 시 증분 추출(getDocument 1회)", applyCRes.calls === 1 && applyCRes.forms === 32 && applyCRes.cacheKeys === 2, JSON.stringify(applyCRes));

      // 시나리오 D: 교체한 서식 revert → 적용 시 getDocument 0회 + 오래된 캐시 키 정리(prune)
      await evalJs(cdp, sessionId, `openFm()`);
      await evalJs(cdp, sessionId, `fmAction(FM[0], "revert"); window.__getDocCalls = 0; $("#fmApply").click();`);
      const applyDRes = await evalJs(cdp, sessionId, `(async () => {
        const t0 = Date.now();
        while ($("#fmApply").disabled && Date.now() - t0 < 10000) await sleep(20);
        await ensureRefs();
        const rc = await kvGet("refCache");
        return { calls: window.__getDocCalls, forms: FORMS.length, cacheKeys: rc ? Object.keys(rc.entries).length : 0 };
      })()`);
      check("시나리오 D: revert 적용 시 getDocument 0회 및 미사용 캐시 정리(2→1)", applyDRes.calls === 0 && applyDRes.forms === 32 && applyDRes.cacheKeys === 1, JSON.stringify(applyDRes));

      // 시나리오 G: FEAT_VER 불일치 무효화 검증 (커스텀 서식 남아있는 상태에서 ver=0 설정 후 새로고침)
      await evalJs(cdp, sessionId, `(async () => {
        const rc = await kvGet("refCache");
        rc.ver = 0;
        await kvSet("refCache", rc);
      })()`);
      const reloadG = await reloadAndWaitReady(cdp, sessionId);
      const verAfterG = await evalJs(cdp, sessionId, `(async () => (await kvGet("refCache")).ver)()`);
      check("시나리오 G: FEAT_VER 불일치 시 커스텀 서식만 재추출(getDocument 1회) 및 ver=1 복구", reloadG.calls === 1 && reloadG.forms === 32 && verAfterG === 1, JSON.stringify({ ...reloadG, verAfterG }));

      // 시나리오 F: 구버전 1.0.13 FORMSTATE(pages: null) 마이그레이션 검증
      await evalJs(cdp, sessionId, `(async () => {
        const legacy = BUILTIN_FORMS.map((f, i) => ({ id: "b" + i, name: f.name, src: "builtin", builtin: f.name, pages: null }));
        await kvSet("forms", legacy);
        await kvSet("refCache", null);
      })()`);
      const reloadF = await reloadAndWaitReady(cdp, sessionId);
      const legacyCheck = await evalJs(cdp, sessionId, `({ count: FORMSTATE.length, allPagesFilled: FORMSTATE.every(s => typeof s.pages === "number" && s.pages >= 1) })`);
      check("시나리오 F: 구버전 FORMSTATE(pages:null) 마이그레이션 무오류·getDocument 0회", reloadF.calls === 0 && reloadF.forms === 31 && reloadF.refs === 47 && legacyCheck.allPagesFilled, JSON.stringify({ ...reloadF, ...legacyCheck }));

      check("페이지 JS 예외 없음", pageErrors.length === 0, pageErrors.join("; ").slice(0, 200));

      cdp.close();
      cdp = null;
      await new Promise((r) => {
        const t = setTimeout(r, 2000);
        proc.once("exit", () => { clearTimeout(t); r(); });
        try { proc.kill(); } catch { clearTimeout(t); r(); }
      });
      proc = null;
    }

    // =========================================================
    // 3) 시나리오 H: file:// 프로토콜 실행 안정성 (crypto.subtle 의존 없음 확인)
    // =========================================================
    {
      const launched = await launchBrowser(browserPath, userDataDir3);
      proc = launched.proc;
      cdp = await createCdpClient(launched.wsUrl);
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Runtime.enable", {}, sessionId);
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK_SCRIPT }, sessionId);

      const fileErrors = [];
      cdp.onEvent((msg) => {
        if (msg.method === "Runtime.exceptionDetails" || msg.method === "Runtime.exceptionThrown") {
          fileErrors.push(JSON.stringify(msg.params));
        }
      });

      const fileUrl = pathToFileURL(HTML_PATH).href;
      const fileRes = await navigateAndWaitReady(cdp, sessionId, fileUrl);
      check("시나리오 H: file:// 실행 시 31종 47쪽 즉시 로드 및 JS 오류 없음", fileRes.forms === 31 && fileRes.refs === 47 && fileRes.calls === 0 && fileErrors.length === 0, JSON.stringify({ ...fileRes, errs: fileErrors.length }));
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
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n== 결과: ${passed}/${results.length} 통과 ==`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
