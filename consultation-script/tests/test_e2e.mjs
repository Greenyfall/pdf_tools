// 상담내용 자동스크립트 제작기 — 헤드리스 Chrome E2E 테스트 (v1.1.0)
// 실제 기준 서식 4종 + 기입·체크·기울임 순수 이미지 스캔 5종(신청서1·2쪽, 민간임대차, 근로소득신고서, 소득재산신고서)
// + 서식 분류 이미지 ZIP 저장 + 가구구성·소득·재산 수동입력 + file:// 오프라인 검증
// 사용법: node consultation-script/tests/test_e2e.mjs
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(TOOL_ROOT, "..");
const HTML_PATH = path.join(TOOL_ROOT, "app", "src", "index.html");
const FORMS_DIR = path.join(REPO_ROOT, "pdf-tool", "forms-src");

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
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error("Chrome 또는 Edge를 찾을 수 없습니다.");
}

function createCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const listeners = [];
    ws.onopen = () =>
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
        waitEvent(method, ms = 60000) {
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error("CDP timeout: " + method)), ms);
            const fn = (m) => {
              if (m.method === method) {
                clearTimeout(timer);
                const i = listeners.findIndex((x) => x.fn === fn);
                if (i >= 0) listeners.splice(i, 1);
                res(m);
              }
            };
            listeners.push({ fn });
          });
        },
        onEvent(fn) { listeners.push({ fn }); },
        close() { try { ws.close(); } catch {} },
      });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p.rej(new Error(`${p.method}: ${m.error.message}`));
        else p.res(m.result);
      } else if (m.method) {
        for (const w of listeners.slice()) w.fn(m);
      }
    };
    ws.onerror = reject;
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
    const timer = setTimeout(() => { try { proc.kill(); } catch {} reject(new Error("브라우저 기동 시간 초과")); }, 15000);
    proc.stderr.on("data", (d) => {
      stderr += d.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve({ proc, wsUrl: m[1] }); }
    });
    proc.on("exit", (c) => { clearTimeout(timer); reject(new Error(`브라우저 종료됨 (code ${c})\n${stderr}`)); });
  });
}

