// 상담내용 자동스크립트 제작기 — 순수 로직 단위 테스트
// 사용법: node consultation-script/tests/test_parsers_unit.mjs
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, "..", "src");

const ctx = { console, Math, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, JSON, parseInt, parseFloat, isNaN, isFinite, Uint8Array, Float64Array };
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ["classifier.js", "ocr-engine.js", "form-parsers.js", "script-generator.js"]) {
  vm.runInContext(fs.readFileSync(path.join(SRC_DIR, f), "utf8"), ctx, { filename: f });
}

const { classifier, parsers, generator } = ctx.CS;
const results = [];
function test(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? "PASS " : "FAIL ") + name + (detail ? `  (${detail})` : ""));
}

// 1. 이름·주민번호·연락처 정규화
test("이름 공백 정리", parsers.cleanKoreanName("홍 길 동") === "홍길동", parsers.cleanKoreanName("홍 길 동"));
test("주민번호 OCR 오인식 보정", parsers.normalizeRRN("6OO115-l234567") === "600115-1234567", parsers.normalizeRRN("6OO115-l234567"));

const refDate = new Date("2026-12-16T00:00:00");
const rrn1 = parsers.parseRRNInfo("600115-1234567", refDate);
test("1900년대 주민번호 파싱(생년월일·나이·성별·마스킹)",
  rrn1.valid && rrn1.birthDate === "1960.01.15" && rrn1.age === 66 && rrn1.gender === "남" && rrn1.masked === "600115-1******",
  JSON.stringify(rrn1));

const rrn2 = parsers.parseRRNInfo("080520-4123456", refDate);
test("2000년대 주민번호 파싱",
  rrn2.valid && rrn2.birthDate === "2008.05.20" && rrn2.age === 18 && rrn2.gender === "여" && rrn2.masked === "080520-4******",
  JSON.stringify(rrn2));

test("휴대전화 정규화", parsers.normalizePhone("01O 5555 7777") === "010-5555-7777");
test("서울 유선전화 정규화", parsers.normalizePhone("021234567") === "02-123-4567");

// 2. 한국어 금액 파서
const moneyCases = [
  ["39,380,000", 39380000],
  ["80,080", 80080],
  ["175,080원", 175080],
  ["₩10,000,000", 10000000],
  ["금 일천만원정", 10000000],
  ["금 삼천구백삼십팔만원정", 39380000],
  ["금 오백만원", 5000000],
  ["금 삼십오만원정", 350000],
  ["금 일억이천만원정", 120000000],
  ["1억 5천만원", 150000000],
  ["1억 5천", 150000000],
  ["500만원", 5000000],
  ["35만 5천원", 355000],
  ["金 壹仟萬원정", 10000000],
];
for (const [inp, exp] of moneyCases) {
  const got = parsers.parseKoreanMoney(inp);
  test(`금액 파싱: ${inp}`, got === exp, `got=${got}, exp=${exp}`);
}

test("금액 파싱 오탐 방지(일반 한글 단어 -> null)", parsers.parseKoreanMoney("근로일수 :") === null && parsers.parseKoreanMoney("사유") === null);
test("금액 표기 (원+만원 병기)", parsers.formatMoney(39380000, "both") === "39,380,000원 (3,938만원)");
test("금액 표기 (억+만원)", parsers.formatMoney(120000000, "both") === "120,000,000원 (1억 2,000만원)");
test("금액 표기 (소액 월임대료)", parsers.formatMoney(80080, "both") === "80,080원 (8만 80원)");

// 3. 날짜 범위 파서
test("날짜 범위 점(.) 형식", parsers.parseDateRange("임대차 계약기간 2024.12.04 ~ 2026.11.30") === "2024.12.04 ~ 2026.11.30");
test("날짜 범위 한글 형식", parsers.parseDateRange("2025년 3월 1일부터 2027년 2월 28일까지") === "2025.03.01 ~ 2027.02.28");

// 4. 급여 구분
const b1 = parsers.summarizeBenefits({ livelihood: true, medical: true, housing: true, housing_rent: true, education: true });
test("맞춤형급여 4종 전체 구분",
  b1.isCustomized && b1.customizedItems.length === 4 && b1.headline.includes("맞춤형급여신청") && b1.headline.includes("전체"),
  b1.headline);

