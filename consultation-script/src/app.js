(function (root) {
  "use strict";
  const CS = (root.CS = root.CS || {});
  const $ = (s) => document.querySelector(s);
  const NATIVE = root.native || null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }
  function lsGet(k, d) {
    try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
  }

  function setBar(p, barSel = "#bar") {
    const b = $(barSel);
    if (!b) return;
    b.style.display = p == null ? "none" : "block";
    b.firstElementChild.style.width = `${Math.max(0, Math.min(1, p || 0)) * 100}%`;
  }

  /* ---------- 앱 상태 ---------- */
  let pdfjsLib = null;
  let REFS = [], FORMS = [];
  const FILES = [];
  let fileSeq = 0;
  let PAGES = []; // {id, f, p, thumb, best, score, gap, rot, blank, role, manualRole, kwTitle, checked, fname, fnameEdited}
  let busy = false;
  let activePreview = "p1"; // p1 | p2 | lease | work_income | income_asset
  let previewZoom = 1.0;
  let scriptManualLock = false;

  // 서식 이미지 저장 상태
  const IMG_SAVE = {
    fmt: lsGet("cs.imgFmt", "jpg"),
    dpi: lsGet("cs.imgDpi", "300"),
    qual: lsGet("cs.imgQual", "0.9"),
    dirPath: lsGet("cs.imgDir", ""),
    dirHandle: null,
    busy: false,
  };

  const PREFS = {
    style: lsGet("cs.style", "standard"),
    rrnMode: lsGet("cs.rrnMode", "mask"),
    moneyMode: lsGet("cs.moneyMode", "both"),
    officerName: lsGet("cs.officerName", ""),
    customTemplate: lsGet("cs.customTemplate", CS.generator.DEFAULT_CUSTOM_TEMPLATE),
  };

  function emptyState() {
    return {
      applicant: { name: "", rrn: "", relation: "", tel: "", mobile: "", address: "", actualAddress: "", email: "", householdType: "" },
      family: [],
      spouseStatus: "",
      checks: {},
      uncertainIds: [],
      lease: {
        docType: "", housingType: "", housingCategory: "",
        deposit: null, baseDeposit: null, convertedDeposit: null,
        monthlyRent: null, baseRent: null, convertedRent: null,
        contractPeriod: "", address: "", lessor: "", lessee: "", rawText: "",
      },
      incomes: [], // {memberName, category, amount, note, source}
      incomeAssetMembers: [], // 소득재산신고서 상단에서 인식된 가구원 성명 목록
      assets: [],  // {category, detail, amount, isDebt, source}
      submittedForms: [],
      previews: { p1: null, p2: null, lease: null, work_income: null, income_asset: null },
      overlays: { p1: [], p2: [], lease: [], work_income: [], income_asset: [] },
      meta: { p1: "", p2: "", lease: "", income: "", asset: "" },
    };
  }
  let DATA = emptyState();

  /* ---------- 암호 PDF 열기 팝업 ---------- */
  const OPW = { last: "", resolve: null };
  function askOpenPw(name, wrong) {
    return new Promise((res) => {
      OPW.resolve = res;
      $("#opwText").innerHTML = `「<b>${esc(name)}</b>」은(는) 암호가 걸린 PDF입니다.<br>암호를 입력하면 분석에 사용합니다. (원본 파일은 바뀌지 않습니다)`;
      $("#opwMsg").textContent = wrong ? "암호가 맞지 않습니다. 다시 입력해 주세요." : "";
      $("#opwModal").classList.add("show");
      setTimeout(() => { $("#opwInput").focus(); $("#opwInput").select(); }, 40);
    });
  }
  function opwDone(v) {
    if (!OPW.resolve) return;
    const r = OPW.resolve;
    OPW.resolve = null;
    $("#opwModal").classList.remove("show");
    $("#opwInput").value = "";
    r(v);
  }
  $("#opwOk").onclick = () => {
    const v = $("#opwInput").value;
    if (!v) { $("#opwMsg").textContent = "암호를 입력해 주세요."; $("#opwInput").focus(); return; }
    opwDone(v);
  };
  $("#opwInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("#opwOk").click(); }
    else if (e.key === "Escape") { e.stopPropagation(); opwDone(null); }
  });
  $("#opwSkip").onclick = () => opwDone(null);
  $("#opwClose").onclick = () => opwDone(null);
  $("#opwSkipAll").onclick = () => opwDone(false);
  $("#opwShow").onchange = (e) => { $("#opwInput").type = e.target.checked ? "text" : "password"; };

  /* ---------- PDF 불러오기 ---------- */
  async function thumbOf(doc, p) {
    const pg = await doc.getPage(p);
    const v0 = pg.getViewport({ scale: 1 });
    const vp = pg.getViewport({ scale: 110 / v0.width });
    const c = document.createElement("canvas");
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    return c.toDataURL("image/jpeg", 0.72);
  }

  async function addPdfSources(sources) {
    if (!pdfjsLib) { showToast("PDF 엔진 초기화 중입니다. 잠시 후 다시 시도하세요."); return; }
    let skipAll = false;
    const failed = [];
    let added = 0;

    for (const src of sources) {
      if (!src || !/\.pdf$/i.test(src.name)) continue;
      try {
        const bytes = await src.read();
        const open = (pw) =>
          pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false, ...(pw ? { password: pw } : {}) }).promise;
        let doc = null, pw = "";
        try { doc = await open(""); }
        catch (e) {
          if (!(e && e.name === "PasswordException")) throw e;
          if (OPW.last) { try { doc = await open(OPW.last); pw = OPW.last; } catch (e2) {} }
          let wrong = false;
          while (!doc && !skipAll) {
            const ans = await askOpenPw(src.name, wrong);
            if (ans === null) break;
            if (ans === false) { skipAll = true; break; }
            try { doc = await open(ans); pw = ans; OPW.last = ans; }
            catch (e3) { if (e3 && e3.name === "PasswordException") wrong = true; else throw e3; }
          }
          if (!doc) { failed.push(`${src.name} (암호 미입력)`); continue; }
        }
        FILES.push({ id: ++fileSeq, name: src.name, doc, pages: doc.numPages, pw });
        added++;
      } catch (e) {
        console.warn("PDF 열기 실패:", src.name, e);
        failed.push(src.name);
      }
    }

    if (failed.length) alert("다음 파일은 열지 못했습니다.\n\n" + failed.join("\n"));
    renderChips();
    if (added > 0) await runFullPipeline();
  }

  function renderChips() {
    const tot = FILES.reduce((a, f) => a + f.pages, 0);
    $("#fileChips").innerHTML = FILES.map(
      (f) => `<span class="chip">${f.pw ? '<span title="암호 파일">🔑</span>' : ""}${esc(f.name)} <span class="small">${f.pages}쪽</span><button data-id="${f.id}" title="목록에서 빼기">×</button></span>`
    ).join("");
    $("#fileChips").querySelectorAll("button").forEach((b) => {
      b.onclick = () => {
        if (busy) return;
        const i = FILES.findIndex((x) => x.id === +b.dataset.id);
        if (i >= 0) { try { FILES[i].doc.destroy(); } catch (e) {} FILES.splice(i, 1); }
        PAGES = PAGES.filter((pg) => FILES.includes(pg.f));
        recomputePageExportNames();
        renderChips();
        renderClassificationTable();
      };
    });
    $("#btnRunAll").disabled = busy || !FILES.length;
    $("#btnReExtract").disabled = busy || !PAGES.length;
    $("#btnOpenImgSave2").disabled = busy || !PAGES.length;
    if (!busy) {
      $("#loadStatus").textContent = FILES.length ? `PDF ${FILES.length}개 · 모두 ${tot}쪽 준비됨` : "";
    }
  }

  /* ---------- 1단계: 서식 자동 분류 ---------- */
  async function kwCheckPage(c, f, p, text) {
    const { kwNorm, kwHit, TH_OK, TH_GAP } = CS.classifier;
    let hit = kwHit(kwNorm(text), false, REFS);
    let title = !!hit;
    if (!hit) {
      try {
        const pg = await f.doc.getPage(p);
        const render = await CS.ocr.renderPageHighRes(pg, 1800, c.rot || 0);
        const c1 = CS.ocr.cropRectForOcr(render, { x: 0.12, y: 0.02, w: 0.76, h: 0.10 }, { insetPx: 0, minInk: 0.001, minHeight: 80, stripLines: false });
        if (!c1.empty && c1.canvas) {
          const r1 = await CS.ocr.ocrCanvas(c1.canvas, "6");
          hit = kwHit(kwNorm(r1.text), false, REFS);
          title = !!hit;
        }
        if (!hit) {
          const c2 = CS.ocr.cropRectForOcr(render, { x: 0, y: 0, w: 1, h: 0.22 }, { insetPx: 0, minInk: 0.001, minHeight: 100, stripLines: false });
          if (!c2.empty && c2.canvas) {
            const r2 = await CS.ocr.ocrCanvas(c2.canvas, "3");
            hit = kwHit(kwNorm(r2.text), false, REFS);
          }
        }
      } catch (e) { console.warn("제목 OCR 확인 실패", e); }
    }
    if (!hit) return;
    const x = c.res.find((x) => x.r.form === hit && (!title || x.r.page === 1)) || c.res.find((x) => x.r.form === hit);
    const r = x ? x.r : REFS.find((r) => r.form === hit && r.page === 1);
    if (!r) return;
    c.best = r;
    c.score = Math.max(x ? x.s : 0, TH_OK);
    c.gap = Math.max(c.gap, TH_GAP);
    c.rot = x ? x.rot : 0;
    c.kwHit = true;
    c.kwTitle = title;
  }

  async function generalLeaseFallbackCheck(c, f, p, text) {
    const { isGeneralLeaseText, TH_OK, TH_GAP } = CS.classifier;
    let matched = isGeneralLeaseText(text);
    let matchedRot = 0;
    if (!matched && text.length < 80) {
      try {
        const pg = await f.doc.getPage(p);
        const render = await CS.ocr.renderPageHighRes(pg, 1600, 0);
        const r = await CS.ocr.ocrCanvas(render.canvas, "6");
        matched = isGeneralLeaseText(r.text);
        if (matched) matchedRot = 0;
      } catch (e) { console.warn("임대차 보조 OCR 실패", e); }
    }
    if (matched) {
      c.best = { form: "임대차계약서(일반)", page: 1, pages: 1, flex: true, synthetic: true };
      c.score = Math.max(c.score, TH_OK);
      c.gap = Math.max(c.gap, TH_GAP);
      c.rot = matchedRot;
      c.kwHit = true;
    }
  }

  function recomputePageExportNames() {
    const names = CS.classifier.computeClassifiedNames(PAGES);
    PAGES.forEach((it, idx) => {
      if (!it.fnameEdited) it.fname = names[idx];
    });
  }

  async function classifyAllPages() {
    const { FEAT_W, TH_OK, TH_MIN, TH_GAP, renderGray, featuresFromGray, pageText, classifyOne, needKw, roleOf } = CS.classifier;
    PAGES = [];
    const total = FILES.reduce((a, f) => a + f.pages, 0);
    let done = 0;

    for (const f of FILES) {
      let prev = null;
      for (let p = 1; p <= f.pages; p++) {
        $("#loadStatus").textContent = `1단계 서식 자동 분류 중… ${f.name} (${p}/${f.pages}쪽)`;
        setBar((done / Math.max(1, total)) * 0.42);
        const pg = await f.doc.getPage(p);
        const G = await renderGray(pg, FEAT_W);
        const feat = featuresFromGray(G);
        const text = await pageText(pg);
        const c = classifyOne(feat, text, prev, REFS);

        if (feat && needKw(c.res)) {
          $("#loadStatus").textContent = `서식 제목 확인 중… ${f.name} ${p}쪽`;
          await kwCheckPage(c, f, p, text);
        }
        if (feat && !c.kwHit && prev && prev.flex && (!c.best || (c.best.flex && c.best.form !== prev.form))) {
          const top = c.res[0] ? c.res[0].s : 0;
          const x = c.res.find((x) => x.r.form === prev.form && x.s >= TH_MIN - 0.14 && x.s >= top - 0.16);
          if (x) { c.best = x.r; c.score = Math.max(x.s, TH_MIN); c.rot = x.rot; c.gap = x.s >= TH_OK ? TH_GAP : 0; }
        }
        if (feat && (!c.best || c.score < TH_OK)) {
          await generalLeaseFallbackCheck(c, f, p, text);
        }

        const role = roleOf(c.best);
        const thumb = await thumbOf(f.doc, p);
        PAGES.push({
          id: `${f.id}:${p}`,
          f, p, thumb,
          best: c.best,
          score: c.score,
          gap: c.gap,
          rot: c.rot || 0,
          blank: !feat,
          role,
          manualRole: false,
          kwTitle: !!c.kwTitle,
          checked: true,
          fname: "",
          fnameEdited: false,
        });
        prev = c.best && c.score >= TH_OK && c.gap >= TH_GAP ? c.best : null;
        done++;
        await sleep(0);
      }
    }
    recomputePageExportNames();
    renderClassificationTable();
  }

  function badgeClass(role) {
    return {
      app_p1: "b-p1",
      app_p2: "b-p2",
      lease: "b-lease",
      free_lease: "b-free",
      work_income: "b-work",
      income_asset: "b-asset",
      other: "b-other",
      unknown: "b-unk",
    }[role] || "b-unk";
  }

  function renderClassificationTable() {
    $("#clsArea").style.display = PAGES.length ? "" : "none";
    const tb = $("#clsTbl tbody");
    tb.innerHTML = PAGES.map((it, idx) => {
      const formName = it.best
        ? it.best.pages > 1 && !it.best.flex
          ? `${it.best.form} (${it.best.page}/${it.best.pages}쪽)`
          : it.best.form
        : "(미분류)";
      const pct = Math.round((it.score || 0) * 100);
      const scCls = !it.best ? "score-bad" : CS.classifier.sure(it) ? "score-ok" : "score-warn";
      return `<tr>
        <td class="thumb"><img src="${it.thumb}" data-idx="${idx}" alt="${it.p}쪽" title="클릭해서 크게 보기"></td>
        <td><b>${esc(it.f.name)}</b> <span class="small">${it.p}쪽</span>${it.rot ? ` <span class="small">(${it.rot}° 보정)</span>` : ""}</td>
        <td><span class="badge ${badgeClass(it.role)}">${esc(CS.classifier.roleLabel(it.role))}</span> <span style="margin-left:4px">${esc(formName)}</span></td>
        <td class="${scCls}">${it.best ? pct + "%" : "-"}</td>
        <td>
          <select class="roleSel" data-idx="${idx}" style="width:100%">
            <option value="app_p1"${it.role === "app_p1" ? " selected" : ""}>신청서 1쪽 (신청인·가족)</option>
            <option value="app_p2"${it.role === "app_p2" ? " selected" : ""}>신청서 2쪽 (급여 체크)</option>
            <option value="lease"${it.role === "lease" ? " selected" : ""}>임대차계약서 (보증금·월세)</option>
            <option value="free_lease"${it.role === "free_lease" ? " selected" : ""}>사용대차 확인서</option>
            <option value="work_income"${it.role === "work_income" ? " selected" : ""}>근로활동 및 소득신고서</option>
            <option value="income_asset"${it.role === "income_asset" ? " selected" : ""}>소득·재산 신고서</option>
            <option value="other"${it.role === "other" ? " selected" : ""}>기타 서식</option>
            <option value="unknown"${it.role === "unknown" ? " selected" : ""}>분석 제외 (미분류)</option>
          </select>
        </td>
      </tr>`;
    }).join("");

    tb.querySelectorAll("select.roleSel").forEach((sel) => {
      sel.onchange = () => {
        const it = PAGES[+sel.dataset.idx];
        if (!it) return;
        it.role = sel.value;
        it.manualRole = true;
        renderClassificationTable();
        showToast("역할을 변경했습니다. 「OCR 다시 추출」을 누르면 재분석합니다.");
      };
    });
    tb.querySelectorAll("td.thumb img").forEach((img) => {
      img.onclick = async () => {
        const it = PAGES[+img.dataset.idx];
        if (!it) return;
        const pg = await it.f.doc.getPage(it.p);
        const vp = pg.getViewport({ scale: 1400 / pg.getViewport({ scale: 1 }).width, rotation: pg.rotate + it.rot });
        const c = document.createElement("canvas");
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: ctx, viewport: vp }).promise;
        $("#viewer img").src = c.toDataURL("image/jpeg", 0.85);
        $("#viewer").style.display = "flex";
      };
    });
    $("#btnReExtract").disabled = busy || !PAGES.length;
    $("#btnOpenImgSave2").disabled = busy || !PAGES.length;
  }
  /* ---------- 2단계: 지정된 서식 OCR 자동 추출 ---------- */
  async function extractAssignedPages() {
    const p1Item = PAGES.find((x) => x.role === "app_p1");
    const p2Item = PAGES.find((x) => x.role === "app_p2");
    const leaseItems = PAGES.filter((x) => x.role === "lease");
    const freeLeaseItem = PAGES.find((x) => x.role === "free_lease");
    const workItems = PAGES.filter((x) => x.role === "work_income");
    const assetItems = PAGES.filter((x) => x.role === "income_asset");

    const submitted = [];
    for (const it of PAGES) {
      const nm = it.best ? it.best.form : it.role === "lease" ? "임대차계약서" : it.role === "free_lease" ? "사용대차 확인서" : null;
      if (nm && !submitted.includes(nm)) submitted.push(nm);
    }

    DATA = emptyState();
    DATA.submittedForms = submitted;

    // 1) 사회보장급여 신청서 1쪽 (신청인 · 가구구성 · 가족사항)
    if (p1Item) {
      $("#loadStatus").textContent = `2단계 신청서 1쪽 OCR 분석 중… (${p1Item.f.name} ${p1Item.p}쪽)`;
      setBar(0.45);
      const pg = await p1Item.f.doc.getPage(p1Item.p);
      const res1 = await CS.parsers.parseApplicationPage1(pg, p1Item.rot, (msg, frac) => {
        $("#loadStatus").textContent = `신청서 1쪽: ${msg}`;
        setBar(0.45 + frac * 0.16);
      });
      DATA.applicant = { ...res1.applicant, householdType: "" };
      DATA.family = res1.family;
      DATA.spouseStatus = res1.spouseStatus;
      DATA.applicant.householdType = CS.generator.suggestHouseholdComposition(DATA.applicant, DATA.family);
      DATA.previews.p1 = res1.previewDataUrl;
      DATA.overlays.p1 = res1.overlays;
      DATA.meta.p1 = `${p1Item.f.name} ${p1Item.p}쪽 · ${res1.source}${res1.aligned ? ` · 표 정렬(${res1.alignmentInliers}선)` : ""}`;
    } else {
      DATA.meta.p1 = "신청서 1쪽 미감지";
    }

    // 2) 사회보장급여 신청서 2쪽 (사회보장급여 내용 체크)
    if (p2Item) {
      $("#loadStatus").textContent = `2단계 신청서 2쪽 체크박스 판독 중… (${p2Item.f.name} ${p2Item.p}쪽)`;
      setBar(0.63);
      const pg = await p2Item.f.doc.getPage(p2Item.p);
      const res2 = await CS.parsers.parseApplicationPage2(pg, p2Item.rot);
      DATA.checks = res2.checks;
      DATA.uncertainIds = res2.uncertainIds;
      DATA.previews.p2 = res2.previewDataUrl;
      DATA.overlays.p2 = res2.overlays;
      const cnt = Object.values(res2.checks).filter(Boolean).length;
      DATA.meta.p2 = `${p2Item.f.name} ${p2Item.p}쪽 · 체크 ${cnt}건${res2.uncertainIds.length ? ` · 확인필요 ${res2.uncertainIds.length}건` : ""}${res2.aligned ? ` · 표 정렬(${res2.alignmentInliers}선)` : ""}`;
    } else {
      DATA.meta.p2 = "신청서 2쪽 미감지";
    }

    // 3) 임대차계약서 / 사용대차 확인서
    if (leaseItems.length) {
      let bestLease = null;
      for (let i = 0; i < leaseItems.length; i++) {
        const it = leaseItems[i];
        $("#loadStatus").textContent = `2단계 임대차계약서 OCR 분석 중… (${it.f.name} ${it.p}쪽)`;
        setBar(0.68 + (i / Math.max(1, leaseItems.length)) * 0.10);
        const pg = await it.f.doc.getPage(it.p);
        const r = await CS.parsers.parseLeasePage(pg, it.rot, it.best ? it.best.form : "");
        const score = (r.hasAfterConversion ? 3 : 0) + (r.deposit != null ? 2 : 0) + (r.monthlyRent != null ? 2 : 0) + (r.contractPeriod ? 1 : 0);
        if (!bestLease || score > bestLease._score) {
          bestLease = { ...r, _score: score, _srcLabel: `${it.f.name} ${it.p}쪽` };
        } else {
          if (r.hasAfterConversion && !bestLease.hasAfterConversion) {
            if (r.deposit != null) bestLease.deposit = r.deposit;
            if (r.monthlyRent != null) bestLease.monthlyRent = r.monthlyRent;
            bestLease.hasAfterConversion = true;
          } else {
            if (bestLease.deposit == null && r.deposit != null) bestLease.deposit = r.deposit;
            if (bestLease.monthlyRent == null && r.monthlyRent != null) bestLease.monthlyRent = r.monthlyRent;
          }
          if (!bestLease.contractPeriod && r.contractPeriod) bestLease.contractPeriod = r.contractPeriod;
          if (!bestLease.address && r.address) bestLease.address = r.address;
        }
      }
      if (bestLease) {
        DATA.lease = {
          docType: bestLease.docType || "",
          housingType: bestLease.housingType || "",
          housingCategory: bestLease.housingCategory || "",
          deposit: bestLease.deposit,
          baseDeposit: bestLease.baseDeposit,
          convertedDeposit: bestLease.convertedDeposit,
          monthlyRent: bestLease.monthlyRent,
          baseRent: bestLease.baseRent,
          convertedRent: bestLease.convertedRent,
          contractPeriod: bestLease.contractPeriod || "",
          address: bestLease.address || "",
          lessor: bestLease.lessor || "",
          lessee: bestLease.lessee || "",
          rawText: bestLease.rawText || "",
        };
        DATA.previews.lease = bestLease.previewDataUrl;
        DATA.meta.lease = `${bestLease._srcLabel} · ${bestLease.source} · ${bestLease.docType}`;
      }
    } else if (freeLeaseItem) {
      $("#loadStatus").textContent = `2단계 사용대차 확인서 분석 중… (${freeLeaseItem.f.name} ${freeLeaseItem.p}쪽)`;
      setBar(0.75);
      const pg = await freeLeaseItem.f.doc.getPage(freeLeaseItem.p);
      const r = await CS.parsers.parseFreeLeasePage(pg, freeLeaseItem.rot);
      DATA.lease = {
        docType: r.docType, housingType: r.housingType, housingCategory: r.housingCategory,
        deposit: 0, baseDeposit: null, convertedDeposit: null,
        monthlyRent: 0, baseRent: null, convertedRent: null,
        contractPeriod: r.contractPeriod, address: r.address, lessor: "", lessee: "", rawText: r.rawText,
      };
      DATA.previews.lease = r.previewDataUrl;
      DATA.meta.lease = `${freeLeaseItem.f.name} ${freeLeaseItem.p}쪽 · ${r.source} · 사용대차 확인서`;
    } else {
      DATA.meta.lease = "임대차계약서 미감지";
    }

    // 4) 근로활동 및 소득신고서 (여러 장 가능)
    const incSources = [];
    for (let i = 0; i < workItems.length; i++) {
      const it = workItems[i];
      $("#loadStatus").textContent = `2단계 근로활동 및 소득신고서 OCR 분석 중… (${it.f.name} ${it.p}쪽)`;
      setBar(0.80 + (i / Math.max(1, workItems.length)) * 0.08);
      const pg = await it.f.doc.getPage(it.p);
      const r = await CS.parsers.parseWorkIncomePage(pg, it.rot, DATA.applicant.name || "");
      DATA.incomes.push(...r.items);
      if (!DATA.previews.work_income) {
        DATA.previews.work_income = r.previewDataUrl;
        DATA.overlays.work_income = r.overlays;
      }
      incSources.push(`근로활동 및 소득신고서(${it.p}쪽, ${r.source})`);
    }

    // 5) 소득·재산 신고서 (가구원별 소득 + 재산·부채)
    const astSources = [];
    for (let i = 0; i < assetItems.length; i++) {
      const it = assetItems[i];
      $("#loadStatus").textContent = `2단계 소득·재산 신고서 OCR 분석 중… (${it.f.name} ${it.p}쪽)`;
      setBar(0.89 + (i / Math.max(1, assetItems.length)) * 0.10);
      const pg = await it.f.doc.getPage(it.p);
      const r = await CS.parsers.parseIncomeAssetPage(pg, it.rot, DATA.applicant.name || "");
      DATA.incomes.push(...r.incomes);
      for (const nm of r.memberNames || []) {
        if (nm && !DATA.incomeAssetMembers.includes(nm)) DATA.incomeAssetMembers.push(nm);
      }
      DATA.assets.push(...r.assets);
      if (!DATA.previews.income_asset) {
        DATA.previews.income_asset = r.previewDataUrl;
        DATA.overlays.income_asset = r.overlays;
      }
      incSources.push(`소득재산신고서(${it.p}쪽, ${r.source})`);
      astSources.push(`소득재산신고서(${it.p}쪽, ${r.source})`);
    }

    DATA.meta.income = incSources.length
      ? `인식 서류: ${incSources.join(", ")} · 추출 ${DATA.incomes.length}건 (수동 추가·수정 가능)`
      : "근로활동 및 소득신고서·소득재산신고서 미감지 — 아래에서 직접 수동 입력할 수 있습니다.";
    DATA.meta.asset = astSources.length
      ? `인식 서류: ${astSources.join(", ")} · 추출 ${DATA.assets.length}건 (수동 추가·수정 가능)`
      : "소득재산신고서 미감지 — 아래에서 재산·부채를 수동 입력할 수 있습니다.";

    scriptManualLock = false;
    $("#lockNote").classList.remove("show");

    syncEditorsFromData();
    const firstPv =
      DATA.previews.p1 ? "p1"
      : DATA.previews.p2 ? "p2"
      : DATA.previews.lease ? "lease"
      : DATA.previews.work_income ? "work_income"
      : DATA.previews.income_asset ? "income_asset"
      : "p1";
    setPreviewTab(firstPv);
    refreshScript(true);
  }

  async function runFullPipeline() {
    if (busy || !FILES.length) return;
    busy = true;
    $("#btnRunAll").disabled = true;
    $("#btnReExtract").disabled = true;
    $("#btnOpenImgSave2").disabled = true;
    try {
      await classifyAllPages();
      await extractAssignedPages();
      const summary = CS.parsers.summarizeBenefits(DATA.checks);
      $("#loadStatus").textContent =
        `분석 완료 · 총 ${PAGES.length}쪽 분류 · 신청구분: ${summary.headline}`;
    } catch (e) {
      console.error(e);
      $("#loadStatus").textContent = "분석 중 오류 발생: " + (e && e.message ? e.message : String(e));
    } finally {
      setBar(null);
      busy = false;
      $("#btnRunAll").disabled = !FILES.length;
      $("#btnReExtract").disabled = !PAGES.length;
      $("#btnOpenImgSave2").disabled = !PAGES.length;
    }
  }

  async function runExtractOnly() {
    if (busy || !PAGES.length) return;
    busy = true;
    $("#btnRunAll").disabled = true;
    $("#btnReExtract").disabled = true;
    try {
      await extractAssignedPages();
      const summary = CS.parsers.summarizeBenefits(DATA.checks);
      $("#loadStatus").textContent = `재추출 완료 · 신청구분: ${summary.headline}`;
      showToast("지정된 서식 기준으로 다시 추출했습니다.");
    } catch (e) {
      console.error(e);
      $("#loadStatus").textContent = "재추출 오류: " + (e && e.message ? e.message : String(e));
    } finally {
      setBar(null);
      busy = false;
      $("#btnRunAll").disabled = !FILES.length;
      $("#btnReExtract").disabled = !PAGES.length;
    }
  }

  /* ---------- 2단계 미리보기 + 오버레이 + 편집 패널 ---------- */
  function setPreviewTab(key) {
    activePreview = key;
    document.querySelectorAll("#pvTabs button").forEach((b) => b.classList.toggle("on", b.dataset.pv === key));
    renderPreview();
  }

  function setEditorTab(key) {
    document.querySelectorAll("#edTabs button").forEach((b) => b.classList.toggle("on", b.dataset.ed === key));
    $("#edP1").classList.toggle("on", key === "p1");
    $("#edP2").classList.toggle("on", key === "p2");
    $("#edLease").classList.toggle("on", key === "lease");
    $("#edIncome").classList.toggle("on", key === "income");
    $("#edAsset").classList.toggle("on", key === "asset");
    if (key === "income") {
      if (DATA.previews.work_income) setPreviewTab("work_income");
      else if (DATA.previews.income_asset) setPreviewTab("income_asset");
    } else if (key === "asset") {
      if (DATA.previews.income_asset) setPreviewTab("income_asset");
    } else if (DATA.previews[key]) {
      setPreviewTab(key);
    }
  }

  function renderPreview() {
    const src = DATA.previews[activePreview];
    const wrap = $("#pvWrap"), empty = $("#pvEmpty"), img = $("#pvImg"), ov = $("#ovLayer");
    const emptyMsgs = {
      p1: "분류된 「사회보장급여 신청(변경)서 1쪽」이 없습니다.",
      p2: "분류된 「사회보장급여 신청(변경)서 2쪽」이 없습니다.",
      lease: "분류된 「임대차계약서 / 사용대차 확인서」가 없습니다.",
      work_income: "분류된 「근로활동 및 소득신고서」가 없습니다.",
      income_asset: "분류된 「소득·재산 신고서」가 없습니다.",
    };
    if (!src) {
      wrap.style.display = "none";
      empty.style.display = "";
      empty.textContent = emptyMsgs[activePreview] || "표시할 미리보기가 없습니다.";
      return;
    }
    empty.style.display = "none";
    wrap.style.display = "inline-block";
    wrap.style.width = `${Math.round(previewZoom * 100)}%`;
    img.src = src;
    $("#zoomLbl").textContent = `${Math.round(previewZoom * 100)}%`;

    const showOv = $("#chkOverlay").checked;
    const list = showOv ? DATA.overlays[activePreview] || [] : [];
    ov.innerHTML = "";
    for (const item of list) {
      const box = document.createElement("div");
      let cls = "ov-box";
      if (activePreview === "p2") {
        const isChk = !!DATA.checks[item.id];
        cls += isChk ? " checked" : item.kind === "uncertain" ? " uncertain" : " unchecked";
      } else if (item.kind === "family") {
        cls += " family";
      } else if (item.kind === "checked") {
        cls += " checked";
      }
      box.className = cls;
      box.style.left = `${(item.rect.x * 100).toFixed(3)}%`;
      box.style.top = `${(item.rect.y * 100).toFixed(3)}%`;
      box.style.width = `${(item.rect.w * 100).toFixed(3)}%`;
      box.style.height = `${(item.rect.h * 100).toFixed(3)}%`;
      box.title =
        activePreview === "p2"
          ? `${item.label} (${DATA.checks[item.id] ? "체크됨" : "미체크"} · 클릭하여 전환)`
          : `${item.label}: ${item.value || ""}`;
      if (activePreview === "p2") {
        box.onclick = (e) => {
          e.stopPropagation();
          DATA.checks[item.id] = !DATA.checks[item.id];
          syncP2Checkboxes();
          renderBenefitBanner();
          renderPreview();
          refreshScript(false);
        };
      }
      ov.appendChild(box);
    }
  }

  function renderBenefitBanner() {
    const s = CS.parsers.summarizeBenefits(DATA.checks);
    const box = $("#benefitBanner");
    if (!s.categories.length) {
      box.innerHTML = `<span class="ttl">신청 급여 구분:</span><span class="cat-pill empty">선택된 급여 없음 (급여 체크 탭에서 확인·선택하세요)</span>`;
      return;
    }
    const pills = s.categories
      .map((cat) => {
        let cls = "cat-pill";
        if (cat.type === "기초연금") cls += " pension";
        else if (cat.type.includes("장애")) cls += " disability";
        else if (cat.type.includes("요금감면")) cls += " discount";
        else if (cat.type !== "맞춤형급여신청") cls += " other";
        const label = cat.detail ? `${cat.type} (${cat.detail})` : cat.type;
        return `<span class="${cls}">${esc(label)}</span>`;
      })
      .join("");
    box.innerHTML = `<span class="ttl">신청 급여 구분:</span>${pills}`;
  }

  const CHECKBOX_UI_GROUPS = [
    { title: "기초생활보장 (맞춤형급여신청)", primary: true, ids: ["livelihood", "medical", "housing", "housing_own", "housing_rent", "housing_other", "education"] },
    { title: "노인 (기초연금)", primary: true, ids: ["basic_pension", "basic_pension_spouse"] },
    { title: "장애인 (장애인연금 · 장애수당)", primary: true, ids: ["disability_pension", "disability_pension_spouse", "disability_pension_chasangwi", "disability_allowance", "disabled_child_care", "disabled_child_allowance", "disability_loan"] },
    { title: "한부모 · 차상위 · 기타", primary: false, ids: ["single_parent", "youth_single_parent", "near_poor_confirm", "near_poor_medical", "near_poor_self", "facility", "asset_building", "other_law_medical", "greenbelt_support", "service_referral", "multicultural_edu", "family_center"] },
    { title: "영유아 · 아동 · 청소년", primary: false, ids: ["parent_benefit", "childcare_allowance", "idolbom_full", "idolbom_part", "child_allowance", "edu_support", "youth_foster", "youth_special"] },
    { title: "복지대상자 요금감면(대행)신청", primary: false, ids: ["discount_all", "discount_elec", "discount_tv", "discount_mobile", "discount_heat", "discount_gas", "discount_landline"] },
  ];

  function buildP2CheckboxPanel() {
    const wrap = $("#p2CheckGroups");
    wrap.innerHTML = CHECKBOX_UI_GROUPS.map((grp) => {
      const items = grp.ids
        .map((id) => {
          const def = CS.parsers.P2_CHECKBOXES.find((b) => b.id === id);
          if (!def) return "";
          return `<label class="cb-item" data-cbwrap="${id}"><input type="checkbox" data-cbid="${id}"><span>${esc(def.label)}</span></label>`;
        })
        .join("");
      return `<div class="cb-group${grp.primary ? " primary-grp" : ""}"><div class="cb-group-title">${esc(grp.title)}</div><div class="cb-list">${items}</div></div>`;
    }).join("");

    wrap.querySelectorAll("input[data-cbid]").forEach((inp) => {
      inp.onchange = () => {
        const id = inp.dataset.cbid;
        DATA.checks[id] = inp.checked;
        if ((id === "housing_own" || id === "housing_rent" || id === "housing_other") && inp.checked) {
          DATA.checks.housing = true;
        }
        syncP2Checkboxes();
        renderBenefitBanner();
        if (activePreview === "p2") renderPreview();
        refreshScript(false);
      };
    });
  }

  function syncP2Checkboxes() {
    const unc = new Set(DATA.uncertainIds || []);
    document.querySelectorAll("#p2CheckGroups input[data-cbid]").forEach((inp) => {
      const id = inp.dataset.cbid;
      const on = !!DATA.checks[id];
      inp.checked = on;
      const lbl = inp.closest(".cb-item");
      if (lbl) {
        lbl.classList.toggle("checked-hi", on);
        lbl.classList.toggle("uncertain", !on && unc.has(id));
      }
    });
  }

  function renderFamilyTable() {
    const tb = $("#famTbl tbody");
    const hh = CS.generator.computeHousehold(DATA.applicant, DATA.family);
    $("#famSummary").textContent = `(${hh.label} · 기재 ${DATA.family.length}명)`;
    if (!DATA.family.length) {
      tb.innerHTML = `<tr><td colspan="9" class="small" style="text-align:center;padding:12px">기재된 가족사항이 없습니다. 필요 시 「＋ 가구원 추가」를 눌러 입력하세요.</td></tr>`;
      return;
    }
    tb.innerHTML = DATA.family
      .map(
        (m, i) => `<tr data-fi="${i}">
          <td><input type="text" data-fk="relation" value="${esc(m.relation)}"></td>
          <td><input type="text" data-fk="name" value="${esc(m.name)}"></td>
          <td><input type="text" data-fk="rrn" value="${esc(m.rrn)}"></td>
          <td><input type="text" data-fk="cohabit" value="${esc(m.cohabit)}"></td>
          <td><input type="text" data-fk="health" value="${esc(m.health)}"></td>
          <td><input type="text" data-fk="job" value="${esc(m.job)}"></td>
          <td><input type="text" data-fk="workplace" value="${esc(m.workplace)}"></td>
          <td><input type="text" data-fk="phone" value="${esc(m.phone)}"></td>
          <td><button class="small danger" data-fdel="${i}" style="border:0;padding:2px 6px" title="행 삭제">×</button></td>
        </tr>`
      )
      .join("");
    tb.querySelectorAll("input[data-fk]").forEach((inp) => {
      inp.oninput = () => {
        const fi = +inp.closest("tr").dataset.fi;
        if (!DATA.family[fi]) return;
        DATA.family[fi][inp.dataset.fk] = inp.value;
        const hh2 = CS.generator.computeHousehold(DATA.applicant, DATA.family);
        $("#famSummary").textContent = `(${hh2.label} · 기재 ${DATA.family.length}명)`;
        refreshScript(false);
      };
    });
    tb.querySelectorAll("button[data-fdel]").forEach((b) => {
      b.onclick = () => {
        DATA.family.splice(+b.dataset.fdel, 1);
        renderFamilyTable();
        refreshScript(false);
      };
    });
  }

  function updateIncomeTotalBadge() {
    const tot = DATA.incomes.reduce((s, it) => s + (Number.isFinite(Number(it.amount)) ? Number(it.amount) : 0), 0);
    $("#incTotalBadge").textContent = tot > 0 ? `월 합계 ${CS.parsers.formatMoney(tot, "both")}` : "합계 0원";
  }

  function renderIncomeTable() {
    const tb = $("#incTbl tbody");
    updateIncomeTotalBadge();
    if (!DATA.incomes.length) {
      tb.innerHTML = `<tr><td colspan="6" class="small" style="text-align:center;padding:14px">추출된 소득이 없습니다. 「＋ 소득 항목 추가」 또는 「가족사항 불러오기」로 수동 입력할 수 있습니다.</td></tr>`;
      return;
    }
    tb.innerHTML = DATA.incomes
      .map(
        (it, i) => `<tr data-ii="${i}">
          <td><input type="text" data-ik="memberName" value="${esc(it.memberName)}" placeholder="성명"></td>
          <td><input type="text" data-ik="category" list="incomeCatList" value="${esc(it.category)}" placeholder="예: 상시근로"></td>
          <td><input type="text" data-ik="amount" value="${it.amount != null ? Number(it.amount).toLocaleString("ko-KR") : ""}" placeholder="예: 1,500,000"></td>
          <td><input type="text" data-ik="note" value="${esc(it.note || "")}" placeholder="근무처·산출근거"></td>
          <td><span class="small">${esc(it.source || "수동입력")}</span></td>
          <td><button class="small danger" data-idel="${i}" style="border:0;padding:2px 6px" title="삭제">×</button></td>
        </tr>`
      )
      .join("");
    tb.querySelectorAll("input[data-ik]").forEach((inp) => {
      inp.oninput = () => {
        const idx = +inp.closest("tr").dataset.ii;
        const item = DATA.incomes[idx];
        if (!item) return;
        const k = inp.dataset.ik;
        if (k === "amount") {
          item.amount = inp.value.trim() ? CS.parsers.parseKoreanMoney(inp.value) : null;
          updateIncomeTotalBadge();
        } else {
          item[k] = inp.value;
        }
        refreshScript(false);
      };
    });
    tb.querySelectorAll("button[data-idel]").forEach((b) => {
      b.onclick = () => {
        DATA.incomes.splice(+b.dataset.idel, 1);
        renderIncomeTable();
        refreshScript(false);
      };
    });
  }

  function renderAssetTable() {
    const tb = $("#astTbl tbody");
    if (!DATA.assets.length) {
      tb.innerHTML = `<tr><td colspan="6" class="small" style="text-align:center;padding:14px">기록된 재산·부채가 없습니다. 「＋ 재산 추가」 또는 「＋ 부채 추가」로 수동 입력할 수 있습니다.</td></tr>`;
      return;
    }
    tb.innerHTML = DATA.assets
      .map(
        (it, i) => `<tr data-ai="${i}">
          <td>
            <select data-ak="isDebt">
              <option value="0"${!it.isDebt ? " selected" : ""}>재산</option>
              <option value="1"${it.isDebt ? " selected" : ""}>부채</option>
            </select>
          </td>
          <td><input type="text" data-ak="category" list="assetCatList" value="${esc(it.category)}" placeholder="예: 금융재산"></td>
          <td><input type="text" data-ak="detail" value="${esc(it.detail || "")}" placeholder="차량명·세부내용"></td>
          <td><input type="text" data-ak="amount" value="${it.amount != null ? Number(it.amount).toLocaleString("ko-KR") : ""}" placeholder="예: 5,000,000"></td>
          <td><span class="small">${esc(it.source || "수동입력")}</span></td>
          <td><button class="small danger" data-adel="${i}" style="border:0;padding:2px 6px" title="삭제">×</button></td>
        </tr>`
      )
      .join("");
    tb.querySelectorAll("input[data-ak], select[data-ak]").forEach((el) => {
      const handler = () => {
        const idx = +el.closest("tr").dataset.ai;
        const item = DATA.assets[idx];
        if (!item) return;
        const k = el.dataset.ak;
        if (k === "isDebt") item.isDebt = el.value === "1";
        else if (k === "amount") item.amount = el.value.trim() ? CS.parsers.parseKoreanMoney(el.value) : null;
        else item[k] = el.value;
        refreshScript(false);
      };
      el.oninput = handler;
      el.onchange = handler;
    });
    tb.querySelectorAll("button[data-adel]").forEach((b) => {
      b.onclick = () => {
        DATA.assets.splice(+b.dataset.adel, 1);
        renderAssetTable();
        refreshScript(false);
      };
    });
  }

  function updateMoneyPreviewLabels() {
    $("#depositPreview").textContent =
      DATA.lease.deposit != null ? `→ ${CS.parsers.formatManUnit(DATA.lease.deposit)}` : "";
    $("#rentPreview").textContent =
      DATA.lease.monthlyRent != null ? `→ ${CS.parsers.formatManUnit(DATA.lease.monthlyRent)}` : "";
    const convParts = [];
    if (DATA.lease.baseDeposit != null && DATA.lease.convertedDeposit != null && DATA.lease.convertedDeposit > 0) {
      convParts.push(`보증금 기본 ${DATA.lease.baseDeposit.toLocaleString("ko-KR")} + 전환 ${DATA.lease.convertedDeposit.toLocaleString("ko-KR")}`);
    }
    if (DATA.lease.baseRent != null && DATA.lease.convertedRent != null && DATA.lease.baseRent !== DATA.lease.convertedRent) {
      convParts.push(`임대료 기본 ${DATA.lease.baseRent.toLocaleString("ko-KR")} → 전환 ${DATA.lease.convertedRent.toLocaleString("ko-KR")}`);
    }
    $("#leaseConvInfo").value = convParts.join(" / ");
  }

  function syncEditorsFromData() {
    $("#appName").value = DATA.applicant.name || "";
    $("#appRrn").value = DATA.applicant.rrn || "";
    $("#appRel").value = DATA.applicant.relation || "";
    $("#appMobile").value = DATA.applicant.mobile || "";
    $("#appTel").value = DATA.applicant.tel || "";
    $("#appSpouse").value = DATA.spouseStatus || "";
    $("#appHouseholdType").value = DATA.applicant.householdType || "";
    $("#appAddr").value = DATA.applicant.address || "";
    $("#appActualAddr").value = DATA.applicant.actualAddress || "";
    $("#p1Meta").textContent = DATA.meta.p1 || "";
    renderFamilyTable();

    $("#p2Meta").textContent = DATA.meta.p2 || "체크박스를 확인·수정하면 신청 구분과 상담 스크립트가 즉시 반영됩니다.";
    syncP2Checkboxes();
    renderBenefitBanner();

    $("#leaseDocType").value = DATA.lease.docType || "";
    $("#leaseCategory").value = DATA.lease.housingCategory || "";
    $("#leaseDeposit").value = DATA.lease.deposit != null ? DATA.lease.deposit.toLocaleString("ko-KR") : "";
    $("#leaseRent").value = DATA.lease.monthlyRent != null ? DATA.lease.monthlyRent.toLocaleString("ko-KR") : "";
    $("#leasePeriod").value = DATA.lease.contractPeriod || "";
    $("#leaseAddr").value = DATA.lease.address || "";
    $("#leaseRawText").value = DATA.lease.rawText || "";
    $("#leaseMeta").textContent = DATA.meta.lease || "";
    updateMoneyPreviewLabels();

    $("#incomeMeta").textContent = DATA.meta.income || "근로활동 및 소득신고서 또는 소득재산신고서를 넣으면 자동 인식되며, 직접 수동 입력할 수 있습니다.";
    renderIncomeTable();

    $("#assetMeta").textContent = DATA.meta.asset || "소득재산신고서 기록을 참고하며, 없는 경우 수동 입력할 수 있습니다.";
    renderAssetTable();
  }
  /* ---------- 서식 자동 분류 이미지 저장 팝업 ---------- */
  function showImgFolderUI() {
    const el = $("#imgFolderName"), openBtn = $("#btnOpenImgFolder");
    if (NATIVE) {
      el.textContent = IMG_SAVE.dirPath || "선택 안 함";
      el.classList.toggle("set", !!IMG_SAVE.dirPath);
      openBtn.style.display = IMG_SAVE.dirPath ? "" : "none";
    } else if (IMG_SAVE.dirHandle) {
      el.textContent = "📁 " + IMG_SAVE.dirHandle.name;
      el.classList.add("set");
      openBtn.style.display = "none";
    } else {
      el.textContent = window.showDirectoryPicker ? "선택 안 함" : "ZIP 내려받기 사용";
      el.classList.remove("set");
      openBtn.style.display = "none";
    }
  }

  function updateImgFormatUI() {
    document.querySelectorAll("#imgFmtSeg button").forEach((b) => b.classList.toggle("on", b.dataset.v === IMG_SAVE.fmt));
    $("#imgQualField").style.display = IMG_SAVE.fmt === "jpg" ? "" : "none";
    renderImgExportTable();
  }

  function renderImgExportTable() {
    const tb = $("#imgTbl tbody");
    if (!PAGES.length) {
      tb.innerHTML = `<tr><td colspan="5" class="small" style="text-align:center;padding:24px">1단계에서 PDF를 먼저 불러와 주세요.</td></tr>`;
      $("#btnImgSaveFolder").disabled = true;
      $("#btnImgZip").disabled = true;
      return;
    }
    const suffix = $("#imgSuffix").value || "";
    const checkedItems = PAGES.filter((x) => x.checked);
    const finalChecked = CS.classifier.buildFinalExportNames(
      checkedItems.map((x) => x.fname),
      suffix,
      IMG_SAVE.fmt
    );
    const finalMap = new Map();
    checkedItems.forEach((it, idx) => finalMap.set(it, finalChecked[idx]));

    tb.innerHTML = PAGES.map((it, idx) => {
      const fin = it.checked ? finalMap.get(it) : "(저장 안 함)";
      return `<tr data-pi="${idx}">
        <td style="text-align:center"><input type="checkbox" class="img-chk"${it.checked ? " checked" : ""}></td>
        <td>${it.p}쪽</td>
        <td class="small" title="${esc(it.f.name)}">${esc(it.f.name)}</td>
        <td><input type="text" class="img-fn" value="${esc(it.fname)}"></td>
        <td class="small" style="${it.checked ? "color:var(--text);font-weight:600" : "color:var(--bad)"}">${esc(fin)}</td>
      </tr>`;
    }).join("");

    tb.querySelectorAll("input.img-chk").forEach((chk) => {
      chk.onchange = () => {
        const it = PAGES[+chk.closest("tr").dataset.pi];
        if (!it) return;
        it.checked = chk.checked;
        renderImgExportTable();
      };
    });
    tb.querySelectorAll("input.img-fn").forEach((inp) => {
      inp.oninput = () => {
        const it = PAGES[+inp.closest("tr").dataset.pi];
        if (!it) return;
        it.fname = inp.value;
        it.fnameEdited = true;
        // 최종 파일명 열만 가볍게 갱신
        const suffixNow = $("#imgSuffix").value || "";
        const checkedNow = PAGES.filter((x) => x.checked);
        const finalsNow = CS.classifier.buildFinalExportNames(checkedNow.map((x) => x.fname), suffixNow, IMG_SAVE.fmt);
        const mapNow = new Map();
        checkedNow.forEach((x, k) => mapNow.set(x, finalsNow[k]));
        tb.querySelectorAll("tr[data-pi]").forEach((tr) => {
          const item = PAGES[+tr.dataset.pi];
          tr.lastElementChild.textContent = item.checked ? mapNow.get(item) : "(저장 안 함)";
        });
      };
    });

    const hasSel = checkedItems.length > 0;
    $("#btnImgSaveFolder").disabled = IMG_SAVE.busy || !hasSel;
    $("#btnImgZip").disabled = IMG_SAVE.busy || !hasSel;
    if (!IMG_SAVE.busy) {
      $("#imgStatus").textContent = `저장 대상 ${checkedItems.length} / ${PAGES.length}쪽`;
    }
  }

  function openImgSaveModal() {
    if (!PAGES.length) {
      showToast("먼저 1단계에서 PDF 파일을 불러와 서식 분류를 진행해 주세요.");
      return;
    }
    recomputePageExportNames();
    // 신청인 성명이 추출되어 있고 뒷말 칸이 비어 있으면 자동 제안
    if (!$("#imgSuffix").value.trim() && DATA.applicant.name) {
      $("#imgSuffix").value = "_" + DATA.applicant.name;
    }
    $("#imgDpi").value = IMG_SAVE.dpi;
    $("#imgQual").value = IMG_SAVE.qual;
    showImgFolderUI();
    updateImgFormatUI();
    $("#imgModal").classList.add("show");
  }

  function closeImgSaveModal() {
    if (IMG_SAVE.busy) return;
    $("#imgModal").classList.remove("show");
  }

  async function renderPageImageBlob(item, dpi, fmt, quality) {
    const pg = await item.f.doc.getPage(item.p);
    const scale = (Number(dpi) || 300) / 72;
    const vp = pg.getViewport({ scale, rotation: pg.rotate + (item.rot || 0) });
    const c = document.createElement("canvas");
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    const mime = fmt === "png" ? "image/png" : "image/jpeg";
    const blob = await new Promise((res) => c.toBlob(res, mime, fmt === "jpg" ? Number(quality) || 0.9 : undefined));
    c.width = 0;
    c.height = 0;
    return blob;
  }

  async function buildClassifiedZipBlob(onProg) {
    const targets = PAGES.filter((x) => x.checked);
    if (!targets.length) throw new Error("저장할 쪽을 하나 이상 선택해 주세요.");
    const suffix = $("#imgSuffix").value || "";
    const names = CS.classifier.buildFinalExportNames(targets.map((x) => x.fname), suffix, IMG_SAVE.fmt);
    const dpi = +$("#imgDpi").value || 300;
    const qual = +$("#imgQual").value || 0.9;

    const zipLib = await CS.ocr.loadZipLib();
    const bw = new zipLib.BlobWriter("application/zip");
    const zw = new zipLib.ZipWriter(bw);
    for (let i = 0; i < targets.length; i++) {
      if (onProg) onProg(i, targets.length, names[i]);
      const blob = await renderPageImageBlob(targets[i], dpi, IMG_SAVE.fmt, qual);
      await zw.add(names[i], new zipLib.BlobReader(blob), { level: 0 });
      await sleep(0);
    }
    const zipBlob = await zw.close();
    return { zipBlob, count: targets.length, names };
  }

  async function saveImagesToFolder() {
    if (IMG_SAVE.busy) return;
    const targets = PAGES.filter((x) => x.checked);
    if (!targets.length) { showToast("저장할 쪽을 선택해 주세요."); return; }

    if (NATIVE) {
      if (!IMG_SAVE.dirPath) {
        const picked = await NATIVE.pickFolder("");
        if (!picked) return;
        IMG_SAVE.dirPath = picked;
        lsSet("cs.imgDir", picked);
        showImgFolderUI();
      }
    } else if (window.showDirectoryPicker) {
      if (!IMG_SAVE.dirHandle) {
        try {
          IMG_SAVE.dirHandle = await window.showDirectoryPicker({ mode: "readwrite", id: "cs-img-dir" });
          showImgFolderUI();
        } catch (e) { return; }
      }
    } else {
      $("#imgStatus").textContent = "이 브라우저에서는 폴더 직접 저장을 지원하지 않습니다. 「📦 ZIP으로 내려받기」를 이용해 주세요.";
      return;
    }

    const suffix = $("#imgSuffix").value || "";
    const names = CS.classifier.buildFinalExportNames(targets.map((x) => x.fname), suffix, IMG_SAVE.fmt);
    const dpi = +$("#imgDpi").value || 300;
    const qual = +$("#imgQual").value || 0.9;

    IMG_SAVE.busy = true;
    renderImgExportTable();
    try {
      for (let i = 0; i < targets.length; i++) {
        $("#imgStatus").textContent = `이미지 저장 중… (${i + 1}/${targets.length}) ${names[i]}`;
        setBar(i / targets.length, "#imgBar");
        const blob = await renderPageImageBlob(targets[i], dpi, IMG_SAVE.fmt, qual);
        if (NATIVE) {
          const fullPath = NATIVE.join(IMG_SAVE.dirPath, names[i]);
          const bytes = new Uint8Array(await blob.arrayBuffer());
          await NATIVE.writeFile(fullPath, bytes);
        } else {
          const fh = await IMG_SAVE.dirHandle.getFileHandle(names[i], { create: true });
          const w = await fh.createWritable();
          await w.write(blob);
          await w.close();
        }
        await sleep(0);
      }
      setBar(1, "#imgBar");
      $("#imgStatus").textContent = `✔ ${targets.length}개 서식 이미지를 저장했습니다.`;
      showToast(`${targets.length}개 서식 이미지를 폴더에 저장했습니다.`);
    } catch (e) {
      console.error(e);
      $("#imgStatus").textContent = "저장 오류: " + (e && e.message ? e.message : String(e));
    } finally {
      setTimeout(() => setBar(null, "#imgBar"), 500);
      IMG_SAVE.busy = false;
      renderImgExportTable();
    }
  }

  async function downloadImagesAsZip() {
    if (IMG_SAVE.busy) return;
    IMG_SAVE.busy = true;
    renderImgExportTable();
    try {
      const { zipBlob, count } = await buildClassifiedZipBlob((i, tot, name) => {
        $("#imgStatus").textContent = `ZIP 생성 중… (${i + 1}/${tot}) ${name}`;
        setBar(i / tot, "#imgBar");
      });
      setBar(1, "#imgBar");
      const date = ($("#consultDate").value || CS.generator.todayIso()).replace(/-/g, "");
      const sfx = CS.classifier.cleanFileName($("#imgSuffix").value || "");
      const zipName = `서식분류_${date}${sfx ? (sfx.startsWith("_") ? sfx : "_" + sfx) : ""}.zip`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(zipBlob);
      a.download = zipName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      $("#imgStatus").textContent = `✔ ${count}쪽을 ZIP 파일(${zipName})로 내려받았습니다.`;
      showToast(`ZIP 내려받기 완료 (${count}쪽)`);
    } catch (e) {
      console.error(e);
      $("#imgStatus").textContent = "ZIP 생성 오류: " + (e && e.message ? e.message : String(e));
    } finally {
      setTimeout(() => setBar(null, "#imgBar"), 500);
      IMG_SAVE.busy = false;
      renderImgExportTable();
    }
  }

  /* ---------- 3단계: 상담 스크립트 생성 · 복사 · 저장 ---------- */
  function refreshScript(force) {
    if (scriptManualLock && !force) return;
    if (force) {
      scriptManualLock = false;
      $("#lockNote").classList.remove("show");
    }
    const text = CS.generator.generateScript(DATA, {
      style: PREFS.style,
      rrnMode: PREFS.rrnMode,
      moneyMode: PREFS.moneyMode,
      consultDate: $("#consultDate").value || CS.generator.todayIso(),
      officerName: $("#officerName").value.trim(),
      memo: $("#consultMemo").value,
      customTemplate: PREFS.customTemplate,
    });
    $("#scriptOut").value = text;
    updateCharCount();
  }

  function updateCharCount() {
    const t = $("#scriptOut").value || "";
    $("#charCount").textContent = `${t.length.toLocaleString("ko-KR")}자 · ${t.split(/\r?\n/).length}줄`;
  }

  function suggestedScriptFilename(ext) {
    const date = ($("#consultDate").value || CS.generator.todayIso()).replace(/-/g, "");
    const name = (DATA.applicant.name || "상담내용").replace(/[\\/:*?"<>|]/g, "").trim();
    return `상담스크립트_${name}_${date}.${ext}`;
  }

  async function saveScriptFile(ext) {
    const text = $("#scriptOut").value || "";
    const defName = suggestedScriptFilename(ext);
    if (NATIVE && NATIVE.saveTextDialog && NATIVE.writeTextFile) {
      const target = await NATIVE.saveTextDialog(defName, ext);
      if (!target) return;
      await NATIVE.writeTextFile(target, text);
      showToast(`저장 완료: ${target}`);
      return;
    }
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = defName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    showToast(`파일 내려받기: ${defName}`);
  }

  /* ---------- 이벤트 바인딩 ---------- */
  function bindEvents() {
    const drop = $("#drop");
    drop.onclick = async () => {
      if (NATIVE && NATIVE.openPdfs) {
        const ps = await NATIVE.openPdfs();
        if (ps && ps.length) {
          addPdfSources(ps.map((p) => ({ name: p.replace(/^.*[\\/]/, ""), read: () => NATIVE.readFile(p) })));
        }
        return;
      }
      $("#pdfInput").click();
    };
    $("#pdfInput").onchange = (e) => {
      const fs = [...e.target.files].map((f) => ({ name: f.name, read: async () => new Uint8Array(await f.arrayBuffer()) }));
      e.target.value = "";
      addPdfSources(fs);
    };
    ["dragenter", "dragover"].forEach((t) =>
      drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); })
    );
    ["dragleave", "drop"].forEach((t) =>
      drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); })
    );
    drop.addEventListener("drop", (e) => {
      const fs = [...e.dataTransfer.files].map((f) => ({ name: f.name, read: async () => new Uint8Array(await f.arrayBuffer()) }));
      addPdfSources(fs);
    });
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());

    $("#btnRunAll").onclick = runFullPipeline;
    $("#btnReExtract").onclick = runExtractOnly;
    $("#btnOpenImgSave").onclick = openImgSaveModal;
    $("#btnOpenImgSave2").onclick = openImgSaveModal;

    document.querySelectorAll("#pvTabs button").forEach((b) => (b.onclick = () => setPreviewTab(b.dataset.pv)));
    document.querySelectorAll("#edTabs button").forEach((b) => (b.onclick = () => setEditorTab(b.dataset.ed)));
    $("#chkOverlay").onchange = renderPreview;
    $("#btnZoomIn").onclick = () => { previewZoom = Math.min(2.4, +(previewZoom + 0.2).toFixed(2)); renderPreview(); };
    $("#btnZoomOut").onclick = () => { previewZoom = Math.max(0.6, +(previewZoom - 0.2).toFixed(2)); renderPreview(); };

    // 신청인 + 가구구성 인라인 수정
    const appBindings = [
      ["#appName", "name"], ["#appRrn", "rrn"], ["#appRel", "relation"],
      ["#appMobile", "mobile"], ["#appTel", "tel"], ["#appHouseholdType", "householdType"],
      ["#appAddr", "address"], ["#appActualAddr", "actualAddress"],
    ];
    for (const [sel, key] of appBindings) {
      $(sel).oninput = (e) => {
        DATA.applicant[key] = e.target.value;
        if (key === "name" || key === "rrn") {
          const hh = CS.generator.computeHousehold(DATA.applicant, DATA.family);
          $("#famSummary").textContent = `(${hh.label} · 기재 ${DATA.family.length}명)`;
        }
        refreshScript(false);
      };
    }
    $("#appSpouse").onchange = (e) => { DATA.spouseStatus = e.target.value; refreshScript(false); };
    $("#btnAddFam").onclick = () => {
      DATA.family.push({ relation: "", name: "", rrn: "", cohabit: "동거", education: "", health: "", job: "", workplace: "", phone: "" });
      renderFamilyTable();
      refreshScript(false);
    };
    $("#btnClearChecks").onclick = () => {
      DATA.checks = {};
      DATA.uncertainIds = [];
      syncP2Checkboxes();
      renderBenefitBanner();
      if (activePreview === "p2") renderPreview();
      refreshScript(false);
    };

    // 주거사항 인라인 수정
    const parseMoneyField = (val) => {
      const s = String(val || "").trim();
      return s ? CS.parsers.parseKoreanMoney(s) : null;
    };
    $("#leaseDocType").oninput = (e) => { DATA.lease.docType = e.target.value; refreshScript(false); };
    $("#leaseCategory").oninput = (e) => { DATA.lease.housingCategory = e.target.value; refreshScript(false); };
    $("#leaseDeposit").oninput = (e) => { DATA.lease.deposit = parseMoneyField(e.target.value); updateMoneyPreviewLabels(); refreshScript(false); };
    $("#leaseRent").oninput = (e) => { DATA.lease.monthlyRent = parseMoneyField(e.target.value); updateMoneyPreviewLabels(); refreshScript(false); };
    $("#leasePeriod").oninput = (e) => { DATA.lease.contractPeriod = e.target.value; refreshScript(false); };
    $("#leaseAddr").oninput = (e) => { DATA.lease.address = e.target.value; refreshScript(false); };

    // 소득사항 수동 추가 / 가족사항 불러오기
    $("#btnAddInc").onclick = () => {
      DATA.incomes.push({ memberName: DATA.applicant.name || "", category: "상시근로", amount: null, note: "", source: "수동입력" });
      renderIncomeTable();
      refreshScript(false);
    };
    $("#btnIncFromFam").onclick = () => {
      const names = [];
      if (DATA.applicant.name) names.push(DATA.applicant.name);
      for (const m of DATA.family) {
        if (m.name && !names.includes(m.name)) names.push(m.name);
      }
      if (!names.length) { showToast("1쪽 신청인·가족사항에 성명이 없습니다."); return; }
      let added = 0;
      for (const nm of names) {
        if (!DATA.incomes.some((x) => x.memberName === nm)) {
          DATA.incomes.push({ memberName: nm, category: "상시근로", amount: null, note: "", source: "수동입력" });
          added++;
        }
      }
      renderIncomeTable();
      refreshScript(false);
      showToast(added ? `가구원 ${added}명의 소득 입력 행을 추가했습니다.` : "이미 모든 가구원이 소득 목록에 있습니다.");
    };

    // 재산/부채 수동 추가
    $("#btnAddAsset").onclick = () => {
      DATA.assets.push({ category: "금융재산", detail: "", amount: null, isDebt: false, source: "수동입력" });
      renderAssetTable();
      refreshScript(false);
    };
    $("#btnAddDebt").onclick = () => {
      DATA.assets.push({ category: "금융기관 대출금", detail: "", amount: null, isDebt: true, source: "수동입력" });
      renderAssetTable();
      refreshScript(false);
    };

    // 서식 이미지 저장 팝업 이벤트
    $("#imgClose").onclick = closeImgSaveModal;
    $("#imgCancel").onclick = closeImgSaveModal;
    $("#imgModal").addEventListener("mousedown", (e) => { if (e.target.id === "imgModal") closeImgSaveModal(); });
    document.querySelectorAll("#imgFmtSeg button").forEach((b) => {
      b.onclick = () => { IMG_SAVE.fmt = b.dataset.v; lsSet("cs.imgFmt", IMG_SAVE.fmt); updateImgFormatUI(); };
    });
    $("#imgDpi").onchange = (e) => { IMG_SAVE.dpi = e.target.value; lsSet("cs.imgDpi", IMG_SAVE.dpi); };
    $("#imgQual").onchange = (e) => { IMG_SAVE.qual = e.target.value; lsSet("cs.imgQual", IMG_SAVE.qual); };
    $("#imgSuffix").oninput = renderImgExportTable;
    $("#btnUseAppNameSuffix").onclick = () => {
      if (!DATA.applicant.name) { showToast("추출된 신청인 성명이 없습니다."); return; }
      $("#imgSuffix").value = "_" + DATA.applicant.name;
      renderImgExportTable();
    };
    $("#btnImgSelAll").onclick = () => { PAGES.forEach((x) => (x.checked = true)); renderImgExportTable(); };
    $("#btnImgSelNone").onclick = () => { PAGES.forEach((x) => (x.checked = false)); renderImgExportTable(); };
    $("#btnPickImgFolder").onclick = async () => {
      if (NATIVE) {
        const p = await NATIVE.pickFolder(IMG_SAVE.dirPath || "");
        if (p) { IMG_SAVE.dirPath = p; lsSet("cs.imgDir", p); showImgFolderUI(); }
      } else if (window.showDirectoryPicker) {
        try {
          IMG_SAVE.dirHandle = await window.showDirectoryPicker({ mode: "readwrite", id: "cs-img-dir" });
          showImgFolderUI();
        } catch (e) {}
      } else {
        showToast("이 브라우저는 폴더 선택을 지원하지 않습니다. ZIP 내려받기를 사용하세요.");
      }
    };
    $("#btnOpenImgFolder").onclick = () => { if (NATIVE && IMG_SAVE.dirPath) NATIVE.openPath(IMG_SAVE.dirPath); };
    $("#btnImgSaveFolder").onclick = saveImagesToFolder;
    $("#btnImgZip").onclick = downloadImagesAsZip;

    // 스크립트 옵션
    document.querySelectorAll("#styleSeg button").forEach((b) => {
      b.onclick = () => {
        PREFS.style = b.dataset.v;
        lsSet("cs.style", PREFS.style);
        document.querySelectorAll("#styleSeg button").forEach((x) => x.classList.toggle("on", x.dataset.v === PREFS.style));
        refreshScript(true);
      };
    });
    $("#rrnMode").onchange = (e) => { PREFS.rrnMode = e.target.value; lsSet("cs.rrnMode", PREFS.rrnMode); refreshScript(true); };
    $("#moneyMode").onchange = (e) => { PREFS.moneyMode = e.target.value; lsSet("cs.moneyMode", PREFS.moneyMode); refreshScript(true); };
    $("#consultDate").onchange = () => refreshScript(false);
    $("#officerName").oninput = (e) => { PREFS.officerName = e.target.value; lsSet("cs.officerName", PREFS.officerName); refreshScript(false); };
    $("#consultMemo").oninput = () => refreshScript(false);

    $("#scriptOut").addEventListener("input", () => {
      scriptManualLock = true;
      $("#lockNote").classList.add("show");
      updateCharCount();
    });
    $("#btnUnlockAuto").onclick = () => refreshScript(true);

    // 복사 / 저장 / 인쇄
    $("#btnCopy").onclick = async () => {
      const txt = $("#scriptOut").value || "";
      try {
        await navigator.clipboard.writeText(txt);
        showToast("상담 스크립트를 클립보드에 복사했습니다.");
      } catch (e) {
        $("#scriptOut").select();
        document.execCommand("copy");
        showToast("상담 스크립트를 복사했습니다.");
      }
    };
    $("#btnSaveTxt").onclick = () => saveScriptFile("txt");
    $("#btnSaveMd").onclick = () => saveScriptFile("md");
    $("#btnPrint").onclick = () => window.print();

    // 템플릿 모달
    $("#btnOpenTpl").onclick = () => {
      $("#tplEdit").value = PREFS.customTemplate;
      $("#tplModal").classList.add("show");
    };
    const closeTpl = () => $("#tplModal").classList.remove("show");
    $("#tplClose").onclick = closeTpl;
    $("#tplCancel").onclick = closeTpl;
    $("#tplDefault").onclick = () => { $("#tplEdit").value = CS.generator.DEFAULT_CUSTOM_TEMPLATE; };
    $("#tplSave").onclick = () => {
      PREFS.customTemplate = $("#tplEdit").value || CS.generator.DEFAULT_CUSTOM_TEMPLATE;
      lsSet("cs.customTemplate", PREFS.customTemplate);
      PREFS.style = "custom";
      lsSet("cs.style", "custom");
      document.querySelectorAll("#styleSeg button").forEach((x) => x.classList.toggle("on", x.dataset.v === "custom"));
      closeTpl();
      refreshScript(true);
      showToast("사용자 정의 템플릿을 저장하고 적용했습니다.");
    };

    // 초기화
    $("#btnResetAll").onclick = () => {
      if (busy || IMG_SAVE.busy) return;
      for (const f of FILES) { try { f.doc.destroy(); } catch (e) {} }
      FILES.length = 0;
      PAGES = [];
      DATA = emptyState();
      $("#consultMemo").value = "";
      $("#imgSuffix").value = "";
      renderChips();
      renderClassificationTable();
      syncEditorsFromData();
      renderPreview();
      refreshScript(true);
      $("#loadStatus").textContent = "초기화되었습니다.";
    };

    $("#viewer").onclick = () => { $("#viewer").style.display = "none"; };
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (OPW.resolve) { opwDone(null); return; }
        closeImgSaveModal();
        closeTpl();
        $("#viewer").style.display = "none";
      }
    });
  }

  /* ---------- 앱 시작 ---------- */
  async function init() {
    buildP2CheckboxPanel();
    bindEvents();

    $("#consultDate").value = CS.generator.todayIso();
    $("#officerName").value = PREFS.officerName || "";
    $("#rrnMode").value = PREFS.rrnMode;
    $("#moneyMode").value = PREFS.moneyMode;
    document.querySelectorAll("#styleSeg button").forEach((x) => x.classList.toggle("on", x.dataset.v === PREFS.style));

    pdfjsLib = await CS.ocr.loadPdfJs();
    const built = CS.classifier.buildReferences(root.BUILTIN_FORMS || []);
    REFS = built.refs;
    FORMS = built.forms;
    $("#refInfo").textContent = `기준 서식 ${FORMS.length}종 (${REFS.length}쪽) 준비 완료`;

    syncEditorsFromData();
    refreshScript(true);

    root.__app = {
      getState: () => ({ files: FILES.length, pages: PAGES, data: DATA, prefs: PREFS, imgSave: IMG_SAVE }),
      addPdfBytes: async (name, uint8) => { await addPdfSources([{ name, read: async () => uint8 }]); },
      openImgSaveModal,
      buildClassifiedZipBlob,
      refreshScript,
      runFullPipeline,
      runExtractOnly,
    };
    root.__ready = true;
  }

  init().catch((err) => {
    console.error("초기화 실패:", err);
    const st = $("#loadStatus");
    if (st) st.textContent = "초기화 오류: " + (err && err.message ? err.message : String(err));
  });
})(typeof globalThis !== "undefined" ? globalThis : window);