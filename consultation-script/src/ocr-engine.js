(function (root) {
  "use strict";
  const CS = (root.CS = root.CS || {});

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  function b64ToText(b64) {
    return new TextDecoder().decode(b64ToBytes(b64));
  }

  const loadedScripts = new Set();
  function loadScriptFile(relUrl) {
    if (loadedScripts.has(relUrl)) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = new URL(relUrl, location.href).href;
      s.onload = () => { loadedScripts.add(relUrl); res(); };
      s.onerror = () => rej(new Error(`라이브러리 로드 실패: ${relUrl}`));
      document.head.appendChild(s);
    });
  }

  let pdfjsLibCache = null;
  async function loadPdfJs() {
    if (pdfjsLibCache) return pdfjsLibCache;
    let lib = root.pdfjsLib || root["pdfjs-dist/build/pdf"];
    if (!lib) {
      await loadScriptFile("./libs/pdf.min.js");
      lib = root.pdfjsLib || root["pdfjs-dist/build/pdf"];
    }
    lib.GlobalWorkerOptions.workerSrc = new URL("./libs/pdf.worker.min.js", location.href).href;
    pdfjsLibCache = lib;
    return lib;
  }

  let zipLibLoaded = false;
  async function loadZipLib() {
    if (zipLibLoaded && root.zip) return root.zip;
    if (!root.zip) {
      await loadScriptFile("./libs/zip.min.js");
    }
    if (!root.zip) throw new Error("ZIP 라이브러리를 불러올 수 없습니다.");
    if (root.zip.configure) root.zip.configure({ useWebWorkers: false });
    zipLibLoaded = true;
    return root.zip;
  }

  let ocrWorker = null;
  let ocrInit = null;
  async function getOcr() {
    if (ocrWorker) return ocrWorker;
    if (ocrInit) return ocrInit;
    ocrInit = (async () => {
      if (!root.Tesseract) await loadScriptFile("./libs/tesseract.min.js");
      if (!root.KOR_B64) await loadScriptFile("./libs/kor.traineddata.js");
      const workerPath = new URL("./libs/tesseract-worker.js", location.href).href;
      const w = await root.Tesseract.createWorker(
        [{ code: "kor", data: b64ToBytes(root.KOR_B64) }],
        1,
        {
          workerPath,
          corePath: "embedded.js",
          workerBlobURL: false,
          cacheMethod: "none",
          gzip: true,
          logger: () => {},
        }
      );
      ocrWorker = w;
      return w;
    })();
    return ocrInit;
  }

  /* ---------- 고해상도 렌더링 + 자동 기울기 보정 ---------- */
  function canvasToGray(canvas) {
    const w = canvas.width, h = canvas.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const d = ctx.getImageData(0, 0, w, h).data;
    const g = new Uint8Array(w * h);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) {
      g[j] = ((d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000) | 0;
    }
    return g;
  }

  function rotateCanvas(src, deg) {
    if (Math.abs(deg) < 0.20) return src;
    const c = document.createElement("canvas");
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.translate(c.width / 2, c.height / 2);
    // deskewAngle returns angle where rotating binary by +deg aligns rows horizontally
    ctx.rotate((-deg * Math.PI) / 180);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
    return c;
  }

  async function renderPageHighRes(page, targetW = 2200, rot = 0) {
    const v0 = page.getViewport({ scale: 1, rotation: page.rotate + rot });
    const vp = page.getViewport({ scale: targetW / v0.width, rotation: page.rotate + rot });
    let c = document.createElement("canvas");
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

    // 저해상도에서 광역·정밀 기울기 각도 추정 후 고해상도 캔버스 보정
    let g = canvasToGray(c);
    const { binarize, poolBin, deskewAngle } = CS.classifier;
    const P1 = poolBin(binarize(g), c.width, c.height);
    const P2 = P1.w > 900 ? poolBin(P1.b, P1.w, P1.h) : P1;
    const angle = deskewAngle(P2.b, P2.w, P2.h, { maxDeg: 7, coarseStep: 0.5, fineStep: 0.05 });
    if (Math.abs(angle) >= 0.20) {
      c = rotateCanvas(c, angle);
      g = canvasToGray(c);
    }
    const bin = binarize(g, 195);
    return { canvas: c, gray: g, bin, w: c.width, h: c.height, angle };
  }

  /* ---------- 표 가로선 검출 및 기준 서식 아핀 정렬 ---------- */
  function detectFullHorizontalLines(bin, w, h, minSpanRatio = 0.72) {
    const lines = [];
    const minRun = w * minSpanRatio;
    const maxGap = Math.max(4, Math.round(w * 0.0045));
    const yStart = Math.round(h * 0.025);
    const yEnd = Math.round(h * 0.965);
    const maxBandThick = Math.max(18, Math.round(h * 0.008));

    for (let y = yStart; y < yEnd; y++) {
      let run = 0, darkRun = 0, gap = 0, x0 = 0;
      let bestRun = 0, bestDark = 0, bestX0 = 0, bestX1 = 0;
      const row = y * w;
      const rowUp = y > 0 ? (y - 1) * w : row;
      const rowDn = y < h - 1 ? (y + 1) * w : row;
      for (let x = 0; x <= w; x++) {
        const hit = x < w && (bin[row + x] || bin[rowUp + x] || bin[rowDn + x]);
        if (hit) {
          if (run === 0) x0 = x;
          run++;
          darkRun++;
          gap = 0;
        } else if (run > 0 && gap < maxGap && x < w) {
          gap++;
          run++;
        } else {
          const eff = run - gap;
          if (eff > bestRun) {
            bestRun = eff;
            bestDark = darkRun;
            bestX0 = x0;
            bestX1 = x - gap - 1;
          }
          run = 0;
          darkRun = 0;
          gap = 0;
        }
      }
      if (bestRun >= minRun && bestDark / bestRun >= 0.72) {
        if (!lines.length || y - lines[lines.length - 1].yMax > Math.max(5, Math.round(h * 0.004))) {
          lines.push({ yMin: y, yMax: y, x0: bestX0, x1: bestX1, span: bestRun });
        } else {
          const last = lines[lines.length - 1];
          last.yMax = y;
          last.x0 = Math.min(last.x0, bestX0);
          last.x1 = Math.max(last.x1, bestX1);
          last.span = Math.max(last.span, bestRun);
        }
      }
    }
    return lines
      .filter((l) => {
        // 스캐너 가장자리 두꺼운 검은 음영 및 전체 폭 경계선 제외
        if (l.yMax - l.yMin > maxBandThick) return false;
        const nx0 = l.x0 / w, nx1 = l.x1 / w;
        if (nx0 < 0.005 && nx1 > 0.995) return false;
        return true;
      })
      .map((l) => ({
        y: (l.yMin + l.yMax) / 2 / h,
        x0: l.x0 / w,
        x1: l.x1 / w,
        span: l.span / w,
      }));
  }

  function fitTableTransform(bin, w, h, refAnchorsY, refX0 = 0.0475, refX1 = 0.9525, minSpanRatio = 0.88) {
    const identity = { ax: 1, bx: 0, ay: 1, by: 0, inliers: 0, aligned: false };
    if (!refAnchorsY || refAnchorsY.length < 2) return identity;

    // 스캔 축소(최대 ~20% 축소)에도 표 가로선을 놓치지 않도록 적응형 최소 폭 적용
    const refSpan = refX1 - refX0;
    const effectiveMinSpan = Math.min(minSpanRatio, Math.max(0.55, refSpan * 0.76));
    const det = detectFullHorizontalLines(bin, w, h, effectiveMinSpan);
    if (det.length < 2) return identity;

    const runMatch = (maxAspectDiff) => {
      let bestPairs = [];
      let bestErr = Infinity;
      const tol = 0.008;

      for (let i = 0; i < det.length; i++) {
        for (let j = i + 1; j < det.length; j++) {
          // 같은 외곽 표에 속한 가로선은 좌우 끝선(x0, x1)이 유사해야 함
          if (Math.abs(det[i].x0 - det[j].x0) > 0.04 || Math.abs(det[i].x1 - det[j].x1) > 0.04) continue;
          const dyDet = det[j].y - det[i].y;
          if (dyDet < 0.10) continue;
          const pairX0 = (det[i].x0 + det[j].x0) * 0.5;
          const pairX1 = (det[i].x1 + det[j].x1) * 0.5;
          const estAx = (pairX1 - pairX0) / refSpan;
          if (estAx < 0.76 || estAx > 1.22) continue;

          for (let p = 0; p < refAnchorsY.length; p++) {
            for (let q = p + 1; q < refAnchorsY.length; q++) {
              const dyRef = refAnchorsY[q] - refAnchorsY[p];
              if (dyRef < 0.10) continue;
              const ay = dyDet / dyRef;
              if (ay < 0.76 || ay > 1.22) continue;
              // 스캔은 가로·세로 축척이 거의 동일하므로 비등방 왜곡 후보 배제
              if (Math.abs(ay - estAx) > maxAspectDiff * estAx) continue;
              const by = det[i].y - ay * refAnchorsY[p];
              if (Math.abs(by) > 0.16) continue;

              const matched = [];
              let errSum = 0;
              for (const ry of refAnchorsY) {
                const pred = ay * ry + by;
                let bestD = null, bestDiff = tol;
                for (const d of det) {
                  if (Math.abs(d.x0 - pairX0) > 0.045 || Math.abs(d.x1 - pairX1) > 0.045) continue;
                  const diff = Math.abs(d.y - pred);
                  if (diff < bestDiff) { bestDiff = diff; bestD = d; }
                }
                if (bestD) { matched.push({ ry, d: bestD }); errSum += bestDiff; }
              }
              const cost = errSum + 0.15 * Math.abs(ay - estAx) + 0.04 * Math.abs(ay - 1) + 0.04 * Math.abs(by);
              if (
                matched.length > bestPairs.length ||
                (matched.length === bestPairs.length && cost < bestErr)
              ) {
                bestPairs = matched;
                bestErr = cost;
              }
            }
          }
        }
      }
      return bestPairs;
    };

    // 1차: 등방 축척(가로·세로 비율 차 2.2% 이내) 우선 매칭 → 실패 시 6%까지 완화
    let bestPairs = runMatch(0.022);
    if (bestPairs.length < Math.min(3, refAnchorsY.length)) {
      const relaxed = runMatch(0.06);
      if (relaxed.length > bestPairs.length) bestPairs = relaxed;
    }

    if (bestPairs.length < 2) return identity;

    // 최소제곱법으로 ay, by 정밀 보정
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    const n = bestPairs.length;
    for (const m of bestPairs) {
      sx += m.ry; sy += m.d.y; sxx += m.ry * m.ry; sxy += m.ry * m.d.y;
    }
    const denom = n * sxx - sx * sx;
    if (Math.abs(denom) < 1e-9) return identity;
    const ay = (n * sxy - sx * sy) / denom;
    const by = (sy - ay * sx) / n;

    // 가로 좌우 끝선 중앙값으로 ax, bx 산출
    const x0s = bestPairs.map((m) => m.d.x0).sort((a, b) => a - b);
    const x1s = bestPairs.map((m) => m.d.x1).sort((a, b) => a - b);
    const medX0 = x0s[x0s.length >> 1];
    const medX1 = x1s[x1s.length >> 1];
    let ax = (medX1 - medX0) / refSpan;
    let bx = medX0 - ax * refX0;
    if (ax < 0.76 || ax > 1.22 || Math.abs(bx) > 0.16) {
      ax = ay;
      bx = 0.5 * (1 - ax);
    }
    return { ax, bx, ay, by, inliers: n, aligned: true };
  }

  function mapRect(rect, tf) {
    return {
      x: tf.ax * rect.x + tf.bx,
      y: tf.ay * rect.y + tf.by,
      w: tf.ax * rect.w,
      h: tf.ay * rect.h,
    };
  }

  /* ---------- 셀 전처리: 표선 제거 · 빈 셀 판별 · 고해상도 확대 ---------- */
  function measureInkInRect(bin, w, h, rect, insetPx = 3) {
    const x0 = Math.max(0, Math.round(rect.x * w) + insetPx);
    const y0 = Math.max(0, Math.round(rect.y * h) + insetPx);
    const x1 = Math.min(w - 1, Math.round((rect.x + rect.w) * w) - insetPx);
    const y1 = Math.min(h - 1, Math.round((rect.y + rect.h) * h) - insetPx);
    if (x1 <= x0 + 2 || y1 <= y0 + 2) return { inkRatio: 0, count: 0, area: 0 };
    let count = 0;
    const area = (x1 - x0 + 1) * (y1 - y0 + 1);
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        if (bin[row + x]) count++;
      }
    }
    return { inkRatio: count / area, count, area };
  }

  function stripBorderLinesInCanvas(canvas) {
    const w = canvas.width, h = canvas.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const isDark = (x, y) => {
      const i = (y * w + x) * 4;
      return d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114 < 185;
    };
    const whiten = (x, y) => {
      const i = (y * w + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = 255;
    };
    // 가장자리 18% 대역의 긴 가로선 제거
    const edgeY = Math.max(4, Math.round(h * 0.18));
    for (let y = 0; y < h; y++) {
      if (y > edgeY && y < h - edgeY) continue;
      let run = 0;
      for (let x = 0; x <= w; x++) {
        if (x < w && isDark(x, y)) run++;
        else {
          if (run >= w * 0.55) {
            for (let k = x - run; k < x; k++) whiten(k, y);
          }
          run = 0;
        }
      }
    }
    // 가장자리 15% 대역의 긴 세로선 제거
    const edgeX = Math.max(4, Math.round(w * 0.15));
    for (let x = 0; x < w; x++) {
      if (x > edgeX && x < w - edgeX) continue;
      let run = 0;
      for (let y = 0; y <= h; y++) {
        if (y < h && isDark(x, y)) run++;
        else {
          if (run >= h * 0.55) {
            for (let k = y - run; k < y; k++) whiten(x, k);
          }
          run = 0;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  function cropRectForOcr(pageRender, normRect, opts = {}) {
    const { insetPx = 4, minInk = 0.0035, minHeight = 96, pad = 28, stripLines = true } = opts;
    const { canvas: src, bin, w: W, h: H } = pageRender;
    const x0 = Math.max(0, Math.round(normRect.x * W) + insetPx);
    const y0 = Math.max(0, Math.round(normRect.y * H) + insetPx);
    const x1 = Math.min(W, Math.round((normRect.x + normRect.w) * W) - insetPx);
    const y1 = Math.min(H, Math.round((normRect.y + normRect.h) * H) - insetPx);
    const cw = x1 - x0, ch = y1 - y0;
    if (cw < 8 || ch < 6) return { empty: true, inkRatio: 0, canvas: null };

    // 잉크 밀도 사전 확인 (빈 셀 OCR 스킵)
    let dark = 0;
    const area = cw * ch;
    for (let y = y0; y < y1; y++) {
      const row = y * W;
      for (let x = x0; x < x1; x++) if (bin[row + x]) dark++;
    }
    const inkRatio = dark / area;
    if (inkRatio < minInk || dark < 18) return { empty: true, inkRatio, canvas: null };

    const raw = document.createElement("canvas");
    raw.width = cw;
    raw.height = ch;
    const rctx = raw.getContext("2d", { willReadFrequently: true });
    rctx.fillStyle = "#fff";
    rctx.fillRect(0, 0, cw, ch);
    rctx.drawImage(src, x0, y0, cw, ch, 0, 0, cw, ch);
    if (stripLines) stripBorderLinesInCanvas(raw);

    const scale = ch < minHeight ? Math.min(3, minHeight / ch) : 1;
    const out = document.createElement("canvas");
    out.width = Math.round(cw * scale) + pad * 2;
    out.height = Math.round(ch * scale) + pad * 2;
    const octx = out.getContext("2d", { willReadFrequently: true });
    octx.fillStyle = "#fff";
    octx.fillRect(0, 0, out.width, out.height);
    octx.imageSmoothingQuality = "high";
    octx.drawImage(raw, 0, 0, cw, ch, pad, pad, Math.round(cw * scale), Math.round(ch * scale));
    return { empty: false, inkRatio, canvas: out };
  }

  /* ---------- 표선 전체 제거 (계약사실확인원 등 격자 문서용) ---------- */
  function removeGridLinesFromCanvas(srcCanvas, minHFrac = 0.14, minVFrac = 0.08) {
    const w = srcCanvas.width, h = srcCanvas.height;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const dark = new Uint8Array(w * h);
    for (let i = 0, j = 0; j < dark.length; i += 4, j++) {
      dark[j] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114 < 180 ? 1 : 0;
    }
    const mask = new Uint8Array(w * h);
    const minH = Math.max(40, Math.round(w * minHFrac));
    const minV = Math.max(40, Math.round(h * minVFrac));
    const maxThick = Math.max(4, Math.round(h * 0.004));

    // 얇은 가로선 탐지
    for (let y = 0; y < h; y++) {
      let run = 0;
      for (let x = 0; x <= w; x++) {
        if (x < w && dark[y * w + x]) run++;
        else {
          if (run >= minH) {
            for (let k = x - run; k < x; k++) {
              // 수직 두께가 얇을 때만 표선으로 마스킹 (글자 획 보호)
              let up = 0, dn = 0;
              while (y - up - 1 >= 0 && dark[(y - up - 1) * w + k] && up <= maxThick) up++;
              while (y + dn + 1 < h && dark[(y + dn + 1) * w + k] && dn <= maxThick) dn++;
              if (up + dn + 1 <= maxThick) mask[y * w + k] = 1;
            }
          }
          run = 0;
        }
      }
    }
    // 얇은 세로선 탐지
    for (let x = 0; x < w; x++) {
      let run = 0;
      for (let y = 0; y <= h; y++) {
        if (y < h && dark[y * w + x]) run++;
        else {
          if (run >= minV) {
            for (let k = y - run; k < y; k++) {
              let lf = 0, rt = 0;
              while (x - lf - 1 >= 0 && dark[k * w + (x - lf - 1)] && lf <= maxThick) lf++;
              while (x + rt + 1 < w && dark[k * w + (x + rt + 1)] && rt <= maxThick) rt++;
              if (lf + rt + 1 <= maxThick) mask[k * w + x] = 1;
            }
          }
          run = 0;
        }
      }
    }
    for (let j = 0; j < mask.length; j++) {
      if (mask[j]) {
        const i = j * 4;
        d[i] = d[i + 1] = d[i + 2] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  /* ---------- PDF 텍스트 층 정밀 추출 ---------- */
  async function extractPageTextItems(page, rot = 0) {
    const vp = page.getViewport({ scale: 1, rotation: page.rotate + rot });
    const tc = await page.getTextContent();
    const lib = pdfjsLibCache || root.pdfjsLib;
    return tc.items
      .filter((i) => i.str && i.str.trim())
      .map((i) => {
        const t = lib.Util.transform(vp.transform, i.transform);
        const h = Math.hypot(t[2], t[3]);
        return {
          s: i.str,
          x: t[4] / vp.width,
          y: (t[5] - h) / vp.height,
          y2: t[5] / vp.height,
          w: (i.width * (vp.scale || 1)) / vp.width,
          h: h / vp.height,
        };
      });
  }

  function textInRect(items, rect) {
    if (!items || !items.length) return "";
    const inside = items.filter((i) => {
      const cx = i.x + i.w / 2;
      const cy = i.y + i.h / 2;
      return cx >= rect.x && cx <= rect.x + rect.w && cy >= rect.y && cy <= rect.y + rect.h;
    });
    if (!inside.length) return "";
    // 줄 단위로 묶어 읽기 순서대로 결합
    inside.sort((a, b) => a.y - b.y || a.x - b.x);
    const lines = [];
    for (const it of inside) {
      const line = lines.find((L) => Math.abs(L.y - it.y) < Math.max(L.h, it.h) * 0.6);
      if (line) { line.items.push(it); line.h = Math.max(line.h, it.h); }
      else lines.push({ y: it.y, h: it.h, items: [it] });
    }
    return lines
      .map((L) => {
        L.items.sort((a, b) => a.x - b.x);
        let s = "", prev = null;
        for (const it of L.items) {
          if (prev && it.x - (prev.x + prev.w) > Math.max(prev.h, it.h) * 0.35) s += " ";
          s += it.s;
          prev = it;
        }
        return s.trim();
      })
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* ---------- 체크박스 [   ] 정밀 잉크 판독 ---------- */
  const CHECK_CHAR_RE = /[✓✔√VvO○●◎■□☑☒Xx×]/;

  function findBracketCol(bin, W, H, expX, y0, y1, searchHalf) {
    const startX = Math.max(0, expX - searchHalf);
    const endX = Math.min(W - 1, expX + searchHalf);
    const hSpan = Math.max(1, y1 - y0 + 1);
    let bestX = expX, bestScore = 0;
    for (let x = startX; x <= endX; x++) {
      let colSum = 0;
      for (let y = y0; y <= y1; y++) {
        if (bin[y * W + x]) colSum++;
      }
      const ratio = colSum / hSpan;
      if (ratio > bestScore) { bestScore = ratio; bestX = x; }
    }
    return bestScore >= 0.42 ? bestX : expX;
  }

  /* 2D 로컬 괄호 '[   ]' 쌍 정밀 탐색 (잔여 기울기·수직 오차 보정) */
  function findBracketPair(bin, W, H, expLx, expRx, y0, y1) {
    const expSpan = expRx - expLx;
    const boxH = Math.max(6, y1 - y0 + 1);
    const searchX = Math.max(8, Math.round(W * 0.009));
    const searchY = Math.max(8, Math.round(H * 0.0065));

    const padOut = 5;
    const px0 = Math.max(0, expLx - searchX);
    const px1 = Math.min(W - 1, expRx + searchX);
    const py0 = Math.max(0, y0 - searchY - padOut);
    const py1 = Math.min(H - 1, y1 + searchY + padOut);
    const pw = px1 - px0 + 1;
    const ph = py1 - py0 + 1;
    if (pw < 12 || ph < boxH + 2) {
      return { lx: expLx, rx: expRx, y0, y1, snapped: false };
    }

    // 열별 누적합 테이블로 수직 밀도를 O(1) 조회
    const pref = new Int32Array(pw * (ph + 1));
    for (let x = 0; x < pw; x++) {
      const colOff = x * (ph + 1);
      const gx = px0 + x;
      let acc = 0;
      for (let y = 0; y < ph; y++) {
        if (bin[(py0 + y) * W + gx]) acc++;
        pref[colOff + y + 1] = acc;
      }
    }
    const colSum = (gx, gy0, gy1) => {
      const lx = gx - px0;
      const a = Math.max(0, gy0 - py0);
      const b = Math.min(ph, gy1 - py0 + 1);
      if (b <= a) return 0;
      return pref[lx * (ph + 1) + b] - pref[lx * (ph + 1) + a];
    };

    const lxMin = Math.max(px0, expLx - searchX);
    const lxMax = Math.min(px1, expLx + searchX);
    const rxMin = Math.max(px0, expRx - searchX);
    const rxMax = Math.min(px1, expRx + searchX);
    const minSpan = Math.round(expSpan * 0.78);
    const maxSpan = Math.round(expSpan * 1.22);

    let bestScore = 0;
    let best = null;
    for (let dy = -searchY; dy <= searchY; dy += 2) {
      const cy0 = y0 + dy;
      const cy1 = y1 + dy;
      if (cy0 < py0 + padOut || cy1 > py1 - padOut) continue;

      // 왼쪽 '[' 후보 중 최고 열, 오른쪽 ']' 후보 중 최고 열 탐색
      let bestLx = -1, bestLs = 0;
      for (let x = lxMin; x <= lxMax; x++) {
        const inside = colSum(x, cy0, cy1) / boxH;
        if (inside < 0.48) continue;
        // 괄호 위·아래 바깥으로 길게 이어지는 표 세로선 감점
        const above = colSum(x, cy0 - padOut, cy0 - 2) / (padOut - 1);
        const below = colSum(x, cy1 + 2, cy1 + padOut) / (padOut - 1);
        const sc = inside - 0.35 * Math.max(above, below) - 0.004 * Math.abs(x - expLx);
        if (sc > bestLs) { bestLs = sc; bestLx = x; }
      }
      if (bestLx < 0) continue;

      let bestRx = -1, bestRs = 0;
      const rLo = Math.max(rxMin, bestLx + minSpan);
      const rHi = Math.min(rxMax, bestLx + maxSpan);
      for (let x = rLo; x <= rHi; x++) {
        const inside = colSum(x, cy0, cy1) / boxH;
        if (inside < 0.48) continue;
        const above = colSum(x, cy0 - padOut, cy0 - 2) / (padOut - 1);
        const below = colSum(x, cy1 + 2, cy1 + padOut) / (padOut - 1);
        const spanPen = 0.008 * Math.abs((x - bestLx) - expSpan);
        const sc = inside - 0.35 * Math.max(above, below) - spanPen;
        if (sc > bestRs) { bestRs = sc; bestRx = x; }
      }
      if (bestRx < 0) continue;

      const totalSc = bestLs + bestRs - 0.008 * Math.abs(dy);
      if (totalSc > bestScore) {
        bestScore = totalSc;
        best = { lx: bestLx, rx: bestRx, y0: cy0, y1: cy1, snapped: true };
      }
    }

    if (best && bestScore >= 1.05) return best;
    // 폴백: 기존 수평 1D 탐색
    const ls = findBracketCol(bin, W, H, expLx, y0, y1, Math.max(4, Math.round(W * 0.006)));
    const rs = findBracketCol(bin, W, H, expRx, y0, y1, Math.max(4, Math.round(W * 0.006)));
    return { lx: ls, rx: rs, y0, y1, snapped: false };
  }

  function measureCheckbox(pageRender, normBox, textItems = null) {
    const { bin, gray, w: W, h: H } = pageRender;
    // normBox: { lx: '[' 오른쪽 부근, rx: ']' 왼쪽 부근, y: 상단, h: 높이 }
    const expLx = Math.round(normBox.lx * W);
    const expRx = Math.round(normBox.rx * W);
    const expY0 = Math.max(0, Math.round(normBox.y * H));
    const expY1 = Math.min(H - 1, Math.round((normBox.y + normBox.h) * H));

    // 1) 텍스트 층에 체크 기호가 직접 들어 있는 경우 (전자 작성 PDF)
    if (textItems && textItems.length) {
      const innerRect = {
        x: normBox.lx + 0.001,
        y: normBox.y - 0.003,
        w: Math.max(0.005, normBox.rx - normBox.lx - 0.002),
        h: normBox.h + 0.006,
      };
      const t = textInRect(textItems, innerRect).replace(/[\[\]\s]/g, "");
      if (t && CHECK_CHAR_RE.test(t)) {
        return { checked: true, uncertain: false, score: 1.0, inkRatio: 1.0, source: "text" };
      }
    }

    // 2) 2D 로컬 괄호 '[   ]' 위치 보정 (잔여 기울기·수직 치우침 대응)
    const bp = findBracketPair(bin, W, H, expLx, expRx, expY0, expY1);
    const leftStroke = bp.lx;
    const rightStroke = bp.rx;
    const y0 = bp.y0;
    const y1 = bp.y1;

    // 괄호 세로획 및 안쪽 끝단(serif) 회피 여백
    const spanX = rightStroke - leftStroke;
    const spanY = y1 - y0;
    if (spanX < 10 || spanY < 6) {
      return { checked: false, uncertain: false, score: 0, inkRatio: 0, source: "image" };
    }
    const padX = Math.max(4, Math.round(spanX * 0.20));
    const ix0 = leftStroke + padX;
    const ix1 = rightStroke - padX;
    const iy0 = Math.min(y1 - 2, y0 + Math.max(2, Math.round(spanY * 0.14)));
    const iy1 = Math.max(iy0 + 2, y1 - Math.max(2, Math.round(spanY * 0.12)));

    const iw = ix1 - ix0 + 1;
    const ih = iy1 - iy0 + 1;
    if (iw <= 3 || ih <= 3) {
      return { checked: false, uncertain: false, score: 0, inkRatio: 0, source: "image" };
    }

    // 3) 로컬 종이 배경 밝기 기준 대비 임계값 산출 (스캔 음영·비침 오탐 방지)
    let localThresh = 195;
    if (gray && gray.length === W * H) {
      const hist = new Int32Array(256);
      let cnt = 0;
      const gy0 = Math.max(0, y0 - 6), gy1 = Math.min(H - 1, y1 + 6);
      const gx0 = Math.max(0, leftStroke - 6), gx1 = Math.min(W - 1, rightStroke + 6);
      for (let y = gy0; y <= gy1; y += 2) {
        const row = y * W;
        for (let x = gx0; x <= gx1; x += 2) { hist[gray[row + x]]++; cnt++; }
      }
      if (cnt > 0) {
        const target = cnt * 0.85;
        let acc = 0, bg = 240;
        for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) { bg = v; break; } }
        localThresh = Math.min(195, Math.max(120, bg - 36));
      }
    }

    // 4) 내부 픽셀 마스크 구성 + 표 가로선 통과 행 제외
    const mask = new Uint8Array(iw * ih);
    for (let y = iy0; y <= iy1; y++) {
      const row = y * W;
      let rowDark = 0;
      for (let x = ix0; x <= ix1; x++) {
        const isInk = bin[row + x] && (!gray || gray[row + x] <= localThresh);
        if (isInk) {
          mask[(y - iy0) * iw + (x - ix0)] = 1;
          rowDark++;
        }
      }
      // 박스 전체를 가로지르며 괄호 바깥까지 이어지는 표 가로선은 체크 표시에서 제외
      if (rowDark >= iw * 0.85) {
        let outDark = 0;
        for (let dx = 2; dx <= 8; dx++) {
          if (leftStroke - dx >= 0 && bin[row + leftStroke - dx]) outDark++;
          if (rightStroke + dx < W && bin[row + rightStroke + dx]) outDark++;
        }
        if (outDark >= 5) {
          for (let x = 0; x < iw; x++) mask[(y - iy0) * iw + x] = 0;
        }
      }
    }

    // 5) 8-연결 성분 필터링 (미세 먼지·스캔 점 노이즈 제거)
    const visited = new Uint8Array(iw * ih);
    const qx = new Int16Array(iw * ih);
    const qy = new Int16Array(iw * ih);
    let filteredDark = 0, maxComp = 0;
    for (let sy = 0; sy < ih; sy++) {
      for (let sx = 0; sx < iw; sx++) {
        const idx0 = sy * iw + sx;
        if (!mask[idx0] || visited[idx0]) continue;
        let head = 0, tail = 0;
        qx[tail] = sx; qy[tail] = sy; tail++;
        visited[idx0] = 1;
        let minX = sx, maxX = sx, minY = sy, maxY = sy;
        while (head < tail) {
          const cx = qx[head], cy = qy[head]; head++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          for (let ny = cy - 1; ny <= cy + 1; ny++) {
            if (ny < 0 || ny >= ih) continue;
            for (let nx = cx - 1; nx <= cx + 1; nx++) {
              if (nx < 0 || nx >= iw) continue;
              const nIdx = ny * iw + nx;
              if (mask[nIdx] && !visited[nIdx]) {
                visited[nIdx] = 1;
                qx[tail] = nx; qy[tail] = ny; tail++;
              }
            }
          }
        }
        const compSize = tail;
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (compSize >= 8 && (bw >= 3 || bh >= 3)) {
          filteredDark += compSize;
          if (compSize > maxComp) maxComp = compSize;
        }
      }
    }

    const area = iw * ih;
    const inkRatio = filteredDark / area;
    const checked = inkRatio >= 0.052 && filteredDark >= 18 && maxComp >= 12;
    const uncertain = !checked && inkRatio >= 0.025 && filteredDark >= 10 && maxComp >= 8;
    return {
      checked,
      uncertain,
      score: +inkRatio.toFixed(4),
      inkRatio: +inkRatio.toFixed(4),
      connectedDark: filteredDark,
      snapped: bp.snapped,
      boxPx: { x0: ix0, y0: iy0, x1: ix1, y1: iy1 },
      rect: { x: leftStroke / W, y: y0 / H, w: (rightStroke - leftStroke) / W, h: (y1 - y0) / H },
      source: "image",
    };
  }

  /* ---------- Tesseract OCR 호출 ---------- */
  async function ocrCanvas(canvas, psm = "7") {
    const w = await getOcr();
    await w.setParameters({ tessedit_pageseg_mode: String(psm) });
    const { data } = await w.recognize(canvas);
    return {
      text: (data && data.text ? data.text : "").trim(),
      confidence: data && typeof data.confidence === "number" ? data.confidence : 0,
    };
  }

  CS.ocr = {
    b64ToBytes,
    b64ToText,
    loadPdfJs,
    loadZipLib,
    getOcr,
    renderPageHighRes,
    detectFullHorizontalLines,
    fitTableTransform,
    mapRect,
    measureInkInRect,
    cropRectForOcr,
    removeGridLinesFromCanvas,
    extractPageTextItems,
    textInRect,
    measureCheckbox,
    ocrCanvas,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);