const b2 = parsers.summarizeBenefits({ livelihood: true, housing: true, housing_rent: true, basic_pension: true, basic_pension_spouse: true, discount_all: true });
test("맞춤형급여(일부) + 기초연금(배우자 동시신청) + 요금감면",
  b2.isCustomized && b2.isBasicPension && b2.basicPensionSpouse && b2.hasDiscount &&
  b2.headline.includes("맞춤형급여신청(생계·주거[임차]급여)") && b2.headline.includes("기초연금(배우자 동시신청)"),
  b2.headline);

const b3 = parsers.summarizeBenefits({ disability_pension: true, disability_pension_chasangwi: true, disability_allowance: true });
test("장애인연금(차상위 부가급여) + 장애수당",
  !b3.isCustomized && b3.isDisabilityPension && b3.disabilityPensionChasangwi &&
  b3.headline.includes("장애인연금(차상위 부가급여)") && b3.headline.includes("장애수당"),
  b3.headline);

// 5. 임대차계약서 파서
const lhSample = `
3. 공공임대주택의 표시
영구임대주택[ v(영구) ]
4. 계약조건
임대보증금 월 임대료
구분 계 기본보증금 전환보증금 기본임대료 전환임대료
금액 39,380,000 20,380,000 (인상분:914,000) 19,000,000 175,080 80,080
임대차 계약기간 2024.12.04 ~ 2026.11.30
`;
const lp1 = parsers.parseLeaseText(lhSample);
test("공공임대 표준임대차계약서 파싱",
  lp1.deposit === 39380000 && lp1.baseDeposit === 20380000 && lp1.convertedDeposit === 19000000 &&
  lp1.baseRent === 175080 && lp1.convertedRent === 80080 && lp1.monthlyRent === 80080 &&
  lp1.contractPeriod === "2024.12.04 ~ 2026.11.30" && lp1.housingType === "영구임대주택");

const lhSplitSample = `
임대보증금 월 임대료
구분 계 기본보증금 전환보증금 기본임대료 전환임대료
금액 39,380,000 20 380,000 (인상분:914,000) 19,000,000 175,080 80,080
임대차 계약기간 2024.12.04 ~ 2026.11.30
`;
const lp1Split = parsers.parseLeaseText(lhSplitSample);
test("공공임대 기본보증금 공백 분리 OCR 회귀 방지",
  lp1Split.deposit === 39380000 && lp1Split.baseDeposit === 20380000 && lp1Split.baseRent === 175080 && lp1Split.monthlyRent === 80080);

const lhConfirmSample = `
계약(해약) 사실 확인원
소재지 서울특별시 노원구 한글비석로 123
임대차(갱신)계약기간 2025.01.01 ~ 2026.12.31
임대보증금(원) 15,000,000 월임대료(원) 160,000
전환후 임대보증금(원) 25,000,000 전환후 월임대료(원) 110,000
`;
const lp2 = parsers.parseLeaseText(lhConfirmSample);
test("LH 계약(해약) 사실확인원 전환후 금액 우선 파싱",
  lp2.deposit === 25000000 && lp2.monthlyRent === 110000 && lp2.address === "서울특별시 노원구 한글비석로 123");

const privateMonthly = `
부동산 임대차계약서
소재지 : 경기도 수원시 팔달구 효원로 200, 302호
보증금 : 금 일천만원정 (10,000,000원)
차임(월세) : 금 삼십오만원 (매월 25일 지급)
임대차기간 : 2025년 3월 1일부터 2027년 2월 28일까지
임대인 성명 : 이갑수
임차인 성명 : 홍길동
`;
const lp3 = parsers.parseLeaseText(privateMonthly);
test("민간 일반 월세 임대차계약서(한글 금액) 파싱",
  lp3.deposit === 10000000 && lp3.monthlyRent === 350000 && lp3.address === "경기도 수원시 팔달구 효원로 200, 302호");

