// 이미지→PDF (1.0.15) E2E 테스트 (Pure Node + Chrome CDP: exe 경로 모의 + 브라우저 경로)
// 사용법: node pdf-tool/tests/test_img2pdf.mjs
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const HTML_PATH = path.join(ROOT, "app", "src", "index.html");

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
        waitEvent(method, timeoutMs = 60000) {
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
      reject(new Error(`브라우저가 예기치 않게 종료됨 (code ${code})\n${stderr}`));
    });
  });
}

async function evalJs(cdp, sessionId, expression) {
  const res = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId
  );
  if (res.exceptionDetails) {
    throw new Error("JS 예외: " + JSON.stringify(res.exceptionDetails));
  }
  return res.result ? res.result.value : undefined;
}

async function waitFor(cdp, sessionId, fnExpr, timeoutMs = 20000) {
  const ok = await evalJs(
    cdp,
    sessionId,
    `(async () => {
      const deadline = Date.now() + ${timeoutMs};
      while (!(${fnExpr})) {
        if (Date.now() > deadline) return false;
        await new Promise(r => setTimeout(r, 40));
      }
      return true;
    })()`
  );
  if (!ok) throw new Error(`waitFor 시간 초과: ${fnExpr}`);
}

function makeBmp(w, h, r = 20, g = 90, b = 200) {
  const rowSize = Math.floor((w * 3 + 3) / 4) * 4;
  const imgSize = rowSize * h;
  const buf = Buffer.alloc(54 + imgSize);
  buf.write("BM", 0);
  buf.writeUInt32LE(54 + imgSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(imgSize, 34);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = 54 + y * rowSize + x * 3;
      buf[o] = b;
      buf[o + 1] = g;
      buf[o + 2] = r;
    }
  }
  return buf;
}