function buildImagePdf(jpegs) {
  const chunks = [];
  let offset = 0;
  const pushStr = (s) => { const b = Buffer.from(s, "binary"); chunks.push(b); offset += b.length; };
  const pushBuf = (b) => { chunks.push(b); offset += b.length; };
  const offsets = [0];
  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");
  const pageIds = jpegs.map((_, i) => 3 + i * 3);
  offsets[1] = offset;
  pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  offsets[2] = offset;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => id + " 0 R").join(" ")}] /Count ${jpegs.length} >>\nendobj\n`);
  jpegs.forEach((jpg, i) => {
    const pgId = 3 + i * 3, ctId = 4 + i * 3, imId = 5 + i * 3;
    const pw = 595.28, ph = 841.89;
    const streamStr = `q ${pw.toFixed(2)} 0 0 ${ph.toFixed(2)} 0 0 cm /Im0 Do Q\n`;
    offsets[pgId] = offset;
    pushStr(`${pgId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw.toFixed(2)} ${ph.toFixed(2)}] /Resources << /XObject << /Im0 ${imId} 0 R >> >> /Contents ${ctId} 0 R >>\nendobj\n`);
    offsets[ctId] = offset;
    pushStr(`${ctId} 0 obj\n<< /Length ${streamStr.length} >>\nstream\n${streamStr}endstream\nendobj\n`);
    offsets[imId] = offset;
    pushStr(`${imId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${jpg.width} /Height ${jpg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.buf.length} >>\nstream\n`);
    pushBuf(jpg.buf);
    pushStr("\nendstream\nendobj\n");
  });
  const xrefPos = offset;
  const count = offsets.length;
  pushStr(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) pushStr(String(offsets[i]).padStart(10, "0") + " 00000 n \n");
  pushStr(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

async function evalJs(cdp, sessionId, expression) {
  const res = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (res.exceptionDetails) throw new Error("JS 예외: " + JSON.stringify(res.exceptionDetails));
  return res.result ? res.result.value : undefined;
}

async function setFiles(cdp, sessionId, selector, files) {
  const { root } = await cdp.send("DOM.getDocument", { depth: 1 }, sessionId);
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
  await cdp.send("DOM.setFileInputFiles", { nodeId, files }, sessionId);
}

async function main() {
  const browserPath = findBrowser();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-e2e-"));
  const udd1 = path.join(tmpDir, "p1");
  const udd2 = path.join(tmpDir, "p2");
  fs.mkdirSync(udd1); fs.mkdirSync(udd2);

  const LIBS_DIR = path.join(TOOL_ROOT, "app", "src", "libs");
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      fs.createReadStream(HTML_PATH).pipe(res);
      return;
    }
    if (u.pathname.startsWith("/libs/")) {
      const name = path.basename(decodeURIComponent(u.pathname.slice(6)));
      const fp = path.join(LIBS_DIR, name);
      if (fp.startsWith(LIBS_DIR) && fs.existsSync(fp)) {
        const ct = name.endsWith(".js") ? "application/javascript; charset=utf-8" : "application/octet-stream";
        res.writeHead(200, { "Content-Type": ct });
        fs.createReadStream(fp).pipe(res);
        return;
      }
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;

  let proc = null, cdp = null;
  const closeBrowser = async () => {
    if (cdp) { cdp.close(); cdp = null; }
    if (proc && proc.exitCode === null) {
      await new Promise((r) => {
        const t = setTimeout(r, 2000);
        proc.once("exit", () => { clearTimeout(t); r(); });
        try { proc.kill(); } catch { clearTimeout(t); r(); }
      });
    }
    proc = null;
  };

  try {
    const launched = await launchBrowser(browserPath, udd1);
    proc = launched.proc;
    cdp = await createCdp(launched.wsUrl);
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("DOM.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);

    const jsErrors = [];
    cdp.onEvent((m) => { if (m.method === "Runtime.exceptionThrown") jsErrors.push(JSON.stringify(m.params)); });

    const lp = cdp.waitEvent("Page.loadEventFired");
    await cdp.send("Page.navigate", { url: `${baseUrl}/index.html` }, sessionId);
    await lp;

    const initInfo = await evalJs(cdp, sessionId, `(async () => {
      const dl = Date.now() + 15000;
      while (!window.__ready) { if (Date.now() > dl) throw new Error("ready timeout"); await new Promise(r => setTimeout(r, 25)); }
      return { refInfo: document.getElementById("refInfo").textContent, ready: window.__ready };
    })()`);
    check("앱 초기화 및 내장 31종 서식 즉시 로드", initInfo.ready && initInfo.refInfo.includes("31종"), initInfo.refInfo);

    // =========================================================
    // 시나리오 1: 실제 기준 서식 4종 (신청서 + 표준임대차 + 근로활동및소득신고서 + 소득재산신고서)
    // =========================================================
    const appFormPdf = path.join(FORMS_DIR, "16_사회보장급여 신청(변경)서.pdf");
    const leasePdf = path.join(FORMS_DIR, "30_표준임대차계약서.pdf");
    const workPdf = path.join(FORMS_DIR, "04_근로활동 및 소득신고서.pdf");
    const assetPdf = path.join(FORMS_DIR, "18_소득재산신고서.pdf");

    await setFiles(cdp, sessionId, "#pdfInput", [appFormPdf, leasePdf, workPdf, assetPdf]);
    const s1 = await evalJs(cdp, sessionId, `(async () => {
      const deadline = Date.now() + 110000;
      while (Date.now() < deadline) {
        const txt = document.getElementById("loadStatus").textContent || "";
        if (txt.startsWith("분석 완료")) break;
        await new Promise(r => setTimeout(r, 150));
      }
      const st = window.__app.getState();
      // 서식 이미지 저장 팝업 열기 + 150 DPI로 ZIP 생성 검증
      window.__app.openImgSaveModal();
      const modalOpen = document.getElementById("imgModal").classList.contains("show");
      document.getElementById("imgDpi").value = "150";
      const zipRes = await window.__app.buildClassifiedZipBlob();
      const zipHead = new Uint8Array(await zipRes.zipBlob.slice(0, 4).arrayBuffer());
      document.getElementById("imgClose").click();

      return {
        status: document.getElementById("loadStatus").textContent,
        pages: st.pages.map(p => ({ file: p.f.name, p: p.p, form: p.best && p.best.form, role: p.role, fname: p.fname })),
        checkedIds: Object.keys(st.data.checks).filter(k => st.data.checks[k]),
        uncertainIds: st.data.uncertainIds,
        lease: {
          deposit: st.data.lease.deposit, baseDeposit: st.data.lease.baseDeposit,
          convertedDeposit: st.data.lease.convertedDeposit, baseRent: st.data.lease.baseRent,
          monthlyRent: st.data.lease.monthlyRent, contractPeriod: st.data.lease.contractPeriod,
        },
        incomesCount: st.data.incomes.length,
        assetsCount: st.data.assets.length,
        modalOpen,
        zipCount: zipRes.count,
        zipSize: zipRes.zipBlob.size,
        zipIsPk: zipHead[0] === 0x50 && zipHead[1] === 0x4b,
        zipNames: zipRes.names,
        script: document.getElementById("scriptOut").value,
      };
    })()`);

    const rP1 = s1.pages.find(x => x.file.includes("16_") && x.p === 1)?.role;
    const rP2 = s1.pages.find(x => x.file.includes("16_") && x.p === 2)?.role;
    const rLease = s1.pages.find(x => x.file.includes("30_") && x.p === 1)?.role;
    const rWork = s1.pages.find(x => x.file.includes("04_"))?.role;
    const rAsset = s1.pages.find(x => x.file.includes("18_"))?.role;

    check("시나리오 1-1: 4종 서식(신청서1·2쪽, 임대차, 근로소득, 소득재산) 자동 분류",
      rP1 === "app_p1" && rP2 === "app_p2" && rLease === "lease" && rWork === "work_income" && rAsset === "income_asset",
      `p1=${rP1}, p2=${rP2}, lease=${rLease}, work=${rWork}, asset=${rAsset}`);

    check("시나리오 1-2: 빈 음영 소득재산신고서·근로소득신고서 오탐 0건 & 2쪽 생계급여 정확 감지",
      s1.checkedIds.length === 1 && s1.checkedIds[0] === "livelihood" && s1.uncertainIds.length === 0 &&
      s1.incomesCount === 0 && s1.assetsCount === 0,
      `checked=${JSON.stringify(s1.checkedIds)}, inc=${s1.incomesCount}, ast=${s1.assetsCount}`);

    check("시나리오 1-3: 실물 표준임대차계약서 보증금·월세·계약기간 OCR 추출",
      s1.lease.deposit === 39380000 && s1.lease.baseDeposit === 20380000 && s1.lease.baseRent === 175080 &&
      s1.lease.monthlyRent === 80080 && s1.lease.contractPeriod === "2024.12.04 ~ 2026.11.30",
      JSON.stringify(s1.lease));

    check("시나리오 1-4: 서식 자동분류 이미지 저장 팝업 및 오프라인 ZIP(8쪽 JPG) 생성",
      s1.modalOpen && s1.zipCount === 8 && s1.zipIsPk && s1.zipSize > 50000 &&
      s1.zipNames.includes("사회보장급여 신청(변경)서1.jpg") &&
      s1.zipNames.includes("근로활동 및 소득신고서.jpg") &&
      s1.zipNames.includes("소득재산신고서.jpg"),
      `count=${s1.zipCount}, size=${s1.zipSize}, names=${JSON.stringify(s1.zipNames)}`);

    check("시나리오 1-5: 표준 상담일지에 5번 안내사항·6번 제출서류 제거 확인",
      !s1.script.includes("안내사항") && !s1.script.includes("제출서류") &&
      s1.script.includes("1. 신청인 및 가구현황") && s1.script.includes("2. 주거사항") &&
      s1.script.includes("3. 소득사항") && s1.script.includes("4. 재산사항"),
      `len=${s1.script.length}`);

    // =========================================================
    // 시나리오 2: 5종 순수 이미지 스캔 PDF (기입+체크+기울임) 통합 OCR + 수동입력 + ZIP(_홍길동)
    // =========================================================
    const synthJpegs = await evalJs(cdp, sessionId, `(async () => {
      const st = window.__app.getState();
      const docOf = (role) => st.pages.find(x => x.role === role).f.doc;
      async function renderDocPage(doc, p) {
        const pg = await doc.getPage(p);
        const vp = pg.getViewport({ scale: 1800 / pg.getViewport({ scale: 1 }).width });
        const c = document.createElement("canvas");
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: ctx, viewport: vp }).promise;
        return c;
      }
      function toJpg(src, sx = 0, sy = 0, deg = 0) {
        const out = document.createElement("canvas");
        out.width = src.width; out.height = src.height;
        const ctx = out.getContext("2d");
        ctx.fillStyle = "#fcfcfc"; ctx.fillRect(0, 0, out.width, out.height);
        ctx.translate(out.width / 2 + sx, out.height / 2 + sy);
        ctx.rotate((deg * Math.PI) / 180);
        ctx.drawImage(src, -src.width / 2, -src.height / 2);
        return { width: out.width, height: out.height, b64: out.toDataURL("image/jpeg", 0.92).split(",")[1] };
      }
      const drawTxt = (ctx, W, H, txt, rx, ry, px) => {
        ctx.fillStyle = "#111"; ctx.textBaseline = "middle";
        ctx.font = "bold " + px + "px 'Malgun Gothic', sans-serif";
        ctx.fillText(txt, rx * W, ry * H);
      };
      const drawCheck = (ctx, W, H, lx, rx, y, h) => {
        const cx = ((lx + rx) / 2) * W, cy = (y + h / 2) * H;
        const s = Math.min((rx - lx) * W, h * H * 1.4) * 0.42;
        ctx.save(); ctx.strokeStyle = "#111"; ctx.lineWidth = Math.max(3, W * 0.0022); ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(cx - s * 0.7, cy); ctx.lineTo(cx - s * 0.1, cy + s * 0.65); ctx.lineTo(cx + s * 0.85, cy - s * 0.75); ctx.stroke();
        ctx.restore();
      };

      // 1) 신청서 1쪽
      const c1 = await renderDocPage(docOf("app_p1"), 1);
      const ctx1 = c1.getContext("2d");
      drawTxt(ctx1, c1.width, c1.height, "홍길동", 0.155, 0.165, 30);
      drawTxt(ctx1, c1.width, c1.height, "600115-1234567", 0.370, 0.165, 25);
      drawTxt(ctx1, c1.width, c1.height, "본인", 0.615, 0.165, 28);
      drawTxt(ctx1, c1.width, c1.height, "010-5555-7777", 0.814, 0.206, 24);
      drawTxt(ctx1, c1.width, c1.height, "서울시 종로구 세종대로 100", 0.155, 0.207, 26);
      drawTxt(ctx1, c1.width, c1.height, "배우자", 0.092, 0.307, 24);
      drawTxt(ctx1, c1.width, c1.height, "김순희", 0.172, 0.307, 24);
      drawTxt(ctx1, c1.width, c1.height, "620320-2345678", 0.238, 0.307, 22);
      drawTxt(ctx1, c1.width, c1.height, "동거", 0.405, 0.307, 24);
      drawTxt(ctx1, c1.width, c1.height, "자", 0.110, 0.330, 24);
      drawTxt(ctx1, c1.width, c1.height, "홍철수", 0.172, 0.330, 24);
      drawTxt(ctx1, c1.width, c1.height, "900510-1112233", 0.238, 0.330, 22);
      drawTxt(ctx1, c1.width, c1.height, "동거", 0.405, 0.330, 24);

      // 2) 신청서 2쪽
      const c2 = await renderDocPage(docOf("app_p2"), 2);
      const ctx2 = c2.getContext("2d");
      for (const id of ["medical", "housing", "housing_rent", "education", "basic_pension", "disability_pension"]) {
        const cb = CS.parsers.P2_CHECKBOXES.find(b => b.id === id);
        drawCheck(ctx2, c2.width, c2.height, cb.lx, cb.rx, cb.y, cb.h);
      }

      // 3) 민간 임대차계약서
      const cL = document.createElement("canvas"); cL.width = 1654; cL.height = 2339;
      const ctxL = cL.getContext("2d");
      ctxL.fillStyle = "#fff"; ctxL.fillRect(0, 0, cL.width, cL.height);
      ctxL.fillStyle = "#111"; ctxL.font = "bold 56px 'Malgun Gothic', sans-serif";
      ctxL.fillText("부동산 임대차계약서", 540, 180);
      ctxL.font = "34px 'Malgun Gothic', sans-serif";
      [
        "임대인과 임차인 쌍방은 아래 표시 부동산에 관하여 임대차계약을 체결한다.",
        "소재지 : 서울시 종로구 세종대로 100, 203호",
        "보증금 : 10,000,000원",
        "월세 : 350,000원",
        "임대차기간 : 2025.03.01 ~ 2027.02.28",
        "임대인 성명 : 김건물",
        "임차인 성명 : 홍길동",
      ].forEach((ln, idx) => ctxL.fillText(ln, 140, 340 + idx * 95));

      // 4) 근로활동 및 소득신고서 기입 합성 (홍길동 / 종로물류 / 월급제 1,800,000)
      const cW = await renderDocPage(docOf("work_income"), 1);
      const ctxW = cW.getContext("2d");
      drawTxt(ctxW, cW.width, cW.height, "홍길동", 0.310, 0.150, 28);
      drawTxt(ctxW, cW.width, cW.height, "종로물류", 0.430, 0.347, 24);
      drawTxt(ctxW, cW.width, cW.height, "1,800,000", 0.560, 0.568, 28);

      // 5) 소득·재산 신고서 기입 합성 (김순희 / 일용근로 650,000 / 자동차 아반떼 / 금융재산 3,200,000 / 대출금 5,000,000)
      const cA = await renderDocPage(docOf("income_asset"), 1);
      const ctxA = cA.getContext("2d");
      drawTxt(ctxA, cA.width, cA.height, "김순희", 0.320, 0.104, 22);
      drawTxt(ctxA, cA.width, cA.height, "650,000", 0.310, 0.137, 22);
      drawTxt(ctxA, cA.width, cA.height, "아반떼", 0.400, 0.412, 22);
      drawTxt(ctxA, cA.width, cA.height, "3,200,000", 0.450, 0.446, 22);
      drawTxt(ctxA, cA.width, cA.height, "5,000,000", 0.330, 0.646, 22);

      return {
        appP1: toJpg(c1, 12, 10, 0.5),
        appP2: toJpg(c2, -10, 12, -0.4),
        privLease: toJpg(cL),
        workInc: toJpg(cW, 8, -8, 0.3),
        incAsset: toJpg(cA, -6, 10, -0.3),
      };
    })()`);

    const bundlePdfPath = path.join(tmpDir, "민원인_통합스캔.pdf");
    fs.writeFileSync(
      bundlePdfPath,
      buildImagePdf([
        { width: synthJpegs.appP1.width, height: synthJpegs.appP1.height, buf: Buffer.from(synthJpegs.appP1.b64, "base64") },
        { width: synthJpegs.appP2.width, height: synthJpegs.appP2.height, buf: Buffer.from(synthJpegs.appP2.b64, "base64") },
        { width: synthJpegs.privLease.width, height: synthJpegs.privLease.height, buf: Buffer.from(synthJpegs.privLease.b64, "base64") },
        { width: synthJpegs.workInc.width, height: synthJpegs.workInc.height, buf: Buffer.from(synthJpegs.workInc.b64, "base64") },
        { width: synthJpegs.incAsset.width, height: synthJpegs.incAsset.height, buf: Buffer.from(synthJpegs.incAsset.b64, "base64") },
      ])
    );

    await evalJs(cdp, sessionId, `document.getElementById("btnResetAll").click();`);
    await setFiles(cdp, sessionId, "#pdfInput", [bundlePdfPath]);

    const s2 = await evalJs(cdp, sessionId, `(async () => {
      const deadline = Date.now() + 140000;
      while (Date.now() < deadline) {
        const txt = document.getElementById("loadStatus").textContent || "";
        if (txt.startsWith("분석 완료")) break;
        await new Promise(r => setTimeout(r, 200));
      }
      const st = window.__app.getState();
      const autoHousehold = document.getElementById("appHouseholdType").value;
      const scriptAuto = document.getElementById("scriptOut").value;

      // 수동 입력 테스트: 가구구성 수정 + 소득 1건 추가 + 재산 1건 추가
      const hhInp = document.getElementById("appHouseholdType");
      hhInp.value = "3인 가구 (부부+성인자녀)";
      hhInp.dispatchEvent(new Event("input"));

      document.getElementById("btnAddInc").click();
      const incRows = document.querySelectorAll("#incTbl tbody tr");
      const lastInc = incRows[incRows.length - 1];
      lastInc.querySelector('[data-ik="memberName"]').value = "홍철수";
      lastInc.querySelector('[data-ik="memberName"]').dispatchEvent(new Event("input"));
      lastInc.querySelector('[data-ik="category"]').value = "기타소득";
      lastInc.querySelector('[data-ik="category"]').dispatchEvent(new Event("input"));
      lastInc.querySelector('[data-ik="amount"]').value = "200,000";
      lastInc.querySelector('[data-ik="amount"]').dispatchEvent(new Event("input"));

      document.getElementById("btnAddAsset").click();
      const astRows = document.querySelectorAll("#astTbl tbody tr");
      const lastAst = astRows[astRows.length - 1];
      lastAst.querySelector('[data-ak="category"]').value = "전·월세보증금";
      lastAst.querySelector('[data-ak="category"]').dispatchEvent(new Event("input"));
      lastAst.querySelector('[data-ak="amount"]').value = "10,000,000";
      lastAst.querySelector('[data-ak="amount"]').dispatchEvent(new Event("input"));

      const scriptAfterManual = document.getElementById("scriptOut").value;

      // 서식 이미지 저장 ZIP (자동 뒷말 확인 + 성명 수정 후 '신청인 성명' 버튼으로 뒷말 갱신 확인)
      const ocrAppName = st.data.applicant.name;
      window.__app.openImgSaveModal();
      const autoSuffix = document.getElementById("imgSuffix").value;
      const appNameInp = document.getElementById("appName");
      appNameInp.value = "홍길동";
      appNameInp.dispatchEvent(new Event("input"));
      document.getElementById("btnUseAppNameSuffix").click();
      const updatedSuffix = document.getElementById("imgSuffix").value;
      document.getElementById("imgDpi").value = "150";
      const z2 = await window.__app.buildClassifiedZipBlob();
      document.getElementById("imgClose").click();

      return {
        pages: st.pages.map(p => ({ p: p.p, form: p.best && p.best.form, role: p.role })),
        applicant: st.data.applicant,
        autoHousehold,
        incomes: st.data.incomes,
        assets: st.data.assets,
        lease: { deposit: st.data.lease.deposit, monthlyRent: st.data.lease.monthlyRent, address: st.data.lease.address },
        scriptAuto,
        scriptAfterManual,
        ocrAppName,
        autoSuffix,
        updatedSuffix,
        zipNames: z2.names,
      };
    })()`);

    console.log("[시나리오 2 핵심 추출]", JSON.stringify({
      pages: s2.pages,
      autoHousehold: s2.autoHousehold,
      lease: s2.lease,
      incomes: s2.incomes,
      assets: s2.assets,
      autoSuffix: s2.autoSuffix,
      zipNames: s2.zipNames,
    }, null, 2));

    check("시나리오 2-1: 통합 스캔 5쪽(신청서1·2쪽, 민간임대차, 근로소득, 소득재산) 자동 분류",
      s2.pages[0]?.role === "app_p1" && s2.pages[1]?.role === "app_p2" && s2.pages[2]?.role === "lease" &&
      s2.pages[3]?.role === "work_income" && s2.pages[4]?.role === "income_asset",
      JSON.stringify(s2.pages));

    check("시나리오 2-2: 신청인 가구구성 자동 추정 ('3인 가구 (부부+자녀)')",
      s2.autoHousehold === "3인 가구 (부부+자녀)", s2.autoHousehold);

    check("시나리오 2-3: 근로활동 및 소득신고서 OCR (홍길동 월급제 1,800,000원)",
      s2.incomes.some(x => x.memberName.includes("홍길동") && x.amount === 1800000),
      JSON.stringify(s2.incomes));

    check("시나리오 2-4: 소득·재산 신고서 소득 OCR (김순희 일용근로 650,000원)",
      s2.incomes.some(x => x.memberName.includes("김순희") && x.category === "일용근로" && x.amount === 650000),
      JSON.stringify(s2.incomes));

    check("시나리오 2-5: 소득·재산 신고서 재산·부채 OCR (아반떼, 금융재산 3,200,000, 대출금 5,000,000)",
      s2.assets.some(x => x.category === "자동차" && x.detail.includes("아반떼")) &&
      s2.assets.some(x => x.category === "금융재산" && x.amount === 3200000 && !x.isDebt) &&
      s2.assets.some(x => x.category === "금융기관 대출금" && x.amount === 5000000 && x.isDebt),
      JSON.stringify(s2.assets));

    check("시나리오 2-6: 표준 상담일지 포맷 (2번 간략 주거+주소지 아랫줄 / 3번 가구원별 소득 / 4번 재산 / 5·6번 제거)",
      !s2.scriptAuto.includes("안내사항") && !s2.scriptAuto.includes("제출서류") &&
      s2.scriptAuto.includes("2. 주거사항\n- 보증금 10,000,000원 (1,000만원) / 월세 350,000원 (35만원)\n- 임대차 주소지: 서울시 종로구 세종대로 100, 203호") &&
      s2.scriptAuto.includes("가구 월 총소득 합계: 2,450,000원 (245만원)") &&
      s2.scriptAuto.includes("4. 재산사항") && s2.scriptAuto.includes("아반떼") && s2.scriptAuto.includes("[부채] 금융기관 대출금"),
      "표준 상담일지 1~4번 포맷 완전 일치");

    check("시나리오 2-7: 가구구성·소득·재산 수동 입력 시 스크립트 실시간 반영 (합계 2,650,000원)",
      s2.scriptAfterManual.includes("- 가구구성: 3인 가구 (부부+성인자녀)") &&
      s2.scriptAfterManual.includes("홍철수: 기타소득 200,000원") &&
      s2.scriptAfterManual.includes("가구 월 총소득 합계: 2,650,000원 (265만원)") &&
      s2.scriptAfterManual.includes("전·월세보증금: 10,000,000원"),
      "수동 입력 실시간 반영 확인");

    check("시나리오 2-8: 서식 분류 이미지 저장(_홍길동 자동 뒷말 + 5쪽 서식명 ZIP)",
      s2.autoSuffix === "_" + s2.ocrAppName && s2.updatedSuffix === "_홍길동" && s2.zipNames.length === 5 &&
      s2.zipNames.includes("사회보장급여 신청(변경)서1_홍길동.jpg") &&
      s2.zipNames.includes("근로활동 및 소득신고서_홍길동.jpg") &&
      s2.zipNames.includes("소득재산신고서_홍길동.jpg"),
      JSON.stringify(s2.zipNames));

    check("시나리오 1~2 JS 런타임 예외 없음", jsErrors.length === 0, jsErrors.join("; ").slice(0, 200));

    await closeBrowser();

    // =========================================================
    // 시나리오 3: file:// 오프라인 단독 실행 안정성
    // =========================================================
    const l2 = await launchBrowser(browserPath, udd2);
    proc = l2.proc;
    cdp = await createCdp(l2.wsUrl);
    const t2 = await cdp.send("Target.createTarget", { url: "about:blank" });
    const sId2 = (await cdp.send("Target.attachToTarget", { targetId: t2.targetId, flatten: true })).sessionId;
    await cdp.send("Page.enable", {}, sId2);
    await cdp.send("Runtime.enable", {}, sId2);
    const fileErrs = [];
    cdp.onEvent((m) => { if (m.method === "Runtime.exceptionThrown") fileErrs.push(JSON.stringify(m.params)); });

    const lp2 = cdp.waitEvent("Page.loadEventFired");
    await cdp.send("Page.navigate", { url: pathToFileURL(HTML_PATH).href }, sId2);
    await lp2;
    const fInfo = await evalJs(cdp, sId2, `(async () => {
      const dl = Date.now() + 15000;
      while (!window.__ready) { if (Date.now() > dl) throw new Error("ready timeout"); await new Promise(r => setTimeout(r, 25)); }
      return { ready: window.__ready, refInfo: document.getElementById("refInfo").textContent };
    })()`);
    check("시나리오 3: file:// 오프라인 직접 실행 및 JS 오류 없음",
      fInfo.ready && fInfo.refInfo.includes("31종") && fileErrs.length === 0,
      JSON.stringify({ ...fInfo, errs: fileErrs.length }));
  } finally {
    await closeBrowser();
    srv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n== E2E 테스트 결과: ${passed}/${results.length} 통과 ==`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});