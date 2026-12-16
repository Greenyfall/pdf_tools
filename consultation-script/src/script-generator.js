(function (root) {
  "use strict";
  const CS = (root.CS = root.CS || {});

  const DEFAULT_CUSTOM_TEMPLATE = `■ 상담일자: {{상담일자}}  |  담당자: {{담당자}}
■ 신청구분: {{신청구분}}

1. 신청인 및 가구현황
- 신청인: {{신청인요약}}
- 가구구성: {{가구구성}}
- 주소: {{신청인주소}}
{{가구현황}}

2. 주거사항
{{주거현황}}

3. 소득사항
{{소득사항}}

4. 재산사항
{{재산사항}}`;

  function todayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function formatRRNDisplay(rrn, rrnMode, refDate) {
    const { normalizeRRN, parseRRNInfo } = CS.parsers;
    const norm = normalizeRRN(rrn);
    if (!norm) return "";
    const info = parseRRNInfo(norm, refDate);
    const digits = norm.replace(/\D/g, "");
    const prefix7 = digits.length >= 7 ? `${digits.slice(0, 6)}-${digits[6]}` : digits.slice(0, 6) || norm;
    if (rrnMode === "full") {
      return info.valid && info.age != null ? `${norm} (만 ${info.age}세${info.gender ? ", " + info.gender : ""})` : norm;
    }
    if (rrnMode === "birth") {
      if (info.valid) {
        return `${info.birthDate}생${info.age != null ? `, 만 ${info.age}세` : ""}${info.gender ? `, ${info.gender}` : ""}`;
      }
      return prefix7;
    }
    if (info.valid) {
      return `${prefix7} (${info.birthDate}생, 만 ${info.age != null ? info.age + "세" : "미상"}${info.gender ? ", " + info.gender : ""})`;
    }
    return prefix7;
  }

  function computeHousehold(applicant, family) {
    const appName = ((applicant && applicant.name) || "").trim();
    const appRrn6 = ((applicant && applicant.rrn) || "").replace(/\D/g, "").slice(0, 6);
    const list = (family || []).filter((m) => m && (m.name || m.relation || m.rrn));

    const hasSelfRow = list.some((m) => {
      const rel = (m.relation || "").trim();
      const nm = (m.name || "").trim();
      const rrn6 = (m.rrn || "").replace(/\D/g, "").slice(0, 6);
      if (/^(본인|신청인)$/.test(rel)) return true;
      if (appName && nm && nm === appName) return true;
      if (appRrn6.length === 6 && rrn6 === appRrn6) return true;
      return false;
    });

    const totalCount = list.length === 0 ? 1 : hasSelfRow ? list.length : list.length + 1;
    const label = totalCount === 1 ? "1인 가구(단독)" : `${totalCount}인 가구`;
    return { totalCount, label, hasSelfRow, members: list };
  }

  /**
   * 가족사항을 바탕으로 가구구성 자동 추정 (사용자가 직접 입력한 값이 있으면 우선 사용)
   */
  function suggestHouseholdComposition(applicant, family) {
    const hh = computeHousehold(applicant, family);
    if (hh.totalCount === 1) return "1인 단독가구";
    const rels = hh.members.map((m) => (m.relation || "").trim()).filter(Boolean);
    const hasSpouse = rels.some((r) => /배우자|처|부인|남편/.test(r));
    const hasChild = rels.some((r) => /^(자|자녀|아들|딸)/.test(r));
    const hasParent = rels.some((r) => /^(부|모|조부|조모|시부|시모|장인|장모)/.test(r));
    const hasGrandchild = rels.some((r) => /손/.test(r));

    if (hh.totalCount === 2 && hasSpouse) return "2인 부부가구";
    if (hasSpouse && hasChild && !hasParent) return `${hh.totalCount}인 가구 (부부+자녀)`;
    if (!hasSpouse && hasChild && !hasParent) return `${hh.totalCount}인 한부모가구`;
    if (!hasChild && hasGrandchild) return `${hh.totalCount}인 조손가구`;
    const uniqRels = [...new Set(rels)];
    return uniqRels.length ? `${hh.totalCount}인 가구 (${uniqRels.join("·")})` : `${hh.totalCount}인 가구`;
  }

  function buildApplicantSummary(applicant, options, refDate) {
    const a = applicant || {};
    const parts = [];
    parts.push(a.name || "(성명 미확인)");
    const rrnStr = formatRRNDisplay(a.rrn, options.rrnMode, refDate);
    if (rrnStr) parts.push(rrnStr);
    if (a.relation) parts.push(`세대주와의 관계: ${a.relation}`);
    return parts.join(" / ");
  }

  function buildContactText(applicant) {
    const a = applicant || {};
    const out = [];
    if (a.mobile) out.push(`휴대전화 ${a.mobile}`);
    if (a.tel && a.tel !== a.mobile) out.push(`전화 ${a.tel}`);
    if (a.email) out.push(`이메일 ${a.email}`);
    return out.length ? out.join(", ") : "(미기재)";
  }

  function buildAddressText(applicant, lease) {
    const a = applicant || {};
    const reg = (a.address || "").trim();
    const act = (a.actualAddress || "").trim();
    const leaseAddr = ((lease && lease.address) || "").trim();
    if (reg && act && reg !== act) return `${reg} (실거주지: ${act})`;
    if (reg) return reg;
    if (act) return `실거주지: ${act}`;
    if (leaseAddr) return leaseAddr;
    return "(미기재)";
  }

  function buildFamilyLines(applicant, family, spouseStatus, options, refDate) {
    const hh = computeHousehold(applicant, family);
    const lines = [];
    if (!hh.members.length) {
      lines.push("  · 신청인 본인 외 기재된 가구원 없음");
    } else {
      hh.members.forEach((m, idx) => {
        const chunks = [];
        chunks.push(`${m.relation || "가구원"}: ${m.name || "(미기재)"}`);
        const rrnStr = formatRRNDisplay(m.rrn, options.rrnMode, refDate);
        if (rrnStr) chunks.push(rrnStr);
        if (m.cohabit) chunks.push(`동거여부: ${m.cohabit}`);
        if (m.health) chunks.push(`건강·장애: ${m.health}`);
        if (m.education) chunks.push(`학력·재학: ${m.education}`);
        if (m.job || m.workplace) {
          chunks.push(`취업: ${[m.job, m.workplace].filter(Boolean).join(" / ")}`);
        }
        lines.push(`  ${idx + 1}) ${chunks.join(" · ")}`);
      });
    }
    if (spouseStatus) lines.push(`  · 배우자 관계: ${spouseStatus}`);
    return { hh, text: lines.join("\n") };
  }

  function resolveHousingCategory(lease, benefitSummary) {
    if (lease && lease.housingCategory) return lease.housingCategory;
    if (benefitSummary && benefitSummary.housingSub && benefitSummary.housingSub.length) {
      return benefitSummary.housingSub.join("·");
    }
    return "미확인";
  }

  /**
   * 2. 주거사항 — 보증금/월세 간략 표시 + 아랫줄에 임대차 주소지 표시
   */
  function buildCompactHousing(lease, applicant, benefitSummary, options) {
    const { formatMoney } = CS.parsers;
    const L = lease || {};
    const category = resolveHousingCategory(L, benefitSummary);
    const leaseAddr = (L.address || "").trim() || (applicant && (applicant.actualAddress || applicant.address) || "").trim();

    let depositText = "미확인";
    let rentText = "미확인";
    let summaryLine = "";

    if (category.includes("사용대차")) {
      depositText = "없음";
      rentText = "없음";
      summaryLine = "- 사용대차(무상거주) — 보증금 없음 / 월세 없음";
    } else if (category === "자가" && L.deposit == null && L.monthlyRent == null) {
      depositText = "해당없음";
      rentText = "해당없음";
      summaryLine = "- 자가 거주 (보증금·월세 해당없음)";
    } else if (L.deposit == null && L.monthlyRent == null) {
      summaryLine = "- 보증금 미확인 / 월세 미확인";
    } else {
      depositText = L.deposit != null ? formatMoney(L.deposit, options.moneyMode) : "미확인";
      rentText =
        L.monthlyRent == null
          ? "없음"
          : L.monthlyRent === 0
          ? "없음(전세)"
          : formatMoney(L.monthlyRent, options.moneyMode);
      summaryLine = `- 보증금 ${depositText} / 월세 ${rentText}`;
    }

    const addrLine = `- 임대차 주소지: ${leaseAddr || "(미확인)"}`;
    return {
      category,
      depositText,
      rentText,
      periodText: L.contractPeriod || "-",
      addressText: leaseAddr || "(미확인)",
      text: `${summaryLine}\n${addrLine}`,
    };
  }

  function resolveMemberAge(name, applicant, family, refDate) {
    const target = String(name || "").replace(/\s+/g, "");
    if (!target) return null;
    const { parseRRNInfo } = CS.parsers;
    if (applicant && String(applicant.name || "").replace(/\s+/g, "") === target && applicant.rrn) {
      const info = parseRRNInfo(applicant.rrn, refDate);
      if (info.valid && info.age != null) return info.age;
    }
    for (const m of family || []) {
      if (m && String(m.name || "").replace(/\s+/g, "") === target && m.rrn) {
        const info = parseRRNInfo(m.rrn, refDate);
        if (info.valid && info.age != null) return info.age;
      }
    }
    return null;
  }

  /**
   * 3. 소득사항 — 가구원별 소득액 정리 (근로활동 및 소득신고서 · 소득재산신고서 · 수동입력)
   * 소득재산신고서에서 이름이 인식됐으나 소득액이 없는 경우: 만 18세 이상 성인은 '소득없음' 표시, 미성년자는 별도 표기 생략
   */
  function buildIncomeLines(incomes, options, incomeAssetMembers = [], applicant = null, family = [], refDate = null) {
    const { formatMoney } = CS.parsers;
    const list = (incomes || []).filter(
      (it) => it && (it.memberName || it.category || (it.amount != null && it.amount !== ""))
    );

    // 가구원별로 묶어 정리
    const grouped = new Map();
    let total = 0;
    for (const it of list) {
      const name = (it.memberName || "가구원").trim();
      const amt = it.amount != null && Number.isFinite(Number(it.amount)) ? Math.round(Number(it.amount)) : null;
      if (amt != null && amt > 0) total += amt;
      if (!grouped.has(name)) grouped.set(name, []);
      grouped.get(name).push({ ...it, amount: amt });
    }

    const lines = [];
    const seenNormNames = new Set();
    for (const [name, items] of grouped) {
      seenNormNames.add(name.replace(/\s+/g, ""));
      const memberTotal = items.reduce((s, x) => s + (x.amount || 0), 0);
      if (items.length === 1) {
        const x = items[0];
        const amtStr = x.amount != null ? formatMoney(x.amount, options.moneyMode) : "금액 미입력";
        const noteStr = x.note ? ` (${x.note})` : "";
        lines.push(`- ${name}: ${x.category || "소득"} ${amtStr}${noteStr}`);
      } else {
        const parts = items.map((x) => {
          const amtStr = x.amount != null ? formatMoney(x.amount, options.moneyMode) : "미입력";
          return `${x.category || "소득"} ${amtStr}${x.note ? "(" + x.note + ")" : ""}`;
        });
        lines.push(
          `- ${name}: ${parts.join(" + ")} → 소계 ${formatMoney(memberTotal, options.moneyMode)}`
        );
      }
    }

    // 소득재산신고서에서 이름은 인식됐으나 소득액이 없는 가구원 처리
    for (const rawNm of incomeAssetMembers || []) {
      const nm = String(rawNm || "").trim();
      const normNm = nm.replace(/\s+/g, "");
      if (!normNm || seenNormNames.has(normNm)) continue;
      seenNormNames.add(normNm);
      const age = resolveMemberAge(nm, applicant, family, refDate);
      // 만 18세 미만 미성년자는 특별한 표기 없이 생략, 만 18세 이상 성인(또는 연령 미상)은 '소득없음' 표시
      if (age != null && age < 18) continue;
      lines.push(`- ${nm}: 소득없음`);
    }

    if (!lines.length) {
      return {
        total: 0,
        text: "- 신고된 소득 없음 (무소득 또는 수동 입력 필요)",
      };
    }
    if (total > 0) {
      lines.push(`- 가구 월 총소득 합계: ${formatMoney(total, options.moneyMode)}`);
    }
    return { total, text: lines.join("\n") };
  }

  /**
   * 4. 재산사항 — 소득재산신고서 참고 + 수동입력 (재산 및 부채 구분)
   */
  function buildAssetLines(assets, options) {
    const { formatMoney } = CS.parsers;
    const list = (assets || []).filter(
      (it) => it && (it.category || it.detail || (it.amount != null && it.amount !== ""))
    );
    if (!list.length) {
      return {
        text: "- 기록된 재산사항 없음 (해당 시 수동 입력)",
      };
    }

    const props = list.filter((x) => !x.isDebt);
    const debts = list.filter((x) => x.isDebt);
    const fmtRow = (x) => {
      const cat = (x.category || "재산").trim();
      const det = (x.detail || "").trim();
      const amt =
        x.amount != null && x.amount !== "" && Number.isFinite(Number(x.amount))
          ? formatMoney(Number(x.amount), options.moneyMode)
          : "";
      const body = [det, amt].filter(Boolean).join(" / ") || "(내용 미입력)";
      return `- ${x.isDebt ? "[부채] " : ""}${cat}: ${body}`;
    };

    const lines = [];
    for (const p of props) lines.push(fmtRow(p));
    for (const d of debts) lines.push(fmtRow(d));
    return { text: lines.join("\n") };
  }

  function generateScript(data, opts = {}) {
    const options = {
      style: opts.style || "standard", // standard | brief | narrative | custom
      rrnMode: opts.rrnMode || "mask",
      moneyMode: opts.moneyMode || "both",
      consultDate: opts.consultDate || todayIso(),
      officerName: opts.officerName || "",
      memo: opts.memo || "",
      customTemplate: opts.customTemplate || DEFAULT_CUSTOM_TEMPLATE,
      refDate: opts.refDate || (opts.consultDate ? new Date(opts.consultDate + "T00:00:00") : new Date()),
    };

    const applicant = data.applicant || {};
    const family = data.family || [];
    const spouseStatus = data.spouseStatus || "";
    const checks = data.checks || {};
    const lease = data.lease || {};
    const incomes = data.incomes || [];
    const incomeAssetMembers = data.incomeAssetMembers || [];
    const assets = data.assets || [];

    const summary = CS.parsers.summarizeBenefits(checks);
    const appSummary = buildApplicantSummary(applicant, options, options.refDate);
    const contactText = buildContactText(applicant);
    const addressText = buildAddressText(applicant, lease);
    const fam = buildFamilyLines(applicant, family, spouseStatus, options, options.refDate);
    const householdType = (applicant.householdType || "").trim() || suggestHouseholdComposition(applicant, family);
    const housing = buildCompactHousing(lease, applicant, summary, options);
    const incomeOut = buildIncomeLines(incomes, options, incomeAssetMembers, applicant, family, options.refDate);
    const assetOut = buildAssetLines(assets, options);
    const memoTrim = (options.memo || "").trim();

    if (options.style === "brief") {
      const briefLines = [
        `[상담 요약] ${options.consultDate}${options.officerName ? " / 담당: " + options.officerName : ""}`,
        `• 신청구분: ${summary.headline}`,
        `• 신청인: ${appSummary} / 가구구성: ${householdType}`,
        `• 주거사항: 보증금 ${housing.depositText} / 월세 ${housing.rentText} (${housing.addressText})`,
        `• 소득사항: ${incomeOut.total > 0 ? "월 총 " + CS.parsers.formatMoney(incomeOut.total, options.moneyMode) : "신고 소득 없음"}`,
        `• 재산사항: ${assets.length ? assets.map((a) => `${a.isDebt ? "[부채]" : ""}${a.category}${a.amount ? " " + CS.parsers.formatMoney(a.amount, options.moneyMode) : a.detail ? " " + a.detail : ""}`).join(", ") : "기록 없음"}`,
      ];
      if (memoTrim) briefLines.push(`• 상담메모: ${memoTrim}`);
      return briefLines.join("\n");
    }

    if (options.style === "narrative") {
      const appName = applicant.name || "신청인";
      const rrnStr = formatRRNDisplay(applicant.rrn, options.rrnMode, options.refDate);
      const nar = [
        `[초기상담 기록지] (${options.consultDate}${options.officerName ? ", 담당자: " + options.officerName : ""})`,
        ``,
        `1. 신청인 및 가구현황`,
        `금일 ${appName}${rrnStr ? "(" + rrnStr + ")" : ""}님이 「${summary.headline}」 신청을 위해 방문(접수)함. ` +
          `가구구성은 ${householdType}이며, 주소지는 ${addressText}임.`,
        fam.text,
        ``,
        `2. 주거사항`,
        housing.text,
        ``,
        `3. 소득사항 (가구원별 소득액)`,
        incomeOut.text,
        ``,
        `4. 재산사항`,
        assetOut.text,
      ];
      if (memoTrim) {
        nar.push("", "[상담메모]", memoTrim);
      }
      return nar.join("\n");
    }

    if (options.style === "custom") {
      const vars = {
        상담일자: options.consultDate,
        담당자: options.officerName || "(미입력)",
        신청구분: summary.headline,
        신청인요약: appSummary,
        신청인성명: applicant.name || "(미확인)",
        신청인주민번호: formatRRNDisplay(applicant.rrn, options.rrnMode, options.refDate) || "(미확인)",
        신청인연락처: contactText,
        신청인주소: addressText,
        가구원수: fam.hh.label,
        가구구성: householdType,
        가구현황: fam.text,
        주거형태: housing.category,
        보증금: housing.depositText,
        월세: housing.rentText,
        임대차주소지: housing.addressText,
        계약기간: housing.periodText,
        주거현황: housing.text,
        소득사항: incomeOut.text,
        재산사항: assetOut.text,
        특이사항: memoTrim || "(없음)",
      };
      return String(options.customTemplate || DEFAULT_CUSTOM_TEMPLATE).replace(/\{\{([^}]+)\}\}/g, (m, k) => {
        const key = k.trim();
        return key in vars ? vars[key] : m;
      });
    }

    // 기본: 표준 상담일지형 (1. 신청인·가구현황 / 2. 주거사항 / 3. 소득사항 / 4. 재산사항)
    const out = [
      `==================================================`,
      `[사회보장급여 신청 상담일지]`,
      `상담일자: ${options.consultDate}${options.officerName ? "  |  담당자: " + options.officerName : ""}`,
      `신청구분: ${summary.headline}`,
      `==================================================`,
      ``,
      `1. 신청인 및 가구현황`,
      `- 신청인: ${appSummary}`,
      `- 가구구성: ${householdType}`,
      `- 주소: ${addressText}`,
      `- 가족사항:`,
      fam.text,
      ``,
      `2. 주거사항`,
      housing.text,
      ``,
      `3. 소득사항 (가구원별 소득액)`,
      incomeOut.text,
      ``,
      `4. 재산사항`,
      assetOut.text,
    ];
    if (memoTrim) {
      out.push("", "[상담메모]", `- ${memoTrim.replace(/\n/g, "\n- ")}`);
    }
    return out.join("\n");
  }

  CS.generator = {
    DEFAULT_CUSTOM_TEMPLATE,
    todayIso,
    formatRRNDisplay,
    computeHousehold,
    suggestHouseholdComposition,
    generateScript,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);