const privateJeonse = `
주택 임대차계약서 (전세)
소재지 : 부산광역시 해운대구 센텀로 50
전세보증금 : 1억 2,000만원
임대차기간 : 2024.06.01 ~ 2026.05.31
`;
const lp4 = parsers.parseLeaseText(privateJeonse);
test("민간 일반 전세 임대차계약서 파싱",
  lp4.deposit === 120000000 && lp4.monthlyRent === null && lp4.housingCategory === "임차(전세)" && lp4.housingType === "");

test("일반 임대차 텍스트 판별(양성)", classifier.isGeneralLeaseText(privateMonthly) === true);
test("일반 임대차 텍스트 판별(음성)", classifier.isGeneralLeaseText("주민등록표 등본 세대주 홍길동 전입일") === false);

// 6. 근로활동 및 소득신고서 필드 파싱 (월급제 + 일당제 환산)
const w1 = parsers.parseWorkIncomeFields({ name: "홍 길 동", workplace: "종로물류", monthlyWage: "1,800,000" });
test("근로소득신고서 월급제 파싱",
  w1.memberName === "홍길동" && w1.items.length === 1 && w1.items[0].amount === 1800000 && w1.items[0].note === "종로물류",
  JSON.stringify(w1));

const w2 = parsers.parseWorkIncomeFields({ name: "김순희", dailyWage: "80,000", dailyDays: "15" });
test("근로소득신고서 일당제 월 환산 (80,000 × 15일 = 1,200,000)",
  w2.items.length === 1 && w2.items[0].amount === 1200000 && w2.items[0].note.includes("15일"),
  JSON.stringify(w2));

// 7. 서식 분류 파일명 규칙 (pdf-tool 호환)
const mockF = { name: "스캔.pdf" };
const clsItems = [
  { f: mockF, p: 1, best: { form: "사회보장급여 신청(변경)서", page: 1, pages: 4, flex: false } },
  { f: mockF, p: 2, best: { form: "사회보장급여 신청(변경)서", page: 2, pages: 4, flex: false } },
  { f: mockF, p: 3, best: { form: "표준임대차계약서", page: 1, pages: 2, flex: true } },
  { f: mockF, p: 4, best: { form: "표준임대차계약서", page: 2, pages: 2, flex: true } },
  { f: mockF, p: 5, best: { form: "근로활동 및 소득신고서", page: 1, pages: 1, flex: false } },
  { f: mockF, p: 6, best: null },
];
const baseNames = classifier.computeClassifiedNames(clsItems);
const expNames = classifier.buildFinalExportNames(baseNames, "홍길동", "jpg");
test("서식 분류 이미지 저장 파일명 규칙(다쪽·flex연속·단쪽·미분류·뒷말)",
  expNames[0] === "사회보장급여 신청(변경)서1_홍길동.jpg" &&
  expNames[1] === "사회보장급여 신청(변경)서2_홍길동.jpg" &&
  expNames[2] === "표준임대차계약서1_홍길동.jpg" &&
  expNames[3] === "표준임대차계약서2_홍길동.jpg" &&
  expNames[4] === "근로활동 및 소득신고서_홍길동.jpg" &&
  expNames[5] === "미분류_스캔_6쪽_홍길동.jpg",
  JSON.stringify(expNames));

// 8. 가구원 수 · 가구구성 자동 추정
test("가구구성 자동 추정(1인 단독)", generator.suggestHouseholdComposition({ name: "홍길동" }, []) === "1인 단독가구");
test("가구구성 자동 추정(2인 부부)",
  generator.suggestHouseholdComposition({ name: "홍길동" }, [{ relation: "배우자", name: "김순희" }]) === "2인 부부가구");
test("가구구성 자동 추정(3인 부부+자녀)",
  generator.suggestHouseholdComposition({ name: "홍길동" }, [
    { relation: "배우자", name: "김순희" },
    { relation: "자", name: "홍철수" },
  ]) === "3인 가구 (부부+자녀)");
test("가구구성 자동 추정(한부모)",
  generator.suggestHouseholdComposition({ name: "홍길동" }, [{ relation: "자", name: "홍철수" }]) === "2인 한부모가구");

