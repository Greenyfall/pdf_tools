(function (root) {
  "use strict";
  const CS = (root.CS = root.CS || {});

  /* ---------- 쪽 특징값 (pdf-tool 서식 자동 분류 기준 동일) ---------- */
  const FEAT_W = 1280;
  const TW = 24, TH = 34, HP = 160, VP = 120;
  const TH_OK = 0.55, TH_MIN = 0.42, TH_GAP = 0.12;

  async function renderGray(page, width, rot = 0) {
    const v0 = page.getViewport({ scale: 1, rotation: page.rotate + rot });
    const vp = page.getViewport({ scale: width / v0.width, rotation: page.rotate + rot });
    const c = document.createElement("canvas");
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const g = new Uint8Array(c.width * c.height);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) {
      g[j] = ((d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000) | 0;
    }
    return { g, w: c.width, h: c.height, canvas: c };
  }

  function otsu(g) {
    const hist = new Float64Array(256);
    for (let i = 0; i < g.length; i++) hist[g[i]]++;
    const n = g.length;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, t = 128;
    for (let i = 0; i < 256; i++) {
      wB += hist[i];
      if (!wB) continue;
      const wF = n - wB;
      if (!wF) break;
      sB += i * hist[i];
      const mB = sB / wB, mF = (sum - sB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; t = i; }
    }
    return t;
  }

  function binarize(g, maxThresh = 190) {
    const t = Math.min(otsu(g), maxThresh);
    const b = new Uint8Array(g.length);
    for (let i = 0; i < g.length; i++) b[i] = g[i] <= t ? 1 : 0;
    return b;
  }

  function deskewAngle(b, w, h, opts) {
    const maxDeg = (opts && opts.maxDeg) || 7;
    const coarseStep = (opts && opts.coarseStep) || 0.5;
    const fineStep = (opts && opts.fineStep) || 0.05;
    // 스캐너 가장자리 검은 테두리 영향을 피하기 위해 외곽 4% 여백 제외
    const mx = Math.round(w * 0.04);
    const my = Math.round(h * 0.04);
    let inkTotal = 0;
    for (let y = my; y < h - my; y++) {
      const row = y * w;
      for (let x = mx; x < w - mx; x++) inkTotal += b[row + x];
    }
    const pts = [];
    const step = Math.max(1, Math.round(Math.sqrt(inkTotal / 40000)));
    for (let y = my; y < h - my; y += step) {
      const row = y * w;
      for (let x = mx; x < w - mx; x += step) {
        if (b[row + x]) pts.push(x, y);
      }
    }
    if (pts.length < 400) return 0;

    const scoreAngle = (deg, binDiv) => {
      const r = (deg * Math.PI) / 180, s = Math.sin(r), c = Math.cos(r);
      const binLen = Math.ceil((h * 2 + w) / binDiv) + 16;
      const offset = Math.floor(binLen / 2);
      const cx = w * 0.5, cy = h * 0.5;
      const bins = new Float64Array(binLen);
      for (let i = 0; i < pts.length; i += 2) {
        const y = Math.round(((pts[i + 1] - cy) * c - (pts[i] - cx) * s) / binDiv) + offset;
        if (y >= 0 && y < binLen) bins[y]++;
      }
      let sc = 0;
      for (let i = 0; i < binLen; i++) sc += bins[i] * bins[i];
      return sc;
    };

    // 1단계: 광역 탐색 (-maxDeg ~ +maxDeg)
    let bestA = 0, bestS = -1;
    for (let a = -maxDeg; a <= maxDeg + 0.001; a += coarseStep) {
      const sc = scoreAngle(a, 2);
      if (sc > bestS) { bestS = sc; bestA = a; }
    }

    // 2단계: 정밀 탐색 (bestA ± 0.6°, 1px 해상도)
    let fineA = bestA, fineS = -1;
    const fMin = Math.max(-maxDeg, bestA - 0.6);
    const fMax = Math.min(maxDeg, bestA + 0.6);
    for (let a = fMin; a <= fMax + 0.0001; a += fineStep) {
      const sc = scoreAngle(a, 1);
      if (sc > fineS) { fineS = sc; fineA = a; }
    }
    return Math.round(fineA * 100) / 100;
  }

  function rotateBin(b, w, h, deg) {
    if (Math.abs(deg) < 0.2) return b;
    const r = (deg * Math.PI) / 180, s = Math.sin(r), c = Math.cos(r), cx = w / 2, cy = h / 2;
    const o = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - cx, dy = y - cy;
        const sx = Math.round(dx * c - dy * s + cx);
        const sy = Math.round(dx * s + dy * c + cy);
        if (sx >= 0 && sx < w && sy >= 0 && sy < h) o[y * w + x] = b[sy * w + sx];
      }
    }
    return o;
  }

  function smooth(a, sig) {
    const r = Math.ceil(sig * 2.5), k = [];
    let ks = 0;
    for (let i = -r; i <= r; i++) {
      const v = Math.exp((-i * i) / (2 * sig * sig));
      k.push(v);
      ks += v;
    }
    const o = new Float64Array(a.length);
    for (let i = 0; i < a.length; i++) {
      let s = 0;
      for (let j = -r; j <= r; j++) {
        const t = i + j;
        if (t >= 0 && t < a.length) s += a[t] * k[j + r];
      }
      o[i] = s / ks;
    }
    return o;
  }

  function poolBin(b, w, h) {
    const W = w >> 1, H = h >> 1, o = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = 2 * y * w + 2 * x;
        o[y * W + x] = b[i] | b[i + 1] | b[i + w] | b[i + w + 1];
      }
    }
    return { b: o, w: W, h: H };
  }

  function boxFromCounts(rows, cols, tot, minTot) {
    if (tot < minTot) return null;
    const q = (arr, p) => {
      let acc = 0;
      const lim = tot * p;
      for (let i = 0; i < arr.length; i++) {
        acc += arr[i];
        if (acc >= lim) return i;
      }
      return arr.length - 1;
    };
    const x0 = q(cols, 0.003), x1 = q(cols, 0.997);
    const y0 = q(rows, 0.003), y1 = q(rows, 0.997);
    if (x1 - x0 < cols.length * 0.15 || y1 - y0 < rows.length * 0.15) return null;
    return { x0, x1, y0, y1 };
  }

  function featFromBox(b, L, w, h, box) {
    const { x0, x1, y0, y1 } = box, bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const ink = new Float64Array(TW * TH), lin = new Float64Array(TW * TH);
    const hp = new Float64Array(HP), vp = new Float64Array(VP);
    for (let y = y0; y <= y1; y++) {
      const ty = Math.min(TH - 1, (((y - y0) * TH) / bh) | 0);
      const hy = Math.min(HP - 1, (((y - y0) * HP) / bh) | 0);
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        if (!b[i] && !L[i]) continue;
        const tx = Math.min(TW - 1, (((x - x0) * TW) / bw) | 0);
        if (b[i]) ink[ty * TW + tx]++;
        if (L[i]) {
          lin[ty * TW + tx]++;
          if (L[i] & 1) hp[hy]++;
          if (L[i] & 2) vp[Math.min(VP - 1, (((x - x0) * VP) / bw) | 0)]++;
        }
      }
    }
    return {
      ink: Array.from(ink),
      lin: Array.from(lin),
      hp: Array.from(smooth(hp, 1.2)),
      vp: Array.from(smooth(vp, 1.2)),
      aspect: bh / bw,
    };
  }

  function featuresFromGray(G) {
    const P = poolBin(binarize(G.g), G.w, G.h);
    let { b, w, h } = P;
    const ang = deskewAngle(b, w, h);
    b = rotateBin(b, w, h, ang);
    const MAXT = Math.max(4, Math.round(h * 0.005));
    const thinH = new Uint8Array(w * h), thinV = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) {
      let y = 0;
      while (y < h) {
        if (!b[y * w + x]) { y++; continue; }
        let e = y;
        while (e < h && b[e * w + x]) e++;
        if (e - y <= MAXT) for (let k = y; k < e; k++) thinH[k * w + x] = 1;
        y = e;
      }
    }
    for (let y = 0; y < h; y++) {
      let x = 0;
      while (x < w) {
        if (!b[y * w + x]) { x++; continue; }
        let e = x;
        while (e < w && b[y * w + e]) e++;
        if (e - x <= MAXT) for (let k = x; k < e; k++) thinV[y * w + k] = 1;
        x = e;
      }
    }
    const L = new Uint8Array(w * h);
    const minH = Math.max(12, w * 0.04), minV = Math.max(12, h * 0.025);
    const okH = (x, y) =>
      thinH[y * w + x] ||
      (y > 0 && thinH[(y - 1) * w + x]) ||
      (y < h - 1 && thinH[(y + 1) * w + x]) ||
      (b[y * w + x] && !thinV[y * w + x] && x > 0 && x < w - 1 && (thinH[y * w + x - 1] || thinH[y * w + x + 1]));
    const okV = (x, y) =>
      thinV[y * w + x] ||
      (x > 0 && thinV[y * w + x - 1]) ||
      (x < w - 1 && thinV[y * w + x + 1]) ||
      (b[y * w + x] && !thinH[y * w + x] && y > 0 && y < h - 1 && (thinV[(y - 1) * w + x] || thinV[(y + 1) * w + x]));
    for (let y = 0; y < h; y++) {
      let run = 0;
      for (let x = 0; x <= w; x++) {
        if (x < w && okH(x, y)) run++;
        else { if (run >= minH) for (let k = x - run; k < x; k++) L[y * w + k] |= 1; run = 0; }
      }
    }
    for (let x = 0; x < w; x++) {
      let run = 0;
      for (let y = 0; y <= h; y++) {
        if (y < h && okV(x, y)) run++;
        else { if (run >= minV) for (let k = y - run; k < y; k++) L[k * w + x] |= 2; run = 0; }
      }
    }
    const mx = Math.round(w * 0.03), my = Math.round(h * 0.03);
    const ri = new Float64Array(h), ci = new Float64Array(w);
    const rl = new Float64Array(h), cl = new Float64Array(w);
    let ti = 0, tl = 0;
    for (let y = my; y < h - my; y++) {
      for (let x = mx; x < w - mx; x++) {
        const i = y * w + x;
        if (b[i]) { ri[y]++; ci[x]++; ti++; }
        if (L[i]) { rl[y]++; cl[x]++; tl++; }
      }
    }
    const boxInk = boxFromCounts(ri, ci, ti, 150);
    if (!boxInk) return null;
    const m = {
      ink: featFromBox(b, L, w, h, boxInk),
      page: featFromBox(b, L, w, h, { x0: mx, x1: w - mx - 1, y0: my, y1: h - my - 1 }),
    };
    const boxLin = boxFromCounts(rl, cl, tl, 400);
    if (boxLin) m.line = featFromBox(b, L, w, h, boxLin);
    m.angle = ang;
    return m;
  }

  function rot180(m) {
    const r = (a) => a.slice().reverse();
    const o = {};
    for (const k of ["ink", "page", "line"]) {
      if (m[k]) o[k] = { ink: r(m[k].ink), lin: r(m[k].lin), hp: r(m[k].hp), vp: r(m[k].vp), aspect: m[k].aspect };
    }
    return o;
  }

  function ncc(a, b) {
    const n = a.length;
    let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let s = 0, sa = 0, sb = 0;
    for (let i = 0; i < n; i++) {
      const x = a[i] - ma, y = b[i] - mb;
      s += x * y; sa += x * x; sb += y * y;
    }
    return sa && sb ? s / Math.sqrt(sa * sb) : 0;
  }

  function nccShift(a, b, maxS) {
    let best = -1;
    for (let d = -maxS; d <= maxS; d++) {
      const A = [], B = [];
      for (let i = 0; i < a.length; i++) {
        const j = i + d;
        if (j >= 0 && j < b.length) { A.push(a[i]); B.push(b[j]); }
      }
      best = Math.max(best, ncc(A, B));
    }
    return best;
  }

  function linSum(r) {
    if (r._ls == null) r._ls = r.lin.reduce((a, v) => a + v, 0);
    return r._ls;
  }

  function imgScore1(f, r) {
    if (linSum(r) < 1500) {
      const ar = Math.abs(Math.log(f.aspect / r.aspect));
      return 0.8 * ncc(f.ink, r.ink) - Math.max(0, ar - 0.08) * 0.8;
    }
    const s =
      0.2 * ncc(f.ink, r.ink) +
      0.3 * ncc(f.lin, r.lin) +
      0.25 * nccShift(f.hp, r.hp, 4) +
      0.25 * nccShift(f.vp, r.vp, 4);
    const ar = Math.abs(Math.log(f.aspect / r.aspect));
    return s - Math.max(0, ar - 0.08) * 0.8;
  }

  function imgScore(f, r) {
    let best = -1;
    for (const k of ["ink", "line", "page"]) {
      if (f[k] && r[k]) best = Math.max(best, imgScore1(f[k], r[k]) - (k === "page" ? 0.03 : 0));
    }
    return best;
  }

  function bigrams(t) {
    const m = new Map();
    for (let i = 0; i < t.length - 1; i++) {
      const k = t.substr(i, 2);
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  }

  function dice(A, B) {
    let inter = 0, na = 0, nb = 0;
    for (const v of A.values()) na += v;
    for (const v of B.values()) nb += v;
    for (const [k, v] of A) {
      const u = B.get(k);
      if (u) inter += Math.min(u, v);
    }
    return na + nb ? (2 * inter) / (na + nb) : 0;
  }

  async function pageText(page) {
    try {
      const tc = await page.getTextContent();
      return tc.items.map((i) => i.str).join("").replace(/\s+/g, "");
    } catch (e) {
      return "";
    }
  }

  /* ---------- 기준 서식 로드 & 분류 ---------- */
  function buildReferences(builtinForms) {
    const refs = [], forms = [];
    for (const it of builtinForms || []) {
      if (!it || !Array.isArray(it.refs)) continue;
      const pages = it.pages || it.refs.length;
      forms.push({ name: it.name, pages, flex: !!it.flex });
      for (const r of it.refs) {
        const text = r.text || "";
        refs.push({
          form: it.name,
          page: r.page,
          pages,
          feat: r.feat,
          text,
          bg: text.length >= 80 ? bigrams(text) : null,
          kw: it.kw || null,
          flex: !!it.flex,
          kwMin: it.kwMin || 1,
          kwFull: !!it.kwFull,
        });
      }
    }
    return { refs, forms };
  }

  function classifyOne(feat, text, prev, refs) {
    if (!feat) return { best: null, score: 0, gap: 0, rot: 0, res: [] };
    const tbg = text.length >= 80 ? bigrams(text) : null;
    const f180 = rot180(feat);
    const res = refs
      .map((r) => {
        if (!r.feat) return { r, s: -1, rot: 0 };
        const s0 = imgScore(feat, r.feat);
        const s1 = imgScore(f180, r.feat);
        let rot = 0, s = s0;
        if (s1 > s0 + 0.05) { s = s1; rot = 180; }
        if (tbg && r.bg) s = 0.55 * dice(tbg, r.bg) + 0.45 * s;
        if (prev && prev.form === r.form && r.page === prev.page + 1) s += 0.06;
        return { r, s, rot };
      })
      .sort((a, b) => b.s - a.s);
    const top = res[0];
    const gap = res.length > 1 ? top.s - res[1].s : 1;
    return { best: top && top.s >= TH_MIN ? top.r : null, score: top ? top.s : 0, gap, rot: top ? top.rot : 0, res: res.slice(0, 8) };
  }

  function kwNorm(t) {
    return (t || "").replace(/[^가-힣]/g, "");
  }

  const KWRE = new Map();
  function kwHit(T, full, refs) {
    let best = null, bn = 0;
    const seen = new Set();
    for (const r of refs) {
      if (!r.kw || seen.has(r.form) || (full && !r.kwFull)) continue;
      seen.add(r.form);
      if (!KWRE.has(r.form)) {
        KWRE.set(
          r.form,
          r.kw
            .map((k) => {
              try { return new RegExp(k); } catch (e) { return null; }
            })
            .filter(Boolean)
        );
      }
      const n = KWRE.get(r.form).filter((re) => re.test(T)).length;
      if (n >= (r.kwMin || 1) && n > bn) { bn = n; best = r.form; }
    }
    return best;
  }

  function needKw(res) {
    const t = res && res[0];
    return !!t && res.slice(0, 3).some((x) => x.r.kw && !x.r.kwFull && x.s >= TH_MIN - 0.1 && x.s >= t.s - 0.15);
  }

  /* 민간 일반 부동산 임대차계약서 판별 보강 */
  const LEASE_TITLE_RE = /(부동산.?임대차|주택.?임대차|표준.?임대차|임대차.?계약|전세.?계약|월세.?계약|임대차.?확인|계약.?해약.?사실확인|계약.?사실확인)/;
  const LEASE_TERM_RES = [/보증금|전세금/, /월세|차임|임대료/, /임대인/, /임차인/, /임대차기간|계약기간/, /소재지/];

  function isGeneralLeaseText(rawText) {
    const T = kwNorm(rawText);
    if (!T) return false;
    const hasTitle = LEASE_TITLE_RE.test(T);
    const termHits = LEASE_TERM_RES.filter((re) => re.test(T)).length;
    if (hasTitle && termHits >= 2) return true;
    if (termHits >= 4) return true;
    return false;
  }

  function sure(it) {
    return !!(it.manual || (it.score >= TH_OK && it.gap >= TH_GAP));
  }

  /**
   * 분류 결과 → 상담 스크립트 분석 역할 매핑
   * @returns {"app_p1"|"app_p2"|"lease"|"free_lease"|"other"|"unknown"}
   */
  function roleOf(best) {
    if (!best) return "unknown";
    const name = best.form || "";
    if (name === "사회보장급여 신청(변경)서") {
      if (best.page === 1) return "app_p1";
      if (best.page === 2) return "app_p2";
      return "other";
    }
    if (name === "표준임대차계약서" || name === "임대차계약서(일반)" || /임대차계약서|계약.*사실확인원/.test(name)) {
      return "lease";
    }
    if (name === "사용대차 확인서") {
      return "free_lease";
    }
    if (name === "근로활동 및 소득신고서") {
      return "work_income";
    }
    if (name === "소득재산신고서") {
      return "income_asset";
    }
    return "other";
  }

  function roleLabel(role) {
    switch (role) {
      case "app_p1": return "신청서 1쪽 (신청인·가족)";
      case "app_p2": return "신청서 2쪽 (급여 체크)";
      case "lease": return "임대차계약서";
      case "free_lease": return "사용대차 확인서";
      case "work_income": return "근로활동 및 소득신고서";
      case "income_asset": return "소득·재산 신고서";
      case "other": return "기타 제출서류";
      default: return "미분류";
    }
  }

  function cleanFileName(s) {
    return String(s || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().replace(/\.+$/, "");
  }

  function stemName(n) {
    return String(n || "").replace(/\.pdf$/i, "");
  }

  function computeClassifiedNames(items) {
    const runs = [];
    let run = null;
    for (const it of items || []) {
      if (it.best && it.best.flex) {
        const last = run && run[run.length - 1];
        if (last && last.f === it.f && last.p === it.p - 1 && last.best.form === it.best.form && !it.kwTitle) {
          run.push(it);
        } else {
          run = [it];
          runs.push(run);
        }
      } else {
        run = null;
      }
    }
    const pos = new Map();
    for (const r of runs) r.forEach((it, k) => pos.set(it, r.length > 1 ? k + 1 : 0));
    return (items || []).map((it) => {
      if (it.best && it.best.flex) {
        const k = pos.get(it);
        return cleanFileName(k ? it.best.form + k : it.best.form);
      }
      if (it.best) {
        return cleanFileName(it.best.pages > 1 ? it.best.form + it.best.page : it.best.form);
      }
      return cleanFileName("미분류_" + stemName(it.f && it.f.name) + "_" + it.p + "쪽");
    });
  }

  function buildFinalExportNames(baseNames, suffix, ext) {
    let sfx = cleanFileName(suffix || "");
    if (sfx && !/^[_\-\s(]/.test(sfx)) sfx = "_" + sfx;
    const seen = new Map();
    return baseNames.map((raw) => {
      const base = cleanFileName(raw) || "페이지";
      const fullBase = base + sfx;
      const key = fullBase.toLowerCase();
      const cnt = (seen.get(key) || 0) + 1;
      seen.set(key, cnt);
      return (cnt === 1 ? fullBase : fullBase + " (" + cnt + ")") + "." + ext;
    });
  }

  CS.classifier = {
    FEAT_W,
    TH_OK,
    TH_MIN,
    TH_GAP,
    renderGray,
    otsu,
    binarize,
    deskewAngle,
    rotateBin,
    smooth,
    poolBin,
    boxFromCounts,
    featFromBox,
    featuresFromGray,
    rot180,
    ncc,
    nccShift,
    imgScore,
    bigrams,
    dice,
    pageText,
    buildReferences,
    classifyOne,
    kwNorm,
    kwHit,
    needKw,
    isGeneralLeaseText,
    sure,
    roleOf,
    roleLabel,
    cleanFileName,
    computeClassifiedNames,
    buildFinalExportNames,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);