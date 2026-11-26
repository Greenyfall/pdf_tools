# -*- coding: utf-8 -*-
"""exe 실제 경로(NATIVE=window.native) 시뮬레이션 테스트: 원본 옆 저장 / 원본 덮어쓰기 / 덮어쓴 뒤 재작업"""
import os, sys, base64, json, subprocess
from playwright.sync_api import sync_playwright

HTML = "file:///home/claude/extracted_v109/app_src/src/index.html"
D = "/home/claude/e2e"; OUT = os.path.join(D, "out_native"); os.makedirs(OUT, exist_ok=True)
res = []
def check(n, c, d=""):
    res.append(c); print(("PASS " if c else "FAIL ") + n + (f"  ({d})" if d else ""))

fx = {f"C:\\t\\{f}": base64.b64encode(open(os.path.join(D, f), "rb").read()).decode()
      for f in ["enc_doc.pdf", "enc_doc2.pdf", "plain_doc.pdf", "enc_arc.zip"]}
INIT = """
(()=>{const b64=s=>{const bin=atob(s);const u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u;};
const FS=new Map();const SEED=%s;for(const k in SEED)FS.set(k.toLowerCase(),{p:k,d:b64(SEED[k])});
window.__FS=FS;window.__next=[];
window.native={
 pickFolder:async d=>"C:\\\\out",
 openPdf:async d=>window.__next[0]||null,
 openPdfs:async d=>window.__next.slice(),
 saveDialog:async d=>null,
 exists:async p=>FS.has(p.toLowerCase()),
 readFile:async p=>{const e=FS.get(p.toLowerCase());if(!e)throw new Error("없음 "+p);return new Uint8Array(e.d);},
 writeFile:async (p,d)=>{FS.set(p.toLowerCase(),{p,d:new Uint8Array(d)});return true;},
 openPath:async p=>"",
 join:(a,b)=>a.replace(/[\\\\/]+$/,"")+"\\\\"+b,
 pathForFile:f=>null};
window.__get=p=>{const e=FS.get(p.toLowerCase());if(!e)return null;let s="";const u=e.d;for(let i=0;i<u.length;i+=0x8000)s+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return btoa(s);};
})();""" % json.dumps(fx)

def pdf_state(b):
    p = os.path.join(OUT, "tmp.pdf"); open(p, "wb").write(b)
    r = subprocess.run(["node", "-e", """
const fs=require('fs');const code=fs.readFileSync('/home/claude/pdflib.js','utf8');const m={exports:{}};new Function('module','exports',code)(m,m.exports);
m.exports.PDFDocument.load(fs.readFileSync(process.argv[1])).then(d=>console.log('PLAIN',d.getPageCount())).catch(e=>console.log('ENC'));""", p],
        capture_output=True, text=True)
    return r.stdout.strip()

def get(page, path):
    s = page.evaluate("p=>window.__get(p)", path)
    return base64.b64decode(s) if s else None

def browse(page, paths):
    page.evaluate("ps=>{window.__next=ps;}", paths)
    page.click("#pwBrowse")
    page.wait_for_function("PW.items.length>0 && PW.items.every(i=>i.enc!==null)", timeout=30000)