// 9. 개편된 표준 상담일지 생성 (1~4번, 5·6번 제거, 2번 간략 주거+주소 아랫줄, 3번 소득, 4번 재산)
const sampleData = {
  applicant: { name: "홍길동", rrn: "600115-1234567", relation: "본인", mobile: "010-5555-7777", address: "서울시 종로구 세종대로 100", householdType: "2인 부부가구" },
  family: [
    { relation: "본인", name: "홍길동", rrn: "600115-1234567", cohabit: "동거", health: "고혈압" },
    { relation: "배우자", name: "김순희", rrn: "620320-2345678", cohabit: "동거", health: "양호" },
  ],
  spouseStatus: "법률혼",
  checks: { livelihood: true, medical: true, housing: true, housing_rent: true, education: true, basic_pension: true },
  lease: { ...lp3, address: "경기도 수원시 팔달구 효원로 200, 302호" },
  incomes: [
    { memberName: "홍길동", category: "월급제(근로소득)", amount: 1800000, note: "종로물류", source: "근로활동 및 소득신고서" },
    { memberName: "김순희", category: "일용근로", amount: 650000, note: "", source: "소득재산신고서" },
  ],
  assets: [
    { category: "금융재산", detail: "", amount: 3200000, isDebt: false, source: "소득재산신고서" },
    { category: "자동차", detail: "아반떼", amount: null, isDebt: false, source: "소득재산신고서" },
    { category: "금융기관 대출금", detail: "", amount: 5000000, isDebt: true, source: "소득재산신고서" },
  ],
};

const sStd = generator.generateScript(sampleData, { style: "standard", rrnMode: "mask", moneyMode: "both", consultDate: "2026-12-16", officerName: "김담당", refDate });
test("표준 상담일지: 5번 안내사항·6번 제출서류 제거 확인",
  !sStd.includes("안내사항") && !sStd.includes("제출서류"),
  "5·6번 섹션 제거됨");

test("표준 상담일지: 1번 신청인·가구구성 / 2번 간략 보증금·월세 + 임대차 주소지 아랫줄",
  sStd.includes("1. 신청인 및 가구현황") &&
  sStd.includes("- 가구구성: 2인 부부가구") &&
  sStd.includes("2. 주거사항\n- 보증금 10,000,000원 (1,000만원) / 월세 350,000원 (35만원)\n- 임대차 주소지: 경기도 수원시 팔달구 효원로 200, 302호"),
  "2번 주거사항 포맷 일치");

test("표준 상담일지: 3번 가구원별 소득액 및 월 총소득 합계",
  sStd.includes("3. 소득사항 (가구원별 소득액)") &&
  sStd.includes("홍길동: 월급제(근로소득) 1,800,000원 (180만원) (종로물류)") &&
  sStd.includes("김순희: 일용근로 650,000원 (65만원)") &&
  sStd.includes("가구 월 총소득 합계: 2,450,000원 (245만원)"),
  "3번 소득사항 일치");

test("표준 상담일지: 4번 재산사항 및 부채 표시",
  sStd.includes("4. 재산사항") &&
  sStd.includes("- 금융재산: 3,200,000원 (320만원)") &&
  sStd.includes("- 자동차: 아반떼") &&
  sStd.includes("- [부채] 금융기관 대출금: 5,000,000원 (500만원)"),
  "4번 재산사항 일치");

const sCus = generator.generateScript(sampleData, {
  style: "custom",
  consultDate: "2026-12-16",
  customTemplate: "가구={{가구구성}} | 주소={{임대차주소지}} | 소득={{소득사항}} | 재산={{재산사항}}",
  refDate,
});
test("사용자 템플릿 신규 변수({{가구구성}}·{{소득사항}}·{{재산사항}}) 치환",
  sCus.includes("가구=2인 부부가구") && sCus.includes("주소=경기도 수원시 팔달구 효원로 200, 302호") &&
  sCus.includes("홍길동") && sCus.includes("금융재산"),
  `len=${sCus.length}`);

