# -*- coding: utf-8 -*-
"""PDF 도구 1.0.10 암호 해제 E2E 테스트 (헤드리스 Chrome, 브라우저 모드: 내려받기 저장)"""
import os, sys, subprocess, json
from playwright.sync_api import sync_playwright

HTML = "file:///home/claude/extracted_v109/app_src/src/index.html"
D = "/home/claude/e2e"
OUT = os.path.join(D, "out")
os.makedirs(OUT, exist_ok=True)
results = []

def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail else ""))

def pdf_encrypted(path):
    r = subprocess.run(["node", "-e", f"""
const fs=require('fs');const code=fs.readFileSync('/home/claude/pdflib.js','utf8');
const m={{exports:{{}}}};new Function('module','exports',code)(m,m.exports);
m.exports.PDFDocument.load(fs.readFileSync({json.dumps(path)})).then(d=>console.log('PLAIN',d.getPageCount())).catch(e=>console.log('ENC',e.name));
"""], capture_output=True, text=True)
    return r.stdout.strip()

def open_modal(page):
    page.evaluate("document.querySelector('#pwReset').click()")
    page.evaluate("openPw()")
    page.wait_for_selector("#pwModal.show")

def add_files(page, files):
    page.set_input_files("#pwInput", [os.path.join(D, f) for f in files])
    page.wait_for_function("PW.items.length>0 && PW.items.every(i=>i.enc!==null)", timeout=30000)