def run(page):
    page.click("#pwRun")
    page.wait_for_function("!document.querySelector('#pwRun').disabled", timeout=60000)
    page.wait_for_timeout(300)

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox", "--allow-file-access-from-files"])
    page = b.new_page(); errs = []
    page.on("pageerror", lambda e: errs.append(str(e))); page.on("dialog", lambda d: d.accept())
    page.add_init_script(INIT)
    page.goto(HTML); page.wait_for_function("window.__ready===true", timeout=120000)
    check("NATIVE 모드 인식", page.evaluate("!!NATIVE"))

    # 1) 원본 옆에 해제본 저장
    page.evaluate("document.querySelector('#pwReset').click();openPw()")
    page.check("input[name=pwMode][value=remove]")
    browse(page, ["C:\\t\\enc_doc.pdf"])
    check("저장 위치 = 원본 폴더", page.input_value("#pwDst") == "C:\\t", page.input_value("#pwDst"))
    page.fill("#pwOld", "abcd1234"); run(page)
    out = get(page, "C:\\t\\enc_doc_암호해제.pdf")
    check("원본 옆에 _암호해제 저장", out is not None)
    if out: check("해제본 무암호·2쪽", pdf_state(out) == "PLAIN 2", pdf_state(out))
    check("원본은 그대로(암호 유지)", pdf_state(get(page, "C:\\t\\enc_doc.pdf")) == "ENC")
    check("'폴더 열기' 버튼 표시", page.locator("#pwOpenDir").count() == 1)

    # 2) 같은 이름 파일이 이미 있으면 덮어쓰기 확인 후 저장
    page.fill("#pwOld", "abcd1234"); run(page)
    check("기존 해제본 있을 때도 정상 처리", "암호를 해제한" in page.inner_text("#pwMsg"))

    # 3) 원본 덮어쓰기로 해제 → 상태 '암호 없음'
    page.evaluate("document.querySelector('#pwReset').click()")
    page.check("input[name=pwMode][value=remove]")
    browse(page, ["C:\\t\\enc_doc2.pdf"])
    page.check("#pwOverwrite"); page.fill("#pwOld", "abcd1234"); run(page)
    ov = get(page, "C:\\t\\enc_doc2.pdf")
    check("덮어쓰기 해제: 원본이 무암호로", pdf_state(ov) == "PLAIN 2", pdf_state(ov))
    check("덮어쓰기 해제 후 상태 enc=false", page.evaluate("PW.items[0].enc") is False)

    # 4) 이어서 같은 파일을 설정 모드로 → '암호 설정'(변경 아님), 현재 암호 불필요
    page.check("input[name=pwMode][value=set]")
    check("재작업: 버튼 '암호 설정'", page.inner_text("#pwRun").strip() == "암호 설정", page.inner_text("#pwRun"))
    check("재작업: 현재 암호칸 숨김", not page.is_visible("#pwOld"))
    page.fill("#pw1", "next5555"); page.fill("#pw2", "next5555"); run(page)
    check("재작업: 덮어쓰기로 다시 암호 걸림", pdf_state(get(page, "C:\\t\\enc_doc2.pdf")) == "ENC")
    check("재작업 결과 문구 '암호 설정됨'", "암호가 설정된" in page.inner_text("#pwMsg"), page.inner_text("#pwMsg")[:40])
    check("재작업 후 상태 enc=true", page.evaluate("PW.items[0].enc") is True)

    # 5) ZIP 해제 (NATIVE)
    page.evaluate("document.querySelector('#pwReset').click()")
    page.check("input[name=pwMode][value=remove]")
    browse(page, ["C:\\t\\enc_arc.zip"])
    page.fill("#pwOld", "abcd1234"); run(page)
    z = get(page, "C:\\t\\enc_arc_암호해제.zip")
    check("ZIP 해제 저장", z is not None)
    if z:
        zp = os.path.join(OUT, "z.zip"); open(zp, "wb").write(z)
        l = subprocess.run(["7z", "l", "-slt", zp], capture_output=True, text=True).stdout
        check("ZIP 무암호", "Encrypted = +" not in l)

    # 6) 회귀: NATIVE 변경 모드
    page.evaluate("document.querySelector('#pwReset').click()")
    browse(page, ["C:\\t\\enc_doc.pdf"])
    page.fill("#pwOld", "abcd1234"); page.fill("#pw1", "chg77777"); page.fill("#pw2", "chg77777"); run(page)
    c = get(page, "C:\\t\\enc_doc_암호변경.pdf")
    check("회귀: 변경본 저장·암호 걸림", c is not None and pdf_state(c) == "ENC")

    check("페이지 JS 오류 없음", not errs, "; ".join(errs)[:200])
    b.close()
print(f"\n== 결과: {sum(res)}/{len(res)} 통과 =="); sys.exit(0 if all(res) else 1)