test("표준 상담일지: 연락처 제외 및 주민번호 앞 7자리 표기",
  !sStd.includes("연락처") && !sStd.includes("010-5555-7777") &&
  sStd.includes("600115-1 (1960.01.15생") && !sStd.includes("600115-1******"),
  "연락처 제외 + 7자리 표기 확인");

// 10. 소득재산신고서 이름 인식·소득액 없음: 성인(만18세 이상) '소득없음', 미성년자 별도 표기 생략
const noIncData = {
  applicant: { name: "홍길동", rrn: "600115-1234567", relation: "본인" },
  family: [
    { relation: "배우자", name: "김순희", rrn: "620320-2345678" },
    { relation: "자", name: "홍미성", rrn: "120510-3123456" }, // 만 14세 미성년자
  ],
  incomes: [{ memberName: "홍길동", category: "상시근로", amount: 1500000 }],
  incomeAssetMembers: ["홍길동", "김순희", "홍미성"],
  assets: [],
};
const sNoInc = generator.generateScript(noIncData, { style: "standard", consultDate: "2026-12-16", refDate });
test("소득재산신고서 무소득 가구원: 성인은 '소득없음' 표시, 미성년자는 표기 생략",
  sNoInc.includes("- 김순희: 소득없음") && !sNoInc.includes("- 홍미성: 소득없음") && !sNoInc.includes("홍미성: "),
  "성인 소득없음 / 미성년자 생략 일치");

// 11. 임대차계약서 다중 보증금 시 전환후 임대보증금·전환후 월임대료 우선 적용
const multiDepLease = `
공공임대주택 표준임대차계약서
임대보증금(원) : 12,000,000   월임대료(원) : 180,000
전환후 임대보증금(원) : 22,000,000   전환후 월임대료(원) : 125,000
임대차 계약기간 2025.01.01 ~ 2026.12.31
`;
const lpMulti = parsers.parseLeaseText(multiDepLease);
test("임대차계약서 다중 보증금: 전환후 임대보증금·전환후 월임대료 기준 적용",
  lpMulti.deposit === 22000000 && lpMulti.monthlyRent === 125000 && lpMulti.hasAfterConversion === true,
  JSON.stringify({ deposit: lpMulti.deposit, monthlyRent: lpMulti.monthlyRent }));

const multiDepTbl = `
계약(해약) 사실 확인원
임대보증금(원) 15,000,000 월임대료(원) 160,000
전환후 임대보증금(원)   전환후 월임대료(원)
28,000,000             95,000
`;
const lpMultiTbl = parsers.parseLeaseText(multiDepTbl);
test("임대차계약서 2줄 표: 전환후 임대보증금·전환후 월임대료 기준 적용",
  lpMultiTbl.deposit === 28000000 && lpMultiTbl.monthlyRent === 95000,
  JSON.stringify({ deposit: lpMultiTbl.deposit, monthlyRent: lpMultiTbl.monthlyRent }));

const garbledFactCert = `
계약(해약) 사실 확인원
임대차 (갱신)계약기간           계약체결일 (최초계약일)
2025.11.01 ~ 2027.10.31           2025.10.31 (2013.09.11)
ㅣ . 일대보증금(뭔)   13.763,000   딜임대료(원)   175.930
ㅣ 전환보증금(원)    3.000,000    지원글(원)          0
전환후 임매보즐금(원) 16.763,000| 、 전환추월 임대료(은) 155.930
`;
const lpGarbled = parsers.parseLeaseText(garbledFactCert);
test("LH 사실확인원 OCR 오인식(임매보즐금·전환추월·16.763,000·계약기간) 보정 파싱",
  lpGarbled.deposit === 16763000 && lpGarbled.monthlyRent === 155930 &&
  lpGarbled.contractPeriod === "2025.11.01 ~ 2027.10.31",
  JSON.stringify({ deposit: lpGarbled.deposit, monthlyRent: lpGarbled.monthlyRent, period: lpGarbled.contractPeriod }));

const passed = results.filter((r) => r.ok).length;
console.log(`\n== 단위 테스트 결과: ${passed}/${results.length} 통과 ==`);
process.exit(passed === results.length ? 0 : 1);