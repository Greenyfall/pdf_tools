(function (root) {
  "use strict";
  const CS = (root.CS = root.CS || {});

  /* =====================================================================
   * 1. 한국어 OCR 후처리 · 주민번호 · 연락처 · 금액 · 날짜 유틸리티
   * ===================================================================== */
  function cleanSpaces(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function cleanCellText(s) {
    return String(s || "")
      .replace(/[|｜\[\]{}【】「」『』_~`^]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function cleanKoreanName(s) {
    let t = cleanCellText(s).replace(/[0-9.,:;!?'"()<>\/\\\-=+#@$%&*]/g, "").trim();
    const parts = t.split(/\s+/).filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => /^[가-힣]{1,2}$/.test(p))) {
      t = parts.join("");
    }
    return t;
  }

  function fixDigitConfusions(s) {
    return String(s || "")
      .replace(/[Oo○ㅇQＤD]/g, "0")
      .replace(/[Il|ㅣ!]/g, "1")
      .replace(/[Zz]/g, "2")
      .replace(/[Ss]/g, "5")
      .replace(/[Bb]/g, "8")
      .replace(/[—–―ㅡ_]/g, "-");
  }

  function normalizeRRN(raw) {
    const fixed = fixDigitConfusions(raw);
    const digits = fixed.replace(/\D/g, "");
    if (digits.length >= 13) return `${digits.slice(0, 6)}-${digits.slice(6, 13)}`;
    if (digits.length >= 7) return `${digits.slice(0, 6)}-${digits.slice(6)}`;
    if (digits.length === 6) return digits;
    return cleanCellText(raw);
  }

  function parseRRNInfo(rrn, refDate) {
    const digits = fixDigitConfusions(rrn).replace(/\D/g, "");
    if (digits.length < 6) {
      return { valid: false, birthDate: "", age: null, gender: "", masked: cleanCellText(rrn) };
    }
    const yy = parseInt(digits.slice(0, 2), 10);
    const mm = parseInt(digits.slice(2, 4), 10);
    const dd = parseInt(digits.slice(4, 6), 10);
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
      return { valid: false, birthDate: "", age: null, gender: "", masked: normalizeRRN(rrn) };
    }
    const gDigit = digits.length >= 7 ? parseInt(digits[6], 10) : null;
    const now = refDate instanceof Date ? refDate : new Date();
    let century = 1900, gender = "";
    if (gDigit === 1 || gDigit === 2 || gDigit === 5 || gDigit === 6) {
      century = 1900; gender = gDigit % 2 === 1 ? "남" : "여";
    } else if (gDigit === 3 || gDigit === 4 || gDigit === 7 || gDigit === 8) {
      century = 2000; gender = gDigit % 2 === 1 ? "남" : "여";
    } else if (gDigit === 9 || gDigit === 0) {
      century = 1800; gender = gDigit === 9 ? "남" : "여";
    } else {
      century = yy <= now.getFullYear() % 100 ? 2000 : 1900;
    }
    const year = century + yy;
    let age = now.getFullYear() - year;
    const mDiff = now.getMonth() + 1 - mm;
    if (mDiff < 0 || (mDiff === 0 && now.getDate() < dd)) age--;
    const birthDate = `${year}.${String(mm).padStart(2, "0")}.${String(dd).padStart(2, "0")}`;
    const masked =
      digits.length >= 7 ? `${digits.slice(0, 6)}-${digits[6]}${"*".repeat(6)}` : digits.slice(0, 6);
    return { valid: true, birthDate, age: age >= 0 && age <= 130 ? age : null, gender, masked };
  }

  function normalizePhone(raw) {
    const d = fixDigitConfusions(raw).replace(/\D/g, "");
    if (!d) return "";
    if (d.length === 11 && /^01[016789]/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
    if (d.length === 10 && /^01[016789]/.test(d)) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
    if (d.startsWith("02")) {
      if (d.length === 9) return `02-${d.slice(2, 5)}-${d.slice(5)}`;
      if (d.length === 10) return `02-${d.slice(2, 6)}-${d.slice(6)}`;
    }
    if (d.length === 10 && d.startsWith("0")) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
    if (d.length === 11 && d.startsWith("0")) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
    if (d.length === 8) return `${d.slice(0, 4)}-${d.slice(4)}`;
    return cleanCellText(raw);
  }

  function normalizeRelation(raw) {
    const t = cleanKoreanName(raw);
    if (!t) return "";
    if (/^(본인|세대주|신청인)$/.test(t)) return t;
    const map = { 처: "배우자(처)", 부인: "배우자", 남편: "배우자", 배우지: "배우자", 자녀: "자", 아들: "자", 딸: "자" };
    return map[t] || t;
  }

  /* ---------- 한국어 금액 파서 (숫자 + 한글/한자 금액 모두 원 단위 변환) ---------- */
  const HANJA_MAP = {
    零: "영", 〇: "영", 壹: "일", 一: "일", 貳: "이", 二: "이", 參: "삼", 三: "삼",
    肆: "사", 四: "사", 伍: "오", 五: "오", 陸: "육", 六: "육", 柒: "칠", 七: "칠",
    捌: "팔", 八: "팔", 玖: "구", 九: "구", 拾: "십", 十: "십", 佰: "백", 百: "백",
    仟: "천", 千: "천", 萬: "만", 万: "만", 億: "억", 亿: "억",
  };
  const KOR_DIGITS = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9 };
  const SMALL_UNITS = { 십: 10, 백: 100, 천: 1000 };

  function parseSmallKoreanNumber(seg) {
    if (!seg) return 0;
    const s = seg.replace(/[\s,]/g, "");
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    let total = 0, cur = 0, i = 0;
    while (i < s.length) {
      const mNum = s.slice(i).match(/^\d+(\.\d+)?/);
      if (mNum) { cur = parseFloat(mNum[0]); i += mNum[0].length; continue; }
      const ch = s[i];
      if (ch in KOR_DIGITS) { cur = KOR_DIGITS[ch]; i++; }
      else if (ch in SMALL_UNITS) { total += (cur === 0 ? 1 : cur) * SMALL_UNITS[ch]; cur = 0; i++; }
      else i++;
    }
    return total + cur;
  }

  function parseKoreanMoney(raw) {
    if (raw == null) return null;
    if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw);
    let s = String(raw).trim();
    if (!s) return null;
    s = s.replace(/[零〇壹一貳二參三肆四伍五陸六柒七捌八玖九拾十佰百仟千萬万億亿]/g, (c) => HANJA_MAP[c] || c);
    s = s.replace(/[₩￦\\]/g, "").replace(/원정|원|정|금|金/g, "").trim();
    if (!s) return null;

    const numOnly = s.replace(/\s+/g, "");
    if (/^\d{1,3}([,.]\d{3})+$/.test(numOnly)) return parseInt(numOnly.replace(/[,.]/g, ""), 10);
    if (/^\d+$/.test(numOnly)) return parseInt(numOnly, 10);

    const korOnly = s.replace(/[\s,.-]/g, "");
    if (/^[0-9억만천백십일이삼사오육륙칠팔구영공]+$/.test(korOnly) && /[억만천백십]/.test(korOnly)) {
      let total = 0;
      let rest = s.replace(/[^0-9.,억만천백십일이삼사오육륙칠팔구영공\s]/g, "").trim();
      if (!rest) return null;
      let matchedAny = false;
      const eokIdx = rest.indexOf("억");
      if (eokIdx >= 0) {
        const left = rest.slice(0, eokIdx).trim();
        total += (left ? parseSmallKoreanNumber(left) : 1) * 100000000;
        rest = rest.slice(eokIdx + 1).trim();
        matchedAny = true;
      }
      const manIdx = rest.indexOf("만");
      if (manIdx >= 0) {
        const left = rest.slice(0, manIdx).trim();
        total += (left ? parseSmallKoreanNumber(left) : 1) * 10000;
        rest = rest.slice(manIdx + 1).trim();
        matchedAny = true;
      }
      if (rest) {
        const tail = parseSmallKoreanNumber(rest);
        if (tail > 0) {
          if (matchedAny && eokIdx >= 0 && manIdx < 0 && tail < 10000 && /천|백/.test(rest)) {
            total += tail * 10000;
          } else {
            total += tail;
          }
          matchedAny = true;
        }
      }
      if (matchedAny && total > 0) return Math.round(total);
    }

    const mFallback = s.match(/(\d{1,3}(?:[,.]\d{3})+|\d{4,})/);
    if (mFallback) return parseInt(mFallback[1].replace(/[,.]/g, ""), 10);
    return null;
  }

  function formatManUnit(amount) {
    if (amount == null || !Number.isFinite(amount)) return "";
    const n = Math.round(amount);
    if (n === 0) return "0원";
    if (n < 10000) return `${n.toLocaleString("ko-KR")}원`;
    const eok = Math.floor(n / 100000000);
    const man = Math.floor((n % 100000000) / 10000);
    const rem = n % 10000;
    let out = "";
    if (eok > 0) out += `${eok}억`;
    if (man > 0) out += (out ? " " : "") + `${man.toLocaleString("ko-KR")}만`;
    if (rem > 0) out += (out ? " " : "") + `${rem.toLocaleString("ko-KR")}`;
    return out + "원";
  }

  function formatMoney(amount, mode = "both") {
    if (amount == null || amount === "" || !Number.isFinite(Number(amount))) return "";
    const n = Math.round(Number(amount));
    const won = `${n.toLocaleString("ko-KR")}원`;
    if (mode === "won" || n < 10000) return won;
    const man = formatManUnit(n);
    if (mode === "man") return man;
    return man === won ? won : `${won} (${man})`;
  }

  function normalizeDateToken(y, m, d) {
    const yy = parseInt(y, 10), mm = parseInt(m, 10), dd = parseInt(d, 10);
    if (yy < 1990 || yy > 2099 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    return `${yy}.${String(mm).padStart(2, "0")}.${String(dd).padStart(2, "0")}`;
  }

  function parseDateRange(raw) {
    const s = fixDigitConfusions(raw);
    const dates = [];
    const re = /(20\d{2})\s*[.\-\/년]\s*(\d{1,2})\s*[.\-\/월]\s*(\d{1,2})\s*일?/g;
    let m;
    while ((m = re.exec(s))) {
      const tok = normalizeDateToken(m[1], m[2], m[3]);
      if (tok) dates.push(tok);
    }
    if (dates.length >= 2) return `${dates[0]} ~ ${dates[1]}`;
    const re8 = /(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/g;
    while ((m = re8.exec(s))) {
      const tok = normalizeDateToken(m[1], m[2], m[3]);
      if (tok && !dates.includes(tok)) dates.push(tok);
    }
    if (dates.length >= 2) return `${dates[0]} ~ ${dates[1]}`;
    return dates.length === 1 ? dates[0] : "";
  }

  /* =====================================================================
   * 2. 사회보장급여 신청(변경)서 1페이지 파서 (신청인 · 가족사항)
   * ===================================================================== */
  const P1_ANCHORS_Y = [0.138, 0.2462, 0.5031, 0.7418, 0.7787];

  const P1_APPLICANT_CELLS = {
    name:          { x: 0.141, y: 0.140, w: 0.089, h: 0.050, psm: "7", label: "신청인 성명" },
    rrn:           { x: 0.364, y: 0.140, w: 0.123, h: 0.050, psm: "7", label: "신청인 주민등록번호" },
    relation:      { x: 0.591, y: 0.140, w: 0.104, h: 0.050, psm: "7", label: "세대주와의 관계" },
    tel:           { x: 0.806, y: 0.140, w: 0.146, h: 0.050, psm: "7", label: "전화번호" },
    address:       { x: 0.141, y: 0.191, w: 0.554, h: 0.032, psm: "6", label: "주소" },
    actualAddress: { x: 0.270, y: 0.222, w: 0.414, h: 0.023, psm: "7", label: "실거주지 주소" },
    mobile:        { x: 0.806, y: 0.191, w: 0.146, h: 0.030, psm: "7", label: "휴대전화" },
    email:         { x: 0.806, y: 0.222, w: 0.146, h: 0.023, psm: "7", label: "전자우편" },
  };

  const P1_FAMILY_ROWS_Y = [
    [0.2949, 0.3183], [0.3183, 0.3422], [0.3422, 0.3656],
    [0.3656, 0.3890], [0.3890, 0.4129], [0.4129, 0.4363], [0.4363, 0.4598],
  ];

  const P1_FAMILY_COLS = [
    { key: "relation",  x0: 0.0800, x1: 0.1644, psm: "7" },
    { key: "name",      x0: 0.1644, x1: 0.2306, psm: "7" },
    { key: "rrn",       x0: 0.2306, x1: 0.3762, psm: "7" },
    { key: "cohabit",   x0: 0.3762, x1: 0.4856, psm: "7" },
    { key: "education", x0: 0.4856, x1: 0.6056, psm: "7" },
    { key: "health",    x0: 0.6056, x1: 0.6956, psm: "7" },
    { key: "job",       x0: 0.6956, x1: 0.7594, psm: "7" },
    { key: "workplace", x0: 0.7594, x1: 0.8231, psm: "7" },
    { key: "phone",     x0: 0.8231, x1: 0.9525, psm: "7" },
  ];

  const P1_SPOUSE_BOXES = [
    { key: "법률혼",     lx: 0.214, rx: 0.246, y: 0.4625, h: 0.0115 },
    { key: "사실혼",     lx: 0.301, rx: 0.333, y: 0.4625, h: 0.0115 },
    { key: "사실상 이혼", lx: 0.388, rx: 0.420, y: 0.4625, h: 0.0115 },
  ];

  function stripPrintedNoise(fieldKey, val) {
    let t = cleanCellText(val);
    if (fieldKey === "address") t = t.replace(/\(?\s*실거주지\s*주소\s*:?\s*\)?/g, "").trim();
    if (fieldKey === "actualAddress") t = t.replace(/^[:：)\s]+|[\s)]+$/g, "").trim();
    return t;
  }

  async function readCellValue(pageRender, mappedRect, textItems, psm, fieldKey) {
    if (textItems && textItems.length) {
      const txt = stripPrintedNoise(fieldKey, CS.ocr.textInRect(textItems, mappedRect));
      if (txt) return { text: txt, source: "text", confidence: 100 };
    }
    const cropped = CS.ocr.cropRectForOcr(pageRender, mappedRect, {
      insetPx: 4, minInk: 0.004, minHeight: 96, pad: 28, stripLines: true,
    });
    if (cropped.empty || !cropped.canvas) return { text: "", source: "empty", confidence: 0 };
    const r = await CS.ocr.ocrCanvas(cropped.canvas, psm || "7");
    return { text: stripPrintedNoise(fieldKey, r.text), source: "ocr", confidence: Math.round(r.confidence || 0) };
  }

  async function parseApplicationPage1(page, rot = 0, onProgress = null) {
    const render = await CS.ocr.renderPageHighRes(page, 2200, rot);
    const textItems = await CS.ocr.extractPageTextItems(page, rot);
    const tf = CS.ocr.fitTableTransform(render.bin, render.w, render.h, P1_ANCHORS_Y, 0.0475, 0.9525, 0.88);

    const applicant = { name: "", rrn: "", relation: "", tel: "", mobile: "", address: "", actualAddress: "", email: "" };
    const overlays = [];
    let usedOcr = false, usedText = false;

    const appKeys = Object.keys(P1_APPLICANT_CELLS);
    for (let i = 0; i < appKeys.length; i++) {
      const k = appKeys[i], spec = P1_APPLICANT_CELLS[k];
      const rect = CS.ocr.mapRect(spec, tf);
      if (onProgress) onProgress(`신청인 ${spec.label} 확인 중…`, (i / (appKeys.length + 7)) * 0.6);
      const r = await readCellValue(render, rect, textItems, spec.psm, k);
      if (r.source === "ocr") usedOcr = true;
      if (r.source === "text") usedText = true;
      let val = r.text;
      if (k === "name") val = cleanKoreanName(val);
      else if (k === "rrn") val = normalizeRRN(val);
      else if (k === "relation") val = normalizeRelation(val);
      else if (k === "tel" || k === "mobile") val = normalizePhone(val);
      applicant[k] = val;
      if (val) overlays.push({ rect, label: spec.label, value: val, kind: "field" });
    }

    const family = [];
    for (let ri = 0; ri < P1_FAMILY_ROWS_Y.length; ri++) {
      const [y0, y1] = P1_FAMILY_ROWS_Y[ri];
      const rowRect = CS.ocr.mapRect({ x: 0.080, y: y0, w: 0.872, h: y1 - y0 }, tf);
      const rowText = CS.ocr.textInRect(textItems, rowRect);
      const rowInk = CS.ocr.measureInkInRect(render.bin, render.w, render.h, rowRect, 5);
      if (!rowText && rowInk.inkRatio < 0.004) continue;

      if (onProgress) onProgress(`가족사항 ${ri + 1}행 인식 중…`, 0.55 + (ri / P1_FAMILY_ROWS_Y.length) * 0.4);
      const member = { relation: "", name: "", rrn: "", cohabit: "", education: "", health: "", job: "", workplace: "", phone: "" };
      for (const col of P1_FAMILY_COLS) {
        const rect = CS.ocr.mapRect({ x: col.x0, y: y0, w: col.x1 - col.x0, h: y1 - y0 }, tf);
        const r = await readCellValue(render, rect, textItems, col.psm, col.key);
        if (r.source === "ocr") usedOcr = true;
        if (r.source === "text") usedText = true;
        let val = r.text;
        if (col.key === "name") val = cleanKoreanName(val);
        else if (col.key === "rrn") val = normalizeRRN(val);
        else if (col.key === "relation") val = normalizeRelation(val);
        else if (col.key === "phone") val = normalizePhone(val);
        member[col.key] = val;
        if (val) overlays.push({ rect, label: `가족${ri + 1} ${col.key}`, value: val, kind: "family" });
      }
      if (member.name || member.relation || member.rrn) family.push(member);
    }

    let spouseStatus = "";
    for (const sb of P1_SPOUSE_BOXES) {
      const mapped = {
        lx: tf.ax * sb.lx + tf.bx,
        rx: tf.ax * sb.rx + tf.bx,
        y: tf.ay * sb.y + tf.by,
        h: tf.ay * sb.h,
      };
      const chk = CS.ocr.measureCheckbox(render, mapped, textItems);
      if (chk.checked) {
        spouseStatus = sb.key;
        overlays.push({ rect: chk.rect || { x: mapped.lx, y: mapped.y, w: mapped.rx - mapped.lx, h: mapped.h }, label: sb.key, value: "체크", kind: "checked" });
      }
    }

    return {
      applicant,
      family,
      spouseStatus,
      aligned: tf.aligned,
      alignmentInliers: tf.inliers,
      source: usedOcr && usedText ? "글자층+OCR" : usedText ? "글자층" : usedOcr ? "OCR" : "빈 서식",
      overlays,
      previewDataUrl: render.canvas.toDataURL("image/jpeg", 0.78),
    };
  }
  /* =====================================================================
   * 3. 사회보장급여 신청(변경)서 2페이지 파서 (체크박스 판독 · 급여 구분)
   * ===================================================================== */
  const P2_ANCHORS_Y = [
    0.0504, 0.1817, 0.1985, 0.3254, 0.3727, 0.4341, 0.4511, 0.5287, 0.5906, 0.7082, 0.731,
  ];

  const P2_CHECKBOXES = [
    // 기초생활보장 (맞춤형급여)
    { id: "livelihood",    group: "맞춤형급여", label: "생계급여",              lx: 0.1762, rx: 0.2033, y: 0.0688, h: 0.0105 },
    { id: "medical",       group: "맞춤형급여", label: "의료급여",              lx: 0.2662, rx: 0.2933, y: 0.0688, h: 0.0105 },
    { id: "housing",       group: "맞춤형급여", label: "주거급여",              lx: 0.3522, rx: 0.3764, y: 0.0688, h: 0.0105 },
    { id: "housing_own",   group: "주거세부",   label: "주거-자가",             lx: 0.4441, rx: 0.4712, y: 0.0688, h: 0.0105 },
    { id: "housing_rent",  group: "주거세부",   label: "주거-임차",             lx: 0.5106, rx: 0.5377, y: 0.0688, h: 0.0105 },
    { id: "housing_other", group: "주거세부",   label: "주거-기타",             lx: 0.5846, rx: 0.6118, y: 0.0688, h: 0.0105 },
    { id: "education",     group: "맞춤형급여", label: "교육급여",              lx: 0.1764, rx: 0.2035, y: 0.0970, h: 0.0105 },

    // 영유아 · 아동수당 · 아동·청소년
    { id: "parent_benefit",      group: "영유아",      label: "부모급여(현금)",            lx: 0.1762, rx: 0.2033, y: 0.1396, h: 0.0105 },
    { id: "childcare_allowance", group: "영유아",      label: "양육수당",                  lx: 0.1762, rx: 0.2033, y: 0.1547, h: 0.0105 },
    { id: "idolbom_full",        group: "영유아",      label: "종일제 아이돌봄서비스",     lx: 0.1762, rx: 0.2033, y: 0.1682, h: 0.0105 },
    { id: "idolbom_part",        group: "영유아",      label: "시간제 아이돌봄서비스",     lx: 0.5208, rx: 0.5479, y: 0.1682, h: 0.0105 },
    { id: "child_allowance",     group: "아동수당",    label: "아동수당",                  lx: 0.1762, rx: 0.2033, y: 0.1834, h: 0.0105 },
    { id: "edu_support",         group: "아동·청소년", label: "초·중·고 학생 교육비 지원", lx: 0.1762, rx: 0.2033, y: 0.2318, h: 0.0105 },
    { id: "youth_foster",        group: "아동·청소년", label: "소년·소녀가정 보호비",      lx: 0.1762, rx: 0.2033, y: 0.2933, h: 0.0105 },
    { id: "youth_special",       group: "아동·청소년", label: "청소년특별지원",            lx: 0.3514, rx: 0.3786, y: 0.2933, h: 0.0105 },

    // 노인
    { id: "basic_pension",        group: "노인",     label: "기초연금",                 lx: 0.1762, rx: 0.2033, y: 0.3101, h: 0.0105 },
    { id: "basic_pension_spouse", group: "노인세부", label: "기초연금 배우자 동시신청", lx: 0.2787, rx: 0.3058, y: 0.3101, h: 0.0105 },

    // 장애인
    { id: "disability_pension",           group: "장애인",     label: "장애인연금",                lx: 0.1762, rx: 0.2033, y: 0.3261, h: 0.0105 },
    { id: "disability_pension_spouse",    group: "장애인세부", label: "장애인연금 배우자 동시신청", lx: 0.2791, rx: 0.3063, y: 0.3261, h: 0.0105 },
    { id: "disability_pension_chasangwi", group: "장애인세부", label: "차상위 부가급여",            lx: 0.4301, rx: 0.4573, y: 0.3261, h: 0.0105 },
    { id: "disability_allowance",         group: "장애인",     label: "장애수당",                  lx: 0.5864, rx: 0.6105, y: 0.3261, h: 0.0105 },
    { id: "disabled_child_care",          group: "장애인",     label: "장애아가족양육지원",         lx: 0.1762, rx: 0.2033, y: 0.3413, h: 0.0105 },
    { id: "disabled_child_allowance",     group: "장애인",     label: "장애아동수당",               lx: 0.3514, rx: 0.3786, y: 0.3413, h: 0.0105 },
    { id: "disability_loan",              group: "장애인",     label: "장애인자립자금 대여",        lx: 0.4814, rx: 0.5086, y: 0.3413, h: 0.0105 },

    // 한부모 가족
    { id: "single_parent",       group: "한부모", label: "한부모 가족지원",        lx: 0.1762, rx: 0.2033, y: 0.3573, h: 0.0105 },
    { id: "youth_single_parent", group: "한부모", label: "청소년 한부모 자립지원", lx: 0.3336, rx: 0.3607, y: 0.3573, h: 0.0105 },

    // 기타
    { id: "near_poor_confirm",  group: "기타", label: "차상위계층 확인",                  lx: 0.1762, rx: 0.2033, y: 0.3725, h: 0.0105 },
    { id: "near_poor_medical",  group: "기타", label: "차상위 본인부담경감",              lx: 0.3252, rx: 0.3523, y: 0.3725, h: 0.0105 },
    { id: "near_poor_self",     group: "기타", label: "차상위 자활급여",                  lx: 0.5077, rx: 0.5348, y: 0.3725, h: 0.0105 },
    { id: "facility",           group: "기타", label: "시설이용·입소",                    lx: 0.1762, rx: 0.2033, y: 0.3860, h: 0.0105 },
    { id: "asset_building",     group: "기타", label: "자산형성",                         lx: 0.3252, rx: 0.3523, y: 0.3860, h: 0.0105 },
    { id: "other_law_medical",  group: "기타", label: "타법 의료급여",                    lx: 0.5077, rx: 0.5348, y: 0.3860, h: 0.0105 },
    { id: "greenbelt_support",  group: "기타", label: "개발제한구역 거주민 생활비용 보조", lx: 0.1762, rx: 0.2033, y: 0.3995, h: 0.0105 },
    { id: "service_referral",   group: "기타", label: "사회복지공동모금회 등 서비스 연계", lx: 0.4552, rx: 0.4823, y: 0.3995, h: 0.0105 },
    { id: "multicultural_edu",  group: "기타", label: "다문화가족 방문교육서비스",        lx: 0.1762, rx: 0.2033, y: 0.4129, h: 0.0105 },
    { id: "family_center",      group: "기타", label: "가족센터 서비스 의뢰 및 연계",     lx: 0.4283, rx: 0.4554, y: 0.4129, h: 0.0105 },

    // 복지대상자 요금감면(대행)신청
    { id: "discount_all",      group: "요금감면", label: "전체 신청",           lx: 0.2515, rx: 0.2786, y: 0.4797, h: 0.0105 },
    { id: "discount_elec",     group: "요금감면", label: "전기요금",            lx: 0.2515, rx: 0.2786, y: 0.4965, h: 0.0105 },
    { id: "discount_tv",       group: "요금감면", label: "TV수신료 면제",       lx: 0.4887, rx: 0.5158, y: 0.4965, h: 0.0105 },
    { id: "discount_mobile",   group: "요금감면", label: "휴대전화요금",        lx: 0.7260, rx: 0.7531, y: 0.4965, h: 0.0105 },
    { id: "discount_heat",     group: "요금감면", label: "지역난방요금",        lx: 0.2515, rx: 0.2786, y: 0.5134, h: 0.0105 },
    { id: "discount_gas",      group: "요금감면", label: "도시가스요금",        lx: 0.4887, rx: 0.5158, y: 0.5134, h: 0.0105 },
    { id: "discount_landline", group: "요금감면", label: "시내·외유선전화요금", lx: 0.7260, rx: 0.7531, y: 0.5134, h: 0.0105 },
  ];

  function summarizeBenefits(checks) {
    const c = checks || {};
    const housingSub = [];
    if (c.housing_own) housingSub.push("자가");
    if (c.housing_rent) housingSub.push("임차");
    if (c.housing_other) housingSub.push("기타");

    const hasHousing = !!(c.housing || housingSub.length);
    const customizedItems = [];
    if (c.livelihood) customizedItems.push("생계급여");
    if (c.medical) customizedItems.push("의료급여");
    if (hasHousing) customizedItems.push(housingSub.length ? `주거급여(${housingSub.join("·")})` : "주거급여");
    if (c.education) customizedItems.push("교육급여");

    const isCustomized = customizedItems.length > 0;
    const isBasicPension = !!(c.basic_pension || c.basic_pension_spouse);
    const isDisabilityPension = !!(c.disability_pension || c.disability_pension_spouse || c.disability_pension_chasangwi);

    const categories = [];
    if (isCustomized) {
      const shortNames = [];
      if (c.livelihood) shortNames.push("생계");
      if (c.medical) shortNames.push("의료");
      if (hasHousing) shortNames.push(housingSub.length ? `주거[${housingSub.join("·")}]` : "주거");
      if (c.education) shortNames.push("교육");
      const allFour = c.livelihood && c.medical && hasHousing && c.education;
      categories.push({
        type: "맞춤형급여신청",
        detail: `${shortNames.join("·")}급여${allFour ? " 전체" : ""}`,
        items: customizedItems,
      });
    }
    if (isBasicPension) {
      const opts = c.basic_pension_spouse ? ["배우자 동시신청"] : [];
      categories.push({ type: "기초연금", detail: opts.join(", "), items: ["기초연금", ...opts] });
    }
    if (isDisabilityPension) {
      const opts = [];
      if (c.disability_pension_spouse) opts.push("배우자 동시신청");
      if (c.disability_pension_chasangwi) opts.push("차상위 부가급여");
      categories.push({ type: "장애인연금", detail: opts.join(", "), items: ["장애인연금", ...opts] });
    }

    const otherIds = [
      "disability_allowance", "disabled_child_care", "disabled_child_allowance", "disability_loan",
      "single_parent", "youth_single_parent",
      "parent_benefit", "childcare_allowance", "idolbom_full", "idolbom_part", "child_allowance",
      "edu_support", "youth_foster", "youth_special",
      "near_poor_confirm", "near_poor_medical", "near_poor_self",
      "facility", "asset_building", "other_law_medical",
      "greenbelt_support", "service_referral", "multicultural_edu", "family_center",
    ];
    const otherLabels = [];
    for (const id of otherIds) {
      if (c[id]) {
        const def = P2_CHECKBOXES.find((b) => b.id === id);
        if (def) {
          otherLabels.push(def.label);
          categories.push({ type: def.label, detail: "", items: [def.label] });
        }
      }
    }

    const discountItems = [];
    if (c.discount_all) {
      discountItems.push("전체 서비스");
    } else {
      for (const id of ["discount_elec", "discount_tv", "discount_mobile", "discount_heat", "discount_gas", "discount_landline"]) {
        if (c[id]) {
          const def = P2_CHECKBOXES.find((b) => b.id === id);
          if (def) discountItems.push(def.label);
        }
      }
    }
    const hasDiscount = discountItems.length > 0;
    if (hasDiscount) {
      categories.push({ type: "복지대상자 요금감면", detail: discountItems.join(", "), items: discountItems });
    }

    const headline = categories.length
      ? categories.map((cat) => (cat.detail ? `${cat.type}(${cat.detail})` : cat.type)).join(", ")
      : "선택된 급여 없음";

    return {
      isCustomized, customizedItems, housingSub,
      isBasicPension, basicPensionSpouse: !!c.basic_pension_spouse,
      isDisabilityPension,
      disabilityPensionSpouse: !!c.disability_pension_spouse,
      disabilityPensionChasangwi: !!c.disability_pension_chasangwi,
      otherLabels, hasDiscount, discountItems, categories, headline,
    };
  }

  async function parseApplicationPage2(page, rot = 0) {
    const render = await CS.ocr.renderPageHighRes(page, 2200, rot);
    const textItems = await CS.ocr.extractPageTextItems(page, rot);
    const tf = CS.ocr.fitTableTransform(render.bin, render.w, render.h, P2_ANCHORS_Y, 0.0475, 0.952, 0.88);

    const checks = {}, details = {}, uncertainIds = [], overlays = [];
    for (const cb of P2_CHECKBOXES) {
      const mapped = {
        lx: tf.ax * cb.lx + tf.bx,
        rx: tf.ax * cb.rx + tf.bx,
        y: tf.ay * cb.y + tf.by,
        h: tf.ay * cb.h,
      };
      const res = CS.ocr.measureCheckbox(render, mapped, textItems);
      checks[cb.id] = res.checked;
      details[cb.id] = res;
      if (res.uncertain) uncertainIds.push(cb.id);
      overlays.push({
        id: cb.id,
        label: cb.label,
        rect: res.rect || { x: mapped.lx, y: mapped.y, w: mapped.rx - mapped.lx, h: mapped.h },
        kind: res.checked ? "checked" : res.uncertain ? "uncertain" : "unchecked",
        score: res.score,
      });
    }

    return {
      checks,
      details,
      uncertainIds,
      summary: summarizeBenefits(checks),
      aligned: tf.aligned,
      alignmentInliers: tf.inliers,
      overlays,
      previewDataUrl: render.canvas.toDataURL("image/jpeg", 0.78),
    };
  }

  /* =====================================================================
   * 4. 임대차계약서 / 사용대차 확인서 파서 (보증금 · 월세 · 계약기간 · 주택)
   * ===================================================================== */
  function extractMoneyNear(text, patterns) {
    for (const re of patterns) {
      const m = text.match(re);
      if (m && m[1]) {
        const raw = m[1].trim();
        // 날짜(예: 2025.10.31)나 발급번호(2025-123456)를 금액으로 오인식하지 않도록 제외
        if (/^20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}/.test(raw)) continue;
        const v = parseKoreanMoney(raw);
        if (v != null && v >= 0) return v;
      }
    }
    return null;
  }

  function parseLeaseText(rawText) {
    const compact = String(rawText || "").replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
    const result = {
      docType: "일반 임대차계약서",
      housingType: "",
      housingCategory: "",
      deposit: null,
      baseDeposit: null,
      convertedDeposit: null,
      monthlyRent: null,
      baseRent: null,
      convertedRent: null,
      contractPeriod: "",
      address: "",
      lessor: "",
      lessee: "",
      rawSnippet: "",
    };

    if (/계약\s*\(?해약\)?\s*사실\s*확인원|LH청약플러스/i.test(compact)) {
      result.docType = "LH 계약(해약) 사실확인원";
    } else if (/공공임대주택|표준임대차계약서|기본보증금|전환보증금|전환임대료/.test(compact)) {
      result.docType = "공공임대 표준임대차계약서";
    }

    const pubTypes = ["영구임대주택", "국민임대주택", "행복주택", "통합공공임대주택", "장기전세주택", "매입임대", "전세임대"];
    for (const pt of pubTypes) {
      const short = pt.replace("주택", "");
      const parenTag = short === "영구임대" || short === "국민임대" ? `|\\(${short.replace("임대", "")}\\)` : "";
      if (new RegExp(`${short}[^\\n]{0,16}[vV✓✔√○●■]${parenTag}`).test(compact)) {
        result.housingType = pt;
        break;
      }
    }

    // 공공임대 표준임대차계약서 5열 금액표 파싱
    const tableRowMatch = compact.match(/(?:계|기본보증금)[^\n]*전환보증금[^\n]*전환임대료[\s\S]{0,240}/);
    if (tableRowMatch) {
      const block = tableRowMatch[0];
      result.rawSnippet = block.slice(0, 260);
      const cleaned = block.replace(/\([^)]*인상[^)]*\)/g, " ").replace(/90999990000/g, " ");
      const nums = [];
      const numRe = /\b(\d{1,3}(?:,\d{3})+)\b/g;
      let nm;
      while ((nm = numRe.exec(cleaned))) {
        const val = parseInt(nm[1].replace(/,/g, ""), 10);
        if (val >= 1000 && val <= 5000000000) nums.push(val);
      }
      if (nums.length >= 5) {
        for (let i = 0; i <= nums.length - 5; i++) {
          const [a, b, c, baseR, convR] = nums.slice(i, i + 5);
          if (Math.abs(a - (b + c)) <= 100000 && a >= baseR) {
            result.deposit = a;
            result.baseDeposit = b;
            result.convertedDeposit = c;
            result.baseRent = baseR;
            result.convertedRent = convR;
            result.monthlyRent = convR > 0 ? convR : baseR;
            break;
          }
          // 2줄 셀(기본보증금 + 인상분)에서 기본보증금이 계보다 윗줄로 먼저 OCR된 경우 보정
          if (Math.abs(b - (a + c)) <= 100000 && b >= baseR) {
            result.deposit = b;
            result.baseDeposit = a;
            result.convertedDeposit = c;
            result.baseRent = baseR;
            result.convertedRent = convR;
            result.monthlyRent = convR > 0 ? convR : baseR;
            break;
          }
        }
      }
      if (result.deposit == null && nums.length >= 4) {
        let lastBigIdx = -1;
        const bigs = [];
        nums.forEach((n, idx) => {
          if (n >= 1000000) { bigs.push(n); lastBigIdx = idx; }
        });
        if (bigs.length >= 1) {
          result.deposit = bigs[0];
          if (bigs.length >= 2) {
            result.convertedDeposit = bigs[bigs.length - 1];
            if (result.deposit > result.convertedDeposit) {
              result.baseDeposit = result.deposit - result.convertedDeposit;
            }
          }
        }
        // 월 임대료(기본임대료·전환임대료)는 표에서 보증금 열(lastBigIdx) 오른쪽에 위치
        const afterBig = lastBigIdx >= 0 ? nums.slice(lastBigIdx + 1) : nums;
        const smalls = afterBig.filter((n) => n < 1000000 && n >= 10000);
        if (smalls.length >= 2) {
          result.baseRent = smalls[0];
          result.convertedRent = smalls[smalls.length - 1];
          result.monthlyRent = smalls[smalls.length - 1];
        } else if (smalls.length === 1) {
          result.monthlyRent = smalls[0];
        }
      }
    }

    // 전환후 임대보증금 / 전환후 월임대료 최우선 추출 (임대보증금이 여러 개 있는 경우 전환후 금액을 기준으로 함)
    // 스캔 OCR 오인식(전환후→전황후/전환추/저한후, 임대보증금→임매보즐금/일대보증금/임대보종금, 월임대료→딜임대료/룰임대료, (원)→(뭔)/(은)/(대)/(른)) 허용
    const UNIT_PAREN = "(?:[({\\[][가-힣]{1,2}[)}\\]]|원)?";
    const MONEY_VAL = "['\"., \\t]*(?:금[ \\t]*)?([0-9,. \\t₩￦억만천백십일이삼사오육륙칠팔구원정금]{1,34})";
    const AFTER_TAG = "(?:전[환황][ \\t]*[후추]|저[한황][ \\t]*[후추])";
    const DEP_TAG = "(?:[임일왼][대매][ \\t]*)?보[증즐종]금";
    const RENT_TAG = "(?:[월딜룰훨]?[ \\t]*임대료|[월딜룰][ \\t]*세|차[ \\t]*임)";
    const afterDep = extractMoneyNear(compact, [
      new RegExp(`${AFTER_TAG}[ \\t]*${DEP_TAG}[ \\t]*${UNIT_PAREN}[ \\t]*[:：|ㅣ\\])]*${MONEY_VAL}`),
      new RegExp(`${DEP_TAG}[ \\t]*\\([ \\t]*${AFTER_TAG}[ \\t]*\\)[ \\t]*${UNIT_PAREN}[ \\t]*[:：|ㅣ]?${MONEY_VAL}`),
    ]);
    const afterRent = extractMoneyNear(compact, [
      new RegExp(`${AFTER_TAG}[ \\t]*${RENT_TAG}[ \\t]*${UNIT_PAREN}[ \\t]*[:：|ㅣ\\])]*${MONEY_VAL}`),
      new RegExp(`${RENT_TAG}[ \\t]*\\([ \\t]*${AFTER_TAG}[ \\t]*\\)[ \\t]*${UNIT_PAREN}[ \\t]*[:：|ㅣ]?${MONEY_VAL}`),
    ]);
    // 2줄 표 헤더(전환후 임대보증금 ... 전환후 월임대료 \n 금액1 금액2) 형태 보강
    let tblAfterDep = afterDep, tblAfterRent = afterRent;
    if (tblAfterDep == null || tblAfterRent == null) {
      const mAfterTbl = compact.match(new RegExp(`${AFTER_TAG}\\s*${DEP_TAG}[^\\n]*${AFTER_TAG}\\s*${RENT_TAG}[^\\n]*\\n([^\\n]{2,120})`));
      if (mAfterTbl) {
        const rowNums = [];
        const reN = /\b(\d{1,3}(?:[,.]\d{3})+)\b/g;
        let rm;
        while ((rm = reN.exec(mAfterTbl[1]))) {
          const val = parseInt(rm[1].replace(/[,.]/g, ""), 10);
          if (val >= 1000 && val <= 5000000000) rowNums.push(val);
        }
        if (rowNums.length >= 2) {
          if (tblAfterDep == null) tblAfterDep = rowNums[0];
          if (tblAfterRent == null) tblAfterRent = rowNums[1];
        }
      }
    }
    if (tblAfterDep != null) {
      if (result.deposit != null && result.deposit !== tblAfterDep && result.baseDeposit == null) {
        result.baseDeposit = result.deposit;
      }
      result.deposit = tblAfterDep;
      result.hasAfterConversion = true;
    }
    if (tblAfterRent != null) {
      if (result.monthlyRent != null && result.monthlyRent !== tblAfterRent && result.baseRent == null) {
        result.baseRent = result.monthlyRent;
      }
      result.monthlyRent = tblAfterRent;
      result.convertedRent = tblAfterRent;
      result.hasAfterConversion = true;
    }

    // 범용 보증금 / 월세 추출 (전환보증금 단독 매칭은 제외하여 임대보증금·전환후 임대보증금 우선)
    if (result.deposit == null) {
      result.deposit = extractMoneyNear(compact, [
        new RegExp(`(?:[임일왼][대매]\\s*보[증즐종]금|전세\\s*보증금|전세금|(?<!전환\\s*)보\\s*증\\s*금)\\s*${UNIT_PAREN}\\s*[:：|ㅣ]?\\s*(?:금\\s*)?([0-9,.\\s₩￦억만천백십일이삼사오육륙칠팔구壹貳參肆伍陸柒捌玖拾佰仟萬億]+(?:\\s*원정|\\s*원)?)`),
        /보증금[^\n]{0,14}?(?:금\s*|₩\s*|￦\s*)([0-9,.\s억만천백십일이삼사오육륙칠팔구]+(?:\s*원정|\s*원)?)/,
      ]);
    }
    if (result.monthlyRent == null) {
      result.monthlyRent = extractMoneyNear(compact, [
        new RegExp(`(?:[월딜룰훨]\\s*임대료|월\\s*세|차\\s*임|월차임)\\s*${UNIT_PAREN}\\s*[:：|ㅣ]?\\s*(?:매월\\s*)?(?:금\\s*)?([0-9,.\\s₩￦억만천백십일이삼사오육륙칠팔구壹貳參肆伍陸柒捌玖拾佰仟萬億]+(?:\\s*원정|\\s*원)?)`),
        /(?:월세|차임)\s*\(?월\)?[^\n]{0,14}?(?:금\s*|₩\s*|￦\s*)([0-9,.\s억만천백십일이삼사오육륙칠팔구]+(?:\s*원정|\s*원)?)/,
      ]);
    }

    const isValidPeriodRange = (dr) => {
      const m = dr && dr.match(/^(\d{4}\.\d{2}\.\d{2})\s*~\s*(\d{4}\.\d{2}\.\d{2})$/);
      return !!(m && m[1] <= m[2]);
    };
    const periodRe = /(?:임[대매]차\s*(?:\(?갱신\)?\s*)?계약\s*기간|임[대매]차\s*기간|계약\s*기간)[^\n]{0,100}(?:\n[^\n]{0,100})?/g;
    let pm;
    while ((pm = periodRe.exec(compact))) {
      const dr = parseDateRange(pm[0]);
      if (isValidPeriodRange(dr)) { result.contractPeriod = dr; break; }
    }
    if (!result.contractPeriod) {
      const rangeRe = /20\d{2}\s*[.\-\/년]\s*\d{1,2}\s*[.\-\/월]\s*\d{1,2}\s*일?\s*(?:~|-|부터)\s*20\d{2}\s*[.\-\/년]\s*\d{1,2}\s*[.\-\/월]\s*\d{1,2}/g;
      let rm;
      while ((rm = rangeRe.exec(compact))) {
        const dr = parseDateRange(rm[0]);
        if (isValidPeriodRange(dr)) { result.contractPeriod = dr; break; }
      }
    }

    const addrM = compact.match(/(?:주택[ \t]*소재지|소[ \t]*재[ \t]*지)[ \t]*[:：|ㅣ]?[ \t]*([가-힣0-9 \t\-(),.·]{6,70})/);
    if (addrM) {
      const candidate = addrM[1].split(/\s{2,}|주택\s*유형|공급\s*유형|면적|토지|건물/)[0].trim();
      if (/[시도군구읍면동로길]/.test(candidate)) result.address = candidate;
    }

    const lessorM = compact.match(/임대인[^\n]{0,30}?성\s*명\s*[:：]?\s*([가-힣]{2,5})/);
    if (lessorM) result.lessor = lessorM[1];
    const lesseeM = compact.match(/임차인[^\n]{0,30}?성\s*명\s*[:：]?\s*([가-힣]{2,5})/);
    if (lesseeM) result.lessee = lesseeM[1];

    if (result.docType.includes("공공임대") || result.docType.includes("LH")) {
      result.housingCategory = result.housingType ? `공공임대(${result.housingType})` : "공공임대";
    } else if (result.monthlyRent != null && result.monthlyRent > 0) {
      result.housingCategory = "임차(월세)";
    } else if (result.deposit != null && result.deposit > 0) {
      result.housingCategory = "임차(전세)";
    } else {
      result.housingCategory = "임차";
    }

    return result;
  }

  async function parseLeasePage(page, rot = 0, formHint = "") {
    const targetW = 2200;
    const render = await CS.ocr.renderPageHighRes(page, targetW, rot);
    const textItems = await CS.ocr.extractPageTextItems(page, rot);
    let rawText = "", source = "OCR", ocrTarget = render.canvas;

    if (textItems.length >= 25) {
      const lines = [];
      for (const it of textItems.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
        const L = lines.find((l) => Math.abs(l.y - it.y) < Math.max(l.h, it.h) * 0.65);
        if (L) L.items.push(it);
        else lines.push({ y: it.y, h: it.h, items: [it] });
      }
      rawText = lines.map((L) => L.items.sort((a, b) => a.x - b.x).map((i) => i.s).join(" ")).join("\n");
      source = "글자층";
    } else {
      const hLines = CS.ocr.detectFullHorizontalLines(render.bin, render.w, render.h, 0.45);
      ocrTarget = (formHint === "표준임대차계약서" || hLines.length >= 4) ? CS.ocr.removeGridLinesFromCanvas(render.canvas) : render.canvas;
      const fullRes = await CS.ocr.ocrCanvas(ocrTarget, "3");
      rawText = fullRes.text || "";
      source = "OCR";
    }

    const parsed = parseLeaseText(rawText);

    // 일반 임대차계약서 등에서 PSM 3이 열 분할로 금액을 놓친 경우 PSM 6(단일 블록)으로 1회 보강
    if (source === "OCR" && (parsed.deposit == null || parsed.monthlyRent == null || !parsed.contractPeriod || (!parsed.hasAfterConversion && /전[환황]\s*[후추]/.test(rawText)))) {
      const r6 = await CS.ocr.ocrCanvas(ocrTarget, "6");
      const p6 = parseLeaseText(r6.text || "");
      if (p6.hasAfterConversion && !parsed.hasAfterConversion) {
        if (p6.deposit != null) parsed.deposit = p6.deposit;
        if (p6.monthlyRent != null) parsed.monthlyRent = p6.monthlyRent;
        parsed.hasAfterConversion = true;
      } else {
        if (parsed.deposit == null && p6.deposit != null) parsed.deposit = p6.deposit;
        if (parsed.monthlyRent == null && p6.monthlyRent != null) parsed.monthlyRent = p6.monthlyRent;
      }
      if (!parsed.contractPeriod && p6.contractPeriod) parsed.contractPeriod = p6.contractPeriod;
      if (!parsed.address && p6.address) parsed.address = p6.address;
      if (parsed.housingCategory === "임차" && p6.housingCategory && p6.housingCategory !== "임차") {
        parsed.housingCategory = p6.housingCategory;
      }
      if (r6.text && (p6.deposit != null || p6.monthlyRent != null)) {
        rawText = r6.text;
      }
    }

    if (
      source === "OCR" &&
      (parsed.deposit == null || parsed.monthlyRent == null || !parsed.contractPeriod) &&
      (parsed.docType === "공공임대 표준임대차계약서" || formHint === "표준임대차계약서")
    ) {
      const condCrop = CS.ocr.cropRectForOcr(
        render,
        { x: 0.12, y: 0.65, w: 0.85, h: 0.11 },
        { insetPx: 0, minInk: 0.002, minHeight: 240, pad: 24, stripLines: false }
      );
      if (!condCrop.empty && condCrop.canvas) {
        const cleanCond = CS.ocr.removeGridLinesFromCanvas(condCrop.canvas, 0.35, 0.25);
        const r2 = await CS.ocr.ocrCanvas(cleanCond, "6");
        const p2 = parseLeaseText(rawText + "\n" + r2.text);
        if (parsed.deposit == null && p2.deposit != null) parsed.deposit = p2.deposit;
        if (parsed.baseDeposit == null && p2.baseDeposit != null) parsed.baseDeposit = p2.baseDeposit;
        if (parsed.convertedDeposit == null && p2.convertedDeposit != null) parsed.convertedDeposit = p2.convertedDeposit;
        if (parsed.monthlyRent == null && p2.monthlyRent != null) parsed.monthlyRent = p2.monthlyRent;
        if (parsed.baseRent == null && p2.baseRent != null) parsed.baseRent = p2.baseRent;
        if (parsed.convertedRent == null && p2.convertedRent != null) parsed.convertedRent = p2.convertedRent;
        if (!parsed.contractPeriod && p2.contractPeriod) parsed.contractPeriod = p2.contractPeriod;
      }
    }

    // 텍스트에서 보증금이나 월임대료를 전혀 못 찾은 경우에만 고정 좌표 셀 크롭 보조 시도 (기존 유효값 덮어쓰기 방지)
    if (
      source === "OCR" &&
      (parsed.deposit == null || parsed.monthlyRent == null) &&
      /사실\s*확인원|계약\s*\(?해[약각]/.test(rawText)
    ) {
      const cells = [
        { key: "baseDeposit",      rect: { x: 0.39, y: 0.335, w: 0.19, h: 0.025 } },
        { key: "baseRent",         rect: { x: 0.78, y: 0.335, w: 0.14, h: 0.025 } },
        { key: "convertedDeposit", rect: { x: 0.39, y: 0.362, w: 0.19, h: 0.025 } },
        { key: "afterDeposit",     rect: { x: 0.39, y: 0.388, w: 0.19, h: 0.025 } },
        { key: "afterRent",        rect: { x: 0.78, y: 0.388, w: 0.14, h: 0.025 } },
      ];
      const vals = {};
      for (const c of cells) {
        const cr = CS.ocr.cropRectForOcr(render, c.rect, { insetPx: 4, minInk: 0.005, minHeight: 96, pad: 24 });
        if (!cr.empty && cr.canvas) {
          const ocrR = await CS.ocr.ocrCanvas(cr.canvas, "7");
          const v = parseKoreanMoney(ocrR.text);
          if (v != null) vals[c.key] = v;
        }
      }
      if (parsed.deposit == null) {
        parsed.deposit = vals.afterDeposit ?? vals.baseDeposit ?? null;
        if (vals.afterDeposit != null) parsed.hasAfterConversion = true;
      }
      if (parsed.monthlyRent == null) {
        parsed.monthlyRent = vals.afterRent ?? vals.baseRent ?? null;
        if (vals.afterRent != null) { parsed.convertedRent = vals.afterRent; parsed.hasAfterConversion = true; }
      }
      if (parsed.baseDeposit == null && vals.baseDeposit != null) parsed.baseDeposit = vals.baseDeposit;
      if (parsed.convertedDeposit == null && vals.convertedDeposit != null) parsed.convertedDeposit = vals.convertedDeposit;
      if (parsed.baseRent == null && vals.baseRent != null) parsed.baseRent = vals.baseRent;
    }

    return {
      ...parsed,
      source,
      rawText,
      previewDataUrl: render.canvas.toDataURL("image/jpeg", 0.78),
    };
  }

  async function parseFreeLeasePage(page, rot = 0) {
    const render = await CS.ocr.renderPageHighRes(page, 2000, rot);
    const textItems = await CS.ocr.extractPageTextItems(page, rot);
    let rawText = "";
    if (textItems.length >= 20) {
      rawText = textItems.map((i) => i.s).join(" ");
    } else {
      const cleaned = CS.ocr.removeGridLinesFromCanvas(render.canvas);
      rawText = (await CS.ocr.ocrCanvas(cleaned, "3")).text || "";
    }
    return {
      docType: "사용대차 확인서",
      housingCategory: "사용대차(무상거주)",
      housingType: "사용대차",
      deposit: 0,
      monthlyRent: 0,
      baseDeposit: null,
      convertedDeposit: null,
      baseRent: null,
      convertedRent: null,
      contractPeriod: parseDateRange(rawText),
      address: "",
      lessor: "",
      lessee: "",
      source: textItems.length >= 20 ? "글자층" : "OCR",
      rawText,
      previewDataUrl: render.canvas.toDataURL("image/jpeg", 0.78),
    };
  }

  /* =====================================================================
   * 5. 근로활동 및 소득신고서([서식24호]) 파서
   * ===================================================================== */
  const WORK_ANCHORS_Y = [0.1751, 0.3342, 0.3612, 0.4324, 0.5473, 0.5911, 0.6348];

  const WORK_CELLS = {
    name:           { x: 0.288, y: 0.126, w: 0.175, h: 0.048, psm: "7", label: "성명" },
    workplace:      { x: 0.408, y: 0.335, w: 0.540, h: 0.025, psm: "7", label: "직장(사업장)명" },
    dailyWage:      { x: 0.475, y: 0.384, w: 0.302, h: 0.024, psm: "7", label: "1일임금" },
    dailyDays:      { x: 0.535, y: 0.409, w: 0.242, h: 0.022, psm: "7", label: "월평균 근로일수" },
    monthlyWage:    { x: 0.525, y: 0.549, w: 0.252, h: 0.040, psm: "7", label: "월급제 월평균 총급여" },
    businessIncome: { x: 0.525, y: 0.593, w: 0.252, h: 0.040, psm: "7", label: "자영업 월평균 총소득" },
    otherIncome:    { x: 0.525, y: 0.635, w: 0.252, h: 0.021, psm: "7", label: "기타 월평균 총소득" },
    otherSource:    { x: 0.620, y: 0.656, w: 0.180, h: 0.020, psm: "7", label: "이전소득 지원처" },
  };

  function parseWorkIncomeFields(raw, fallbackName = "") {
    const memberName = cleanKoreanName(raw.name || "") || fallbackName || "(성명 미확인)";
    const workplace = cleanCellText(raw.workplace || "");
    const items = [];

    const monthlyWage = parseKoreanMoney(fixDigitConfusions(raw.monthlyWage || ""));
    if (monthlyWage != null && monthlyWage > 0) {
      items.push({
        memberName,
        category: "월급제(근로소득)",
        amount: monthlyWage,
        note: workplace,
        source: "근로활동 및 소득신고서",
      });
    }

    const dailyWage = parseKoreanMoney(fixDigitConfusions(raw.dailyWage || ""));
    const daysMatch = fixDigitConfusions(raw.dailyDays || "").match(/(\d+(?:\.\d+)?)/);
    const dailyDays = daysMatch ? parseFloat(daysMatch[1]) : null;
    if (dailyWage != null && dailyWage > 0) {
      const monthly = dailyDays && dailyDays > 0 && dailyDays <= 31 ? Math.round(dailyWage * dailyDays) : dailyWage;
      const calcNote =
        dailyDays && dailyDays > 0 && dailyDays <= 31
          ? `일당 ${dailyWage.toLocaleString("ko-KR")}원 × ${dailyDays}일`
          : `1일임금 ${dailyWage.toLocaleString("ko-KR")}원 (근로일수 미기재)`;
      items.push({
        memberName,
        category: "일당제(일용근로)",
        amount: monthly,
        note: [calcNote, workplace].filter(Boolean).join(" / "),
        source: "근로활동 및 소득신고서",
      });
    }

    const businessIncome = parseKoreanMoney(fixDigitConfusions(raw.businessIncome || ""));
    if (businessIncome != null && businessIncome > 0) {
      items.push({
        memberName,
        category: "자영업(사업소득)",
        amount: businessIncome,
        note: workplace,
        source: "근로활동 및 소득신고서",
      });
    }

    const otherIncome = parseKoreanMoney(fixDigitConfusions(raw.otherIncome || ""));
    if (otherIncome != null && otherIncome > 0) {
      items.push({
        memberName,
        category: "기타소득",
        amount: otherIncome,
        note: cleanCellText(raw.otherSource || ""),
        source: "근로활동 및 소득신고서",
      });
    }

    return { memberName, workplace, items };
  }

  async function parseWorkIncomePage(page, rot = 0, fallbackName = "") {
    const render = await CS.ocr.renderPageHighRes(page, 2200, rot);
    const textItems = await CS.ocr.extractPageTextItems(page, rot);
    const tf = CS.ocr.fitTableTransform(render.bin, render.w, render.h, WORK_ANCHORS_Y, 0.2144, 0.9537, 0.68);

    const raw = {};
    const overlays = [];
    let usedOcr = false, usedText = false;

    for (const [k, spec] of Object.entries(WORK_CELLS)) {
      const rect = CS.ocr.mapRect(spec, tf);
      const r = await readCellValue(render, rect, textItems, spec.psm, k);
      if (r.source === "ocr") usedOcr = true;
      if (r.source === "text") usedText = true;
      raw[k] = r.text;
      if (r.text) overlays.push({ rect, label: spec.label, value: r.text, kind: "field" });
    }

    const parsed = parseWorkIncomeFields(raw, fallbackName);
    return {
      ...parsed,
      raw,
      aligned: tf.aligned,
      alignmentInliers: tf.inliers,
      source: usedOcr && usedText ? "글자층+OCR" : usedText ? "글자층" : usedOcr ? "OCR" : "빈 서식",
      overlays,
      previewDataUrl: render.canvas.toDataURL("image/jpeg", 0.78),
    };
  }

  /* =====================================================================
   * 6. 소득·재산 신고서([별지 제1호의2서식]) 파서 — 가구원별 소득 + 재산·부채
   * ===================================================================== */
  const ASSET_ANCHORS_Y = [0.0484, 0.0955, 0.1123, 0.3442, 0.6379, 0.6888, 0.7555, 0.8488];

  const ASSET_INCOME_COLS = [
    { nameX0: 0.288, nameX1: 0.450, valX0: 0.288, valX1: 0.418 },
    { nameX0: 0.455, nameX1: 0.617, valX0: 0.455, valX1: 0.585 },
    { nameX0: 0.622, nameX1: 0.783, valX0: 0.622, valX1: 0.752 },
    { nameX0: 0.788, nameX1: 0.950, valX0: 0.788, valX1: 0.922 },
  ];

  const ASSET_INCOME_ROWS = [
    { label: "상시근로",             y0: 0.1125, y1: 0.1288, cols: [0, 1, 2, 3] },
    { label: "일용근로",             y0: 0.1294, y1: 0.1458, cols: [0, 1, 2, 3] },
    { label: "농업소득",             y0: 0.1464, y1: 0.1578, cols: [0, 1, 2, 3] },
    { label: "임업소득",             y0: 0.1718, y1: 0.1882, cols: [0, 1, 2, 3] },
    { label: "어업소득",             y0: 0.1888, y1: 0.2052, cols: [0, 1, 2, 3] },
    { label: "기타(자영업)",         y0: 0.2059, y1: 0.2221, cols: [0, 1, 2, 3] },
    { label: "임대소득",             y0: 0.2227, y1: 0.2389, cols: [0, 1, 2, 3] },
    { label: "이자소득",             y0: 0.2395, y1: 0.2557, cols: [0, 1, 2, 3] },
    { label: "연금소득",             y0: 0.2563, y1: 0.2725, cols: [0, 1, 2, 3] },
    { label: "사적이전소득",         y0: 0.2735, y1: 0.3195, cols: [0, 1, 2, 3] },
    { label: "공적이전소득",         y0: 0.3204, y1: 0.3438, cols: [0, 1] },
    { label: "기타(지자체 지원금등)", y0: 0.3204, y1: 0.3438, cols: [3] },
  ];

  const ASSET_PROPERTY_CELLS = [
    { category: "건축물(주택·건물)", x: 0.288, y: 0.3450, w: 0.302, h: 0.024, kind: "money", isDebt: false },
    { category: "토지",             x: 0.692, y: 0.3450, w: 0.232, h: 0.024, kind: "money", isDebt: false },
    { category: "선박",             x: 0.288, y: 0.3705, w: 0.302, h: 0.016, kind: "money", isDebt: false },
    { category: "입목재산",         x: 0.692, y: 0.3705, w: 0.232, h: 0.016, kind: "money", isDebt: false },
    { category: "항공기",           x: 0.288, y: 0.3872, w: 0.302, h: 0.016, kind: "money", isDebt: false },
    { category: "어업권",           x: 0.692, y: 0.3872, w: 0.232, h: 0.016, kind: "money", isDebt: false },
    { category: "자동차",           x: 0.362, y: 0.4040, w: 0.242, h: 0.016, kind: "text",  isDebt: false },
    { category: "전·월세보증금",     x: 0.408, y: 0.4208, w: 0.106, h: 0.016, kind: "money", isDebt: false },
    { category: "상가보증금",       x: 0.652, y: 0.4208, w: 0.086, h: 0.016, kind: "money", isDebt: false },
    { category: "기타 임차보증금",   x: 0.842, y: 0.4208, w: 0.085, h: 0.016, kind: "money", isDebt: false },
    { category: "금융재산",         x: 0.288, y: 0.4376, w: 0.635, h: 0.016, kind: "money", isDebt: false },
    { category: "분양권",           x: 0.797, y: 0.4545, w: 0.128, h: 0.032, kind: "money", isDebt: false },
    { category: "조합원 입주권",     x: 0.797, y: 0.4880, w: 0.128, h: 0.032, kind: "money", isDebt: false },
    { category: "회원권",           x: 0.797, y: 0.5220, w: 0.128, h: 0.032, kind: "money", isDebt: false },
    { category: "기타 산정 재산",    x: 0.663, y: 0.5558, w: 0.262, h: 0.016, kind: "money", isDebt: false },
    { category: "금융기관 대출금",   x: 0.288, y: 0.6384, w: 0.214, h: 0.016, kind: "money", isDebt: true },
    { category: "금융기관외 대출금", x: 0.730, y: 0.6384, w: 0.194, h: 0.016, kind: "money", isDebt: true },
    { category: "임대보증금(부채)",  x: 0.288, y: 0.6555, w: 0.635, h: 0.016, kind: "money", isDebt: true },
    { category: "개인간 부채",       x: 0.655, y: 0.6725, w: 0.267, h: 0.016, kind: "money", isDebt: true },
  ];

  async function parseIncomeAssetPage(page, rot = 0, fallbackName = "") {
    const render = await CS.ocr.renderPageHighRes(page, 2200, rot);
    const textItems = await CS.ocr.extractPageTextItems(page, rot);
    const tf = CS.ocr.fitTableTransform(render.bin, render.w, render.h, ASSET_ANCHORS_Y, 0.0462, 0.9537, 0.88);

    const incomes = [];
    const assets = [];
    const overlays = [];
    let usedOcr = false, usedText = false;

    const memberNames = [];
    for (let ci = 0; ci < ASSET_INCOME_COLS.length; ci++) {
      const col = ASSET_INCOME_COLS[ci];
      const nameRect = CS.ocr.mapRect({ x: col.nameX0, y: 0.096, w: col.nameX1 - col.nameX0, h: 0.016 }, tf);
      const nr = await readCellValue(render, nameRect, textItems, "7", "name");
      if (nr.source === "ocr") usedOcr = true;
      if (nr.source === "text") usedText = true;
      const nm = cleanKoreanName(nr.text);
      memberNames.push(nm);
      if (nm) overlays.push({ rect: nameRect, label: `가구원${ci + 1}`, value: nm, kind: "field" });
    }

    for (let ci = 0; ci < ASSET_INCOME_COLS.length; ci++) {
      const col = ASSET_INCOME_COLS[ci];
      const colBand = CS.ocr.mapRect({ x: col.valX0, y: 0.1125, w: col.valX1 - col.valX0, h: 0.231 }, tf);
      const colTxt = CS.ocr.textInRect(textItems, colBand).replace(/[()원\s]/g, "");
      const colInk = CS.ocr.measureInkInRect(render.bin, render.w, render.h, colBand, 4);
      if (!memberNames[ci] && !colTxt && colInk.inkRatio < 0.005) continue;

      const resolvedName = memberNames[ci] || (ci === 0 && fallbackName ? fallbackName : `가구원${ci + 1}`);
      for (const row of ASSET_INCOME_ROWS) {
        if (!row.cols.includes(ci)) continue;
        const rect = CS.ocr.mapRect({ x: col.valX0, y: row.y0, w: col.valX1 - col.valX0, h: row.y1 - row.y0 }, tf);
        const r = await readCellValue(render, rect, textItems, "7", "money");
        if (r.source === "ocr") usedOcr = true;
        if (r.source === "text") usedText = true;
        if (!r.text) continue;
        const amt = parseKoreanMoney(fixDigitConfusions(r.text));
        if (amt != null && amt > 0) {
          incomes.push({
            memberName: resolvedName,
            category: row.label,
            amount: amt,
            note: "",
            source: "소득재산신고서",
          });
          overlays.push({ rect, label: `${resolvedName} ${row.label}`, value: amt.toLocaleString("ko-KR") + "원", kind: "field" });
        }
      }
    }

    for (const spec of ASSET_PROPERTY_CELLS) {
      const rect = CS.ocr.mapRect(spec, tf);
      const r = await readCellValue(render, rect, textItems, "7", spec.kind);
      if (r.source === "ocr") usedOcr = true;
      if (r.source === "text") usedText = true;
      if (!r.text) continue;

      if (spec.kind === "text") {
        const cleaned = cleanCellText(r.text).replace(/^[():\s]+|[():\s]+$/g, "");
        if (cleaned) {
          assets.push({
            category: spec.category,
            detail: cleaned,
            amount: null,
            isDebt: spec.isDebt,
            source: "소득재산신고서",
          });
          overlays.push({ rect, label: spec.category, value: cleaned, kind: "family" });
        }
      } else {
        const amt = parseKoreanMoney(fixDigitConfusions(r.text));
        if (amt != null && amt > 0) {
          assets.push({
            category: spec.category,
            detail: "",
            amount: amt,
            isDebt: spec.isDebt,
            source: "소득재산신고서",
          });
          overlays.push({ rect, label: spec.category, value: amt.toLocaleString("ko-KR") + "원", kind: "family" });
        }
      }
    }

    return {
      memberNames: memberNames.filter(Boolean),
      incomes,
      assets,
      aligned: tf.aligned,
      alignmentInliers: tf.inliers,
      source: usedOcr && usedText ? "글자층+OCR" : usedText ? "글자층" : usedOcr ? "OCR" : "빈 서식",
      overlays,
      previewDataUrl: render.canvas.toDataURL("image/jpeg", 0.78),
    };
  }

  CS.parsers = {
    cleanSpaces,
    cleanCellText,
    cleanKoreanName,
    fixDigitConfusions,
    normalizeRRN,
    parseRRNInfo,
    normalizePhone,
    normalizeRelation,
    parseKoreanMoney,
    formatManUnit,
    formatMoney,
    parseDateRange,
    P1_ANCHORS_Y,
    P1_APPLICANT_CELLS,
    P1_FAMILY_ROWS_Y,
    P1_FAMILY_COLS,
    P2_ANCHORS_Y,
    P2_CHECKBOXES,
    summarizeBenefits,
    parseApplicationPage1,
    parseApplicationPage2,
    parseLeaseText,
    parseLeasePage,
    parseFreeLeasePage,
    WORK_ANCHORS_Y,
    WORK_CELLS,
    parseWorkIncomeFields,
    parseWorkIncomePage,
    ASSET_ANCHORS_Y,
    ASSET_INCOME_COLS,
    ASSET_INCOME_ROWS,
    ASSET_PROPERTY_CELLS,
    parseIncomeAssetPage,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);