function makeGif(w, h) {
  // Minimal valid GIF89a with 2-color global table & uncompressed LZW blocks
  const bytes = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    w & 0xff, (w >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff,
    0x80, 0x00, 0x00, // GCT 2 colors
    0x1e, 0x7d, 0x4f, // color 0: green
    0xff, 0xff, 0xff, // color 1: white
    0x2c, 0x00, 0x00, 0x00, 0x00,
    w & 0xff, (w >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff,
    0x00,
    0x02, // LZW min code size = 2 (clear=4, eoi=5)
  ];
  // Encode pixels using clear code (4) + 3-bit pixel 0s + EOI (5)
  const total = w * h;
  const codes = [4];
  for (let i = 0; i < total; i++) {
    codes.push(0);
    if ((i + 1) % 3 === 0 && i + 1 < total) codes.push(4);
  }
  codes.push(5);
  const packed = [];
  let bitBuf = 0, bitCnt = 0;
  for (const c of codes) {
    bitBuf |= c << bitCnt;
    bitCnt += 3;
    while (bitCnt >= 8) {
      packed.push(bitBuf & 0xff);
      bitBuf >>= 8;
      bitCnt -= 8;
    }
  }
  if (bitCnt > 0) packed.push(bitBuf & 0xff);
  for (let i = 0; i < packed.length; i += 255) {
    const chunk = packed.slice(i, i + 255);
    bytes.push(chunk.length, ...chunk);
  }
  bytes.push(0x00, 0x3b);
  return Buffer.from(bytes);
}

function injectExifOrientation(jpgBuf, orientation) {
  // Verify SOI FF D8
  if (jpgBuf[0] !== 0xff || jpgBuf[1] !== 0xd8) throw new Error("Invalid JPEG");
  const app1 = Buffer.from([
    0xff, 0xe1, 0x00, 0x22, // APP1, len=34
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // TIFF LE header
    0x01, 0x00, // 1 IFD entry
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation & 0xff, 0x00, 0x00, 0x00, // Orientation tag
    0x00, 0x00, 0x00, 0x00, // next IFD = 0
  ]);
  return Buffer.concat([jpgBuf.subarray(0, 2), app1, jpgBuf.subarray(2)]);
}

const NATIVE_MOCK = `(() => {
  const b64 = s => {
    const bin = atob(s);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  };
  window.__imgFiles = {};
  window.__openImgList = [];
  window.__written = {};
  window.__saveAns = null;
  window.__saveDefs = [];
  window.__openedPath = null;
  window.native = {
    pickFolder: async () => "C:\\\\out",
    openPdf: async () => null,
    openPdfs: async () => [],
    openImages: async () => window.__openImgList,
    saveDialog: async d => { window.__saveDefs.push(d); return window.__saveAns; },
    exists: async p => !!window.__written[p],
    readFile: async p => window.__written[p] || b64(window.__imgFiles[p]),
    writeFile: async (p, d) => { window.__written[p] = new Uint8Array(d); return true; },
    openPath: async p => { window.__openedPath = p; },
    join: (a, b) => a.replace(/[\\\\/]$/, "") + "\\\\" + b,
    pathForFile: () => null,
  };
})();`;

async function main() {
  const browserPath = findBrowser();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdftool-i2p-"));
  const userDataDir1 = path.join(tmpDir, "chrome-native");
  const userDataDir2 = path.join(tmpDir, "chrome-browser");
  fs.mkdirSync(userDataDir1, { recursive: true });
  fs.mkdirSync(userDataDir2, { recursive: true });

  let proc = null;
  let cdp = null;
  const pageUrl = pathToFileURL(HTML_PATH).href;

  try {
    // =========================================================
    // 1) exe 경로 모의 (window.native)
    // =========================================================
    {
      const launched = await launchBrowser(browserPath, userDataDir1);
      proc = launched.proc;
      cdp = await createCdpClient(launched.wsUrl);
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Runtime.enable", {}, sessionId);
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: NATIVE_MOCK }, sessionId);

      const pageErrors = [];
      cdp.onEvent((msg) => {
        if (msg.method === "Runtime.exceptionDetails" || msg.method === "Runtime.exceptionThrown") {
          pageErrors.push(JSON.stringify(msg.params));
        }
      });

      const loadDone = cdp.waitEvent("Page.loadEventFired", 60000);
      await cdp.send("Page.navigate", { url: pageUrl }, sessionId);
      await loadDone;
      await waitFor(cdp, sessionId, "window.__ready === true", 60000);

      // 1. 헤더/버전 확인
      const initInfo = await evalJs(cdp, sessionId, `(() => ({
        btnText: $("#openI2p").textContent.trim(),
        btnVisible: $("#openI2p").offsetParent !== null,
        footer: $("footer").innerText.trim(),
        viewerZ: getComputedStyle($("#viewer")).zIndex,
      }))()`);
      check("헤더에 🖼 이미지→PDF 버튼 표시", initInfo.btnVisible && initInfo.btnText.includes("이미지→PDF"), JSON.stringify(initInfo));
      check("하단 버전 1.0.16 표시", initInfo.footer.includes("버전 1.0.16 · 최종 수정 2026-12-26"), initInfo.footer);
      check("#viewer z-index가 모달(28)보다 높음", Number(initInfo.viewerZ) >= 35, initInfo.viewerZ);

      // 2. 모달 열기/닫기 및 초기 상태
      const modalInit = await evalJs(cdp, sessionId, `(() => {
        $("#openI2p").click();
        return {
          shown: i2pShown(),
          emptyShown: $("#i2pEmpty").style.display !== "none",
          runDisabled: $("#i2pRun").disabled,
          size: $("#i2pSize").value,
          orient: $("#i2pOrient").value,
          margin: $("#i2pMargin").value,
        };
      })()`);
      check("이미지→PDF 창 열림·초기 상태", modalInit.shown && modalInit.emptyShown && modalInit.runDisabled && modalInit.size === "a4" && modalInit.orient === "auto" && modalInit.margin === "0", JSON.stringify(modalInit));

      // 3. 테스트 이미지 생성 및 native.openImages로 추가
      const bmpB64 = makeBmp(100, 80, 20, 90, 200).toString("base64");
      const gifB64 = makeGif(80, 60).toString("base64");
      const badB64 = Buffer.from("not an image at all", "utf8").toString("base64");

      // 브라우저 캔버스로 PNG/JPG/WebP 생성 후 EXIF=6 주입
      const genJpgRawB64 = await evalJs(cdp, sessionId, `(async () => {
        const mk = async (w, h, mime, alpha) => {
          const c = document.createElement("canvas"); c.width = w; c.height = h;
          const x = c.getContext("2d");
          if (!alpha) { x.fillStyle = "#ffffff"; x.fillRect(0, 0, w, h); }
          x.fillStyle = "#1f5fbf"; x.fillRect(10, 10, w - 20, h - 20);
          x.fillStyle = "#e03a3a"; x.fillRect(20, 20, 40, 40);
          const b = await new Promise(r => c.toBlob(r, mime, 0.9));
          const u = new Uint8Array(await b.arrayBuffer());
          let bin = ""; for (let i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
          return btoa(bin);
        };
        return {
          pngPort: await mk(200, 300, "image/png", true),
          jpgLand: await mk(320, 180, "image/jpeg", false),
          jpgForExif: await mk(300, 200, "image/jpeg", false),
          webp: await mk(240, 160, "image/webp", false),
        };
      })()`);

      const exif6Buf = injectExifOrientation(Buffer.from(genJpgRawB64.jpgForExif, "base64"), 6);
      const exif6B64 = exif6Buf.toString("base64");

      // 파일 저장 (브라우저 경로 테스트용으로도 쓰기 위해 tmpDir에 png/jpg 저장)
      fs.writeFileSync(path.join(tmpDir, "solo.png"), Buffer.from(genJpgRawB64.pngPort, "base64"));
      fs.writeFileSync(path.join(tmpDir, "second.jpg"), Buffer.from(genJpgRawB64.jpgLand, "base64"));

      await evalJs(cdp, sessionId, `(() => {
        window.__imgFiles["C:\\\\img\\\\img10_port.png"] = ${JSON.stringify(genJpgRawB64.pngPort)};
        window.__imgFiles["C:\\\\img\\\\img2_land.jpg"] = ${JSON.stringify(genJpgRawB64.jpgLand)};
        window.__imgFiles["C:\\\\img\\\\exif6.jpg"] = ${JSON.stringify(exif6B64)};
        window.__imgFiles["C:\\\\img\\\\pic.webp"] = ${JSON.stringify(genJpgRawB64.webp)};
        window.__imgFiles["C:\\\\img\\\\pic.bmp"] = ${JSON.stringify(bmpB64)};
        window.__imgFiles["C:\\\\img\\\\pic.gif"] = ${JSON.stringify(gifB64)};
        window.__imgFiles["C:\\\\img\\\\bad.txt"] = ${JSON.stringify(badB64)};
        window.__openImgList = [
          "C:\\\\img\\\\img10_port.png",
          "C:\\\\img\\\\img2_land.jpg",
          "C:\\\\img\\\\exif6.jpg",
          "C:\\\\img\\\\pic.webp",
          "C:\\\\img\\\\pic.bmp",
          "C:\\\\img\\\\pic.gif",
          "C:\\\\img\\\\bad.txt"
        ];
        $("#i2pAdd").click();
      })()`);
      await waitFor(cdp, sessionId, "I2P.items.length === 6 && $('#i2pMsg').textContent.includes('bad.txt')", 20000);

      const addedState = await evalJs(cdp, sessionId, `(() => ({
        count: I2P.items.length,
        msg: $("#i2pMsg").textContent,
        sum: $("#i2pSum").textContent,
        outName: $("#i2pName").value,
        runEnabled: !$("#i2pRun").disabled,
        exifItem: (() => { const x = I2P.items.find(i => i.name === "exif6.jpg"); return { w: x.w, h: x.h, exifOri: x.exifOri }; })(),
        thumbsOk: I2P.items.every(i => i.thumb.startsWith("data:image/jpeg")),
      }))()`);
      check("미지원 파일(bad.txt) 제외 안내 및 6종(PNG·JPG·WebP·BMP·GIF) 추가", addedState.count === 6 && addedState.msg.includes("bad.txt") && addedState.runEnabled && addedState.thumbsOk, JSON.stringify(addedState));
      check("EXIF Orientation=6 JPEG가 세로(200×300)로 보정 인식됨", addedState.exifItem.exifOri === 6 && addedState.exifItem.w === 200 && addedState.exifItem.h === 300, JSON.stringify(addedState.exifItem));
      check("기본 저장 파일명 2개 이상(img10_port_모음.pdf) 및 요약 표시", addedState.outName === "img10_port_모음.pdf" && addedState.sum.includes("이미지 6개") && addedState.sum.includes("결과 PDF 6쪽"), JSON.stringify(addedState));

      // 4. 회전 ⟳ 및 썸네일 크게 보기 + Esc 처리
      await evalJs(cdp, sessionId, `$("#i2pTbl tbody tr:nth-child(2) button[data-a=rot]").click()`);
      await waitFor(cdp, sessionId, "I2P.items[1].rot === 90", 10000);
      const rotState = await evalJs(cdp, sessionId, `({
        rot: I2P.items[1].rot,
        dimText: $("#i2pTbl tbody tr:nth-child(2) td.dim").textContent.trim(),
      })`);
      check("회전(⟳) 클릭 시 90° 반영 및 치수 180 × 320 표시", rotState.rot === 90 && rotState.dimText.includes("180 × 320"), JSON.stringify(rotState));

      // 썸네일 클릭 -> #viewer 열림 -> Esc로 #viewer만 닫힘
      await evalJs(cdp, sessionId, `$("#i2pTbl tbody tr:nth-child(2) td.th img").click()`);
      await waitFor(cdp, sessionId, "$('#viewer').style.display === 'flex'", 10000);
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
      await waitFor(cdp, sessionId, "$('#viewer').style.display === 'none'", 5000);
      const afterViewerEsc = await evalJs(cdp, sessionId, `({ viewer: $("#viewer").style.display, modalShown: i2pShown() })`);
      check("미리보기(#viewer) 열린 상태에서 Esc 누르면 #viewer만 닫히고 모달 유지", afterViewerEsc.viewer === "none" && afterViewerEsc.modalShown === true, JSON.stringify(afterViewerEsc));

      // 원상복구(회전 270도 더 돌려 0도로? 아님 그냥 테스트용으로 3번 더 돌려 0도 복귀하자)
      for (let r = 0; r < 3; r++) {
        await evalJs(cdp, sessionId, `$("#i2pTbl tbody tr:nth-child(2) button[data-a=rot]").click()`);
        await waitFor(cdp, sessionId, `I2P.items[1].rot === ${((r + 2) * 90) % 360}`, 5000);
      }

      // 5. 순서 변경: ▲/▼, i2pMove, 이름순 정렬
      await evalJs(cdp, sessionId, `$("#i2pTbl tbody tr:nth-child(1) button[data-a=down]").click()`);
      const afterDown = await evalJs(cdp, sessionId, `I2P.items.slice(0,2).map(i=>i.name).join(",")`);
      check("▼ 내리기 순서 변경", afterDown === "img2_land.jpg,img10_port.png", afterDown);

      await evalJs(cdp, sessionId, `i2pMove(I2P.items[5].id, I2P.items[0].id, false)`);
      const afterMove = await evalJs(cdp, sessionId, `I2P.items[0].name`);
      check("i2pMove 끌기 순서 변경", afterMove === "pic.gif", afterMove);

      await evalJs(cdp, sessionId, `$("#i2pSortName").click()`);
      const afterSort = await evalJs(cdp, sessionId, `I2P.items.map(i=>i.name).join(",")`);
      // numeric: img2_land.jpg comes before img10_port.png
      check("이름순 정렬 (자연 숫자 정렬: img2_land.jpg < img10_port.png)", afterSort.indexOf("img2_land.jpg") < afterSort.indexOf("img10_port.png"), afterSort);

      // 6. 파일명 직접 입력 유지 및 기본값 복원
      await evalJs(cdp, sessionId, `(() => {
        $("#i2pName").value = "custom_out";
        $("#i2pName").dispatchEvent(new Event("input"));
        $("#i2pTbl tbody tr:nth-child(1) button[data-a=down]").click();
      })()`);
      const keptCustom = await evalJs(cdp, sessionId, `$("#i2pName").value`);
      await evalJs(cdp, sessionId, `$("#i2pNameReset").click()`);
      const resetName = await evalJs(cdp, sessionId, `$("#i2pName").value`);
      check("직접 입력한 저장 파일명 유지 및 기본값 버튼 복원", keptCustom === "custom_out" && resetName.endsWith("_모음.pdf"), JSON.stringify({ keptCustom, resetName }));

      // 다시 이름순 정렬해서 순서 확정 (exif6.jpg, img2_land.jpg, img10_port.png, pic.bmp, pic.gif, pic.webp)
      await evalJs(cdp, sessionId, `$("#i2pSortName").click()`);

      // 7. 저장 취소 시 아무것도 안 씀
      await evalJs(cdp, sessionId, `window.__saveAns = null; $("#i2pRun").click()`);
      await waitFor(cdp, sessionId, "window.__saveDefs.length === 1", 5000);
      const cancelWriteCount = await evalJs(cdp, sessionId, `Object.keys(window.__written).length`);
      check("저장 창 취소 시 파일 쓰기 없음", cancelWriteCount === 0);

      // 8. A4 + 자동 방향 + 여백 없음 변환 & pdfjsLib 검증 + 확장자 자동 추가
      await evalJs(cdp, sessionId, `window.__saveAns = "C:\\\\out\\\\res_a4_auto"; $("#i2pRun").click()`);
      await waitFor(cdp, sessionId, "!!window.__written['C:\\\\out\\\\res_a4_auto.pdf'] && !I2P.busy", 30000);
      const a4Verify = await evalJs(cdp, sessionId, `(async () => {
        const bytes = window.__written["C:\\\\out\\\\res_a4_auto.pdf"];
        const doc = await pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
        const sizes = [];
        for (let p = 1; p <= doc.numPages; p++) {
          const pg = await doc.getPage(p);
          const vp = pg.getViewport({ scale: 1 });
          sizes.push({ name: I2P.items[p - 1].name, w: Math.round(vp.width), h: Math.round(vp.height) });
        }
        // 첫 페이지(exif6.jpg) 및 두번째 페이지(img2_land.jpg) 렌더링해 비백색 픽셀 확인
        const hasInk = async (pno) => {
          const pg = await doc.getPage(pno);
          const vp = pg.getViewport({ scale: 0.5 });
          const c = document.createElement("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
          await pg.render({ canvasContext: x, viewport: vp }).promise;
          const d = x.getImageData(0, 0, c.width, c.height).data;
          let cnt = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 245 || d[i+1] < 245 || d[i+2] < 245) cnt++;
          return cnt;
        };
        const ink1 = await hasInk(1), ink2 = await hasInk(2);
        doc.destroy();
        $("#i2pOpenDir").click();
        return { numPages: sizes.length, sizes, ink1, ink2, msg: $("#i2pMsg").textContent, opened: window.__openedPath };
      })()`);
      const sExif = a4Verify.sizes.find(s => s.name === "exif6.jpg");
      const sLand = a4Verify.sizes.find(s => s.name === "img2_land.jpg");
      const sPort = a4Verify.sizes.find(s => s.name === "img10_port.png");
      check(
        "A4 자동 방향 PDF 생성(6쪽, 세로/가로 맞춤, 내용 렌더링, .pdf 자동 추가, 폴더 열기)",
        a4Verify.numPages === 6 && sExif.w === 595 && sExif.h === 842 && sLand.w === 842 && sLand.h === 595 && sPort.w === 595 && sPort.h === 842 && a4Verify.ink1 > 500 && a4Verify.ink2 > 500 && a4Verify.opened === "C:\\out",
        JSON.stringify(a4Verify)
      );

      // 9. fit 옵션: 방향/여백 비활성 및 이미지 크기에 맞춤(iw*0.75 x ih*0.75)
      await evalJs(cdp, sessionId, `$("#i2pSize").value = "fit"; $("#i2pSize").dispatchEvent(new Event("change"));`);
      const fitDisabled = await evalJs(cdp, sessionId, `$("#i2pOrient").disabled && $("#i2pMargin").disabled`);
      await evalJs(cdp, sessionId, `window.__saveAns = "C:\\\\out\\\\res_fit.pdf"; $("#i2pRun").click()`);
      await waitFor(cdp, sessionId, "!!window.__written['C:\\\\out\\\\res_fit.pdf'] && !I2P.busy", 30000);
      const fitSizes = await evalJs(cdp, sessionId, `(async () => {
        const doc = await pdfjsLib.getDocument({ data: window.__written["C:\\\\out\\\\res_fit.pdf"].slice(0), isEvalSupported: false }).promise;
        const out = [];
        for (let p = 1; p <= doc.numPages; p++) {
          const vp = (await doc.getPage(p)).getViewport({ scale: 1 });
          out.push({ name: I2P.items[p - 1].name, w: Math.round(vp.width), h: Math.round(vp.height) });
        }
        doc.destroy();
        return out;
      })()`);
      const fLand = fitSizes.find(s => s.name === "img2_land.jpg"); // 320*0.75=240, 180*0.75=135
      const fExif = fitSizes.find(s => s.name === "exif6.jpg"); // 200*0.75=150, 300*0.75=225
      check("이미지 크기에 맞춤(fit) 옵션 동작 및 방향·여백 비활성", fitDisabled && fLand.w === 240 && fLand.h === 135 && fExif.w === 150 && fExif.h === 225, JSON.stringify({ fitDisabled, fitSizes }));

      // 10. Letter + 가로 + 10mm 여백
      await evalJs(cdp, sessionId, `(() => {
        $("#i2pSize").value = "letter"; $("#i2pSize").dispatchEvent(new Event("change"));
        $("#i2pOrient").value = "landscape";
        $("#i2pMargin").value = "10";
        window.__saveAns = "C:\\\\out\\\\res_letter.pdf";
        $("#i2pRun").click();
      })()`);
      await waitFor(cdp, sessionId, "!!window.__written['C:\\\\out\\\\res_letter.pdf'] && !I2P.busy", 30000);
      const letterSizes = await evalJs(cdp, sessionId, `(async () => {
        const doc = await pdfjsLib.getDocument({ data: window.__written["C:\\\\out\\\\res_letter.pdf"].slice(0), isEvalSupported: false }).promise;
        const out = [];
        for (let p = 1; p <= doc.numPages; p++) {
          const vp = (await doc.getPage(p)).getViewport({ scale: 1 });
          out.push({ w: Math.round(vp.width), h: Math.round(vp.height) });
        }
        doc.destroy();
        return out;
      })()`);
      check("Letter 가로 고정(792×612 pt)", letterSizes.length === 6 && letterSizes.every(s => s.w === 792 && s.h === 612), JSON.stringify(letterSizes));

      // 11. 1개만 남겼을 때 기본 파일명 (확장자만 제거, _모음 없음) + Esc로 닫기 + 기존 창 회귀
      await evalJs(cdp, sessionId, `(() => { I2P.items = [I2P.items[0]]; delete $("#i2pName").dataset.edited; i2pRender(); })()`);
      const singleName = await evalJs(cdp, sessionId, `$("#i2pName").value`);
      check("이미지 1개일 때 기본 파일명(_모음 없음)", !singleName.includes("_모음") && singleName.endsWith(".pdf"), singleName);

      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
      await waitFor(cdp, sessionId, "!i2pShown()", 5000);
      const modalClosedByEsc = await evalJs(cdp, sessionId, `!i2pShown()`);
      check("Esc로 이미지→PDF 창 닫힘", modalClosedByEsc);

      await evalJs(cdp, sessionId, `$("#openVw").click()`);
      const vw = await evalJs(cdp, sessionId, `vwShown()`);
      await evalJs(cdp, sessionId, `$("#vwClose").click()`);
      await evalJs(cdp, sessionId, `$("#openMg").click()`);
      const mg = await evalJs(cdp, sessionId, `mgShown()`);
      await evalJs(cdp, sessionId, `$("#mgClose").click()`);
      await evalJs(cdp, sessionId, `$("#openFm").click()`);
      await waitFor(cdp, sessionId, "$('#fmModal').classList.contains('show')", 10000);
      await evalJs(cdp, sessionId, `$("#fmClose").click()`);
      await evalJs(cdp, sessionId, `$("#openPw").click()`);
      const pw = await evalJs(cdp, sessionId, `$("#pwModal").classList.contains("show")`);
      await evalJs(cdp, sessionId, `$("#pwClose").click()`);
      const regressionOk = await evalJs(cdp, sessionId, `!vwShown() && !mgShown() && !$("#fmModal").classList.contains("show") && !$("#pwModal").classList.contains("show")`);
      check("기존 모달(미리보기·병합·서식·암호) 열기·닫기 회귀 정상", vw && mg && pw && regressionOk);
      check("exe 경로 JS 오류 없음", pageErrors.length === 0, pageErrors.join("; "));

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
    // 2) 브라우저 경로 (window.native 없음: <input type="file"> + download)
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

      // download() 캡처용 훅
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          window.__dlCalls = [];
          const origClick = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = function() {
            if (this.download) { window.__dlCalls.push({ name: this.download, href: this.href }); return; }
            return origClick.apply(this, arguments);
          };
          window.showSaveFilePicker = undefined;
        })();`,
      }, sessionId);

      const pageErrors = [];
      cdp.onEvent((msg) => {
        if (msg.method === "Runtime.exceptionDetails" || msg.method === "Runtime.exceptionThrown") {
          pageErrors.push(JSON.stringify(msg.params));
        }
      });

      const loadDone = cdp.waitEvent("Page.loadEventFired", 60000);
      await cdp.send("Page.navigate", { url: pageUrl }, sessionId);
      await loadDone;
      await waitFor(cdp, sessionId, "window.__ready === true", 60000);

      await evalJs(cdp, sessionId, `$("#openI2p").click()`);
      const doc = await cdp.send("DOM.getDocument", {}, sessionId);
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#i2pInput" }, sessionId);
      await cdp.send("DOM.setFileInputFiles", {
        nodeId,
        files: [path.join(tmpDir, "solo.png"), path.join(tmpDir, "second.jpg")],
      }, sessionId);
      await waitFor(cdp, sessionId, "I2P.items.length === 2", 20000);

      await evalJs(cdp, sessionId, `$("#i2pRun").click()`);
      await waitFor(cdp, sessionId, "window.__dlCalls.length === 1 && !I2P.busy", 20000);
      const brRes = await evalJs(cdp, sessionId, `(async () => {
        const dl = window.__dlCalls[0];
        const buf = new Uint8Array(await (await fetch(dl.href)).arrayBuffer());
        await ensurePdfJs();
        const doc = await pdfjsLib.getDocument({ data: buf, isEvalSupported: false }).promise;
        const pages = doc.numPages;
        doc.destroy();
        return { dlName: dl.name, pages, msg: $("#i2pMsg").textContent };
      })()`);
      check("브라우저 경로: 파일 입력 추가 및 내려받기 PDF(2쪽) 생성", brRes.dlName === "solo_모음.pdf" && brRes.pages === 2 && brRes.msg.includes("2쪽짜리"), JSON.stringify(brRes));
      check("브라우저 경로 JS 오류 없음", pageErrors.length === 0, pageErrors.join("; "));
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