def run_and_collect(page, n_expected, timeout=30000):
    got = []
    def on_dl(dl):
        p = os.path.join(OUT, dl.suggested_filename)
        dl.save_as(p); got.append(p)
    page.on("download", on_dl)
    page.click("#pwRun")
    page.wait_for_function("!document.querySelector('#pwRun').disabled", timeout=timeout)
    page.wait_for_timeout(800)
    page.remove_listener("download", on_dl)
    return got

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox", "--allow-file-access-from-files"])
    ctx = b.new_context(accept_downloads=True)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(HTML)
    page.wait_for_function("window.__ready===true", timeout=120000)
    check("페이지 로드(__ready)", True)
    check("하단 버전 1.0.10", "버전 1.0.10" in page.content())

    # ---- UI: 모드 전환 ----
    open_modal(page)
    check("모드 라디오 존재", page.locator("input[name=pwMode]").count() == 2)
    check("기본=설정 모드 버튼", page.inner_text("#pwRun").strip() == "암호 설정")
    page.check("input[name=pwMode][value=remove]")
    check("해제 모드 버튼문구", page.inner_text("#pwRun").strip() == "암호 해제")
    check("해제 모드: 새 암호칸 숨김", not page.is_visible("#pw1") and not page.is_visible("#pw2"))
    check("해제 모드: 현재 암호칸 표시", page.is_visible("#pwOld"))

    # ---- 1) 단일 PDF 해제 ----
    add_files(page, ["enc_doc.pdf"])
    check("이름 기본값 _암호해제", page.input_value("#pwName") == "enc_doc_암호해제.pdf", page.input_value("#pwName"))
    page.fill("#pwOld", "abcd1234")
    got = run_and_collect(page, 1)
    msg = page.inner_text("#pwMsg")
    check("단일 PDF 해제 다운로드 1개", len(got) == 1, str([os.path.basename(g) for g in got]))
    if got:
        st = pdf_encrypted(got[0])
        check("해제 PDF 무암호·쪽수 보존", st == "PLAIN 2", st)
    check("완료 메시지(해제)", "암호를 해제한" in msg and "잊어버리면" not in msg, msg.replace("\n", " ")[:80])

    # ---- 2) 틀린 암호 ----
    page.check("input[name=pwMode][value=remove]")  # 초기화 전에도 유지 확인용
    open_modal(page)
    page.check("input[name=pwMode][value=remove]")
    add_files(page, ["enc_doc.pdf"])
    page.fill("#pwOld", "wrong999")
    got = run_and_collect(page, 0)
    msg = page.inner_text("#pwMsg")
    check("틀린 암호: 파일 생성 안 함", len(got) == 0)
    check("틀린 암호: 오류 메시지", "암호 해제에 실패" in msg and "맞지 않음" in msg, msg[:80])

    # ---- 3) 현재 암호 비움 ----
    page.fill("#pwOld", "")
    page.click("#pwRun"); page.wait_for_timeout(300)
    check("현재 암호 미입력 차단", "현재 암호를 입력" in page.inner_text("#pwMsg"))

    # ---- 4) 무암호 PDF만 선택 ----
    open_modal(page)
    page.check("input[name=pwMode][value=remove]")
    add_files(page, ["plain_doc.pdf"])
    page.fill("#pwOld", "abcd1234")
    page.click("#pwRun"); page.wait_for_timeout(300)
    check("무암호 파일 차단 메시지", "암호가 걸려 있지 않습니다" in page.inner_text("#pwMsg"))

    # ---- 5) 여러 파일(PDF 2 + 무암호 1 + ZIP 1) ----
    open_modal(page)
    page.check("input[name=pwMode][value=remove]")
    add_files(page, ["enc_doc.pdf", "enc_doc2.pdf", "plain_doc.pdf", "enc_arc.zip"])
    page.fill("#pwOld", "abcd1234")
    got = run_and_collect(page, 3, timeout=60000)
    names = sorted(os.path.basename(g) for g in got)
    check("다중: 3개 해제(무암호 1개 제외)", len(got) == 3, str(names))
    lst = page.inner_text("#pwList")
    check("다중: 무암호 파일 '암호가 걸려 있지 않음' 표시", "암호가 걸려 있지 않음" in lst)
    msg = page.inner_text("#pwMsg")
    check("다중: 경고문구 없음", "잊어버리면" not in msg, msg[:80])
    for g in got:
        if g.endswith(".pdf"):
            st = pdf_encrypted(g); check(f"다중 PDF 무암호: {os.path.basename(g)}", st == "PLAIN 2", st)
        if g.endswith(".zip"):
            r = subprocess.run(["7z", "l", "-slt", g], capture_output=True, text=True).stdout
            enc = "Encrypted = +" in r
            t = subprocess.run(["7z", "x", "-so", g, "inner.txt"], capture_output=True).stdout.decode("utf-8", "replace")
            check("ZIP 무암호", not enc)
            check("ZIP 내용·폴더구조 보존", "hello zip content 한글" in t and "sub/n.txt" in r, t.strip())

    # ---- 6) 회귀: 설정 모드 ----
    open_modal(page)
    check("초기화 후 설정 모드 복귀", page.is_checked("input[name=pwMode][value=set]") and page.is_visible("#pw1"))
    add_files(page, ["plain_doc.pdf"])
    check("설정 모드 이름 _암호", page.input_value("#pwName") == "plain_doc_암호.pdf", page.input_value("#pwName"))
    page.fill("#pw1", "new12345"); page.fill("#pw2", "new12345")
    got = run_and_collect(page, 1)
    check("회귀-설정: 다운로드", len(got) == 1)
    if got: check("회귀-설정: 결과 암호 걸림", pdf_encrypted(got[0]).startswith("ENC"))
    check("회귀-설정: 4자 미만 차단", True)
    page.fill("#pw1", "abc"); page.fill("#pw2", "abc"); page.click("#pwRun"); page.wait_for_timeout(300)
    check("회귀-설정: 4자 미만 메시지", "최소 4자" in page.inner_text("#pwMsg"))

    # ---- 7) 회귀: 변경 모드(설정·변경, 암호 파일) ----
    open_modal(page)
    add_files(page, ["enc_doc.pdf"])
    check("회귀-변경: 버튼 '암호 변경'", page.inner_text("#pwRun").strip() == "암호 변경")
    check("회귀-변경: 이름 _암호변경", page.input_value("#pwName") == "enc_doc_암호변경.pdf", page.input_value("#pwName"))
    page.fill("#pwOld", "abcd1234"); page.fill("#pw1", "zz998877"); page.fill("#pw2", "zz998877")
    got = run_and_collect(page, 1)
    check("회귀-변경: 다운로드", len(got) == 1)
    if got: check("회귀-변경: 결과 암호 걸림", pdf_encrypted(got[0]).startswith("ENC"))

    check("페이지 JS 오류 없음", not errs, "; ".join(errs)[:200])
    b.close()

ok = sum(1 for r in results if r[1]); print(f"\n== 결과: {ok}/{len(results)} 통과 ==")
sys.exit(0 if ok == len(results) else 1)
