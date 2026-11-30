# -*- coding: utf-8 -*-
"""PDF 도구 1.0.13 PDF 병합 E2E 테스트 (헤드리스 Chrome: exe 경로 모의 + 브라우저 경로)"""
import asyncio, base64, json, os, sys, io
from playwright.async_api import async_playwright
from pypdf import PdfReader

# 사용: python mk_merge.py && python run_merge.py   (HTML 경로는 PDFTOOL_HTML로 바꿀 수 있음)
HERE = os.path.dirname(os.path.abspath(__file__))
HTML = "file://" + os.environ.get("PDFTOOL_HTML", os.path.join(HERE, "..", "app", "src", "index.html"))
T = os.path.join(HERE, "out_merge")
R = []
def ck(name, cond, info=""):
    R.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (("  -- " + str(info)) if not cond else ""))

def texts(b):
    r = PdfReader(io.BytesIO(b))
    return [p.extract_text().strip() for p in r.pages], r.is_encrypted

MOCK = """
(()=>{const files=%s;const b64=s=>{const bin=atob(s);const u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u;};
window.__written={};window.__saveAns=null;window.__saveDefs=[];
window.native={pickFolder:async()=>"/out",openPdf:async()=>null,openPdfs:async()=>window.__open||[],
 saveDialog:async d=>{window.__saveDefs.push(d);return window.__saveAns;},exists:async p=>!!window.__written[p],
 readFile:async p=>{if(window.__written[p])return window.__written[p];return b64(files[p]);},
 writeFile:async(p,d)=>{window.__written[p]=new Uint8Array(d);return true;},openPath:async p=>{window.__opened=p;},
 join:(a,b)=>a.replace(/[\\\\/]$/,"")+"\\\\"+b,pathForFile:f=>null};})();
"""

async def main():
    files = {}
    for n in ["a.pdf","b.pdf","c_enc.pdf","d_owner.pdf","e_rc4.pdf","not.pdf"]:
        files["C:\\in\\" + n] = base64.b64encode(open(f"{T}/{n}","rb").read()).decode()
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
        # ===== exe 경로 (window.native 모의) =====
        ctx = await br.new_context(); pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await ctx.add_init_script(MOCK % json.dumps(files))
        await pg.goto(HTML); await pg.wait_for_function("window.__ready===true", timeout=60000)
        ck("헤더에 PDF 병합 버튼", await pg.locator("#openMg").is_visible())
        ck("하단 버전 1.0.13", "버전 1.0.13 · 최종 수정 2026-11-27" in await pg.inner_text("footer"))
        await pg.click("#openMg")
        ck("병합 창 열림", await pg.locator("#mgModal").is_visible())
        ck("빈 목록 안내", await pg.locator("#mgEmpty").is_visible())
        ck("빈 목록이면 병합 버튼 비활성", await pg.locator("#mgRun").is_disabled())
        ck("1단계 PDF 없으면 가져오기 숨김", not await pg.locator("#mgUseLoaded").is_visible())
        # 쪽 지정 해석
        cases = await pg.evaluate("""()=>[mgParse('',3),mgParse('1-3, 5',5),mgParse('4-',6),mgParse('-2',5),mgParse('3,1,2',3),mgParse('3-1',3),mgParse('1 - 2',3),mgParse('9',3),mgParse('a',3),mgParse('0',3),mgParse(' , ',3)]""")
        ck("쪽 지정: 비우면 전체", cases[0].get("pages")==[1,2,3])
        ck("쪽 지정: 1-3, 5", cases[1].get("pages")==[1,2,3,5])
        ck("쪽 지정: 4- (끝까지)", cases[2].get("pages")==[4,5,6])
        ck("쪽 지정: -2", cases[3].get("pages")==[1,2])
        ck("쪽 지정: 적은 순서 유지", cases[4].get("pages")==[3,1,2])
        ck("쪽 지정: 거꾸로 3-1", cases[5].get("pages")==[3,2,1])
        ck("쪽 지정: 띄어쓰기 1 - 2", cases[6].get("pages")==[1,2])
        ck("쪽 지정: 범위 밖 오류", "err" in cases[7] and "pages" not in cases[7])
        ck("쪽 지정: 글자 오류", "err" in cases[8])
        ck("쪽 지정: 0 오류", "err" in cases[9])
        ck("쪽 지정: 쉼표만 오류", "err" in cases[10])
        # 파일 추가 (찾아보기 = openPdfs)
        await pg.evaluate("window.__open=['C:\\\\in\\\\a.pdf','C:\\\\in\\\\b.pdf','C:\\\\in\\\\not.pdf']")
        await pg.click("#mgAdd")
        await pg.wait_for_function("MG.items.length===2", timeout=20000)
        await pg.wait_for_timeout(200)
        ck("PDF 아닌 파일 안내", "not.pdf" in await pg.inner_text("#mgMsg"))
        ck("쪽수 표시 3쪽/2쪽", await pg.evaluate("MG.items.map(i=>i.pages).join()") == "3,2")
        ck("기본 파일명 a_병합.pdf", await pg.input_value("#mgName") == "a_병합.pdf")
        ck("합계 5쪽", "5쪽" in await pg.inner_text("#mgSum"))
        ck("2개면 병합 버튼 활성", await pg.locator("#mgRun").is_enabled())
        # 같은 파일 다시 추가 → 중복 허용(같은 파일 두 번 넣기 가능)여부 확인만
        # 암호 PDF (AES-256)
        await pg.evaluate("window.__open=['C:\\\\in\\\\c_enc.pdf']")
        await pg.click("#mgAdd")
        await pg.wait_for_selector("#opwModal.show", timeout=10000)
        ck("암호 창 문구에 PDF 병합", "PDF 병합" in await pg.inner_text("#opwText"))
        await pg.fill("#opwInput", "wrong"); await pg.click("#opwOk")
        await pg.wait_for_function("document.querySelector('#opwMsg').textContent.includes('맞지 않')", timeout=10000)
        ck("틀린 암호 다시 물음", True)
        await pg.fill("#opwInput", "1234"); await pg.click("#opwOk")
        await pg.wait_for_function("MG.items.length===3", timeout=10000)
        ck("암호 PDF 추가·🔑 표시", await pg.evaluate("MG.items[2].enc&&MG.items[2].pages===4") and "🔑" in await pg.inner_text("#mgTbl"))
        # 권한 암호만 걸린 PDF, RC4 암호 PDF
        await pg.evaluate("window.__open=['C:\\\\in\\\\d_owner.pdf','C:\\\\in\\\\e_rc4.pdf']")
        await pg.click("#mgAdd")
        await pg.wait_for_selector("#opwModal.show", timeout=10000)
        ck("권한 암호 PDF는 묻지 않고 RC4만 물음", "e_rc4.pdf" in await pg.inner_text("#opwText"))
        await pg.fill("#opwInput", "abcd"); await pg.press("#opwInput", "Enter")
        await pg.wait_for_function("MG.items.length===5", timeout=10000)
        ck("5개 추가", True)
        # 순서 바꾸기
        await pg.click("#mgTbl tbody tr:nth-child(1) button[data-a=down]")
        ck("▼ 내리기", await pg.evaluate("MG.items.map(i=>i.name).slice(0,2).join()") == "b.pdf,a.pdf")
        ck("기본 이름이 첫 파일 따라감", await pg.input_value("#mgName") == "b_병합.pdf")
        await pg.click("#mgTbl tbody tr:nth-child(2) button[data-a=up]")
        ck("▲ 올리기", await pg.evaluate("MG.items.map(i=>i.name).slice(0,2).join()") == "a.pdf,b.pdf")
        ck("첫 줄 ▲ 비활성", await pg.locator("#mgTbl tbody tr:nth-child(1) button[data-a=up]").is_disabled())
        # 끌어서 순서 바꾸기 (e_rc4를 맨 앞으로)
        src = pg.locator("#mgTbl tbody tr:nth-child(5) td.no"); dst = pg.locator("#mgTbl tbody tr:nth-child(1) td.nm")
        await src.drag_to(dst, target_position={"x":5,"y":2})
        ck("끌어서 순서 바꾸기", await pg.evaluate("MG.items.map(i=>i.name).join()") == "e_rc4.pdf,a.pdf,b.pdf,c_enc.pdf,d_owner.pdf", await pg.evaluate("MG.items.map(i=>i.name).join()"))
        await pg.evaluate("mgMove(MG.items[0].id,MG.items[4].id,true)")
        ck("끌기 함수로 맨 뒤로", await pg.evaluate("MG.items.map(i=>i.name).join()") == "a.pdf,b.pdf,c_enc.pdf,d_owner.pdf,e_rc4.pdf")
        # 쪽 지정
        rows = pg.locator("#mgTbl td.rg input")
        await rows.nth(0).fill("3,1"); await rows.nth(2).fill("2-3"); await rows.nth(3).fill("-1"); await rows.nth(4).fill("9")
        ck("잘못된 쪽 지정 빨간 표시", "bad" in (await rows.nth(4).get_attribute("class") or ""))
        ck("합계에 확인할 파일 표시", "확인할 파일 1개" in await pg.inner_text("#mgSum"))
        await pg.click("#mgRun")
        ck("잘못된 쪽 지정이면 저장 안 함", "e_rc4.pdf" in await pg.inner_text("#mgMsg") and await pg.evaluate("window.__saveDefs.length")==0)
        await rows.nth(4).fill("2")
        ck("합계 2+2+2+1+1=8쪽", "8쪽" in await pg.inner_text("#mgSum"), await pg.inner_text("#mgSum"))
        # 저장 취소
        await pg.evaluate("window.__saveAns=null"); await pg.click("#mgRun"); await pg.wait_for_timeout(300)
        ck("저장 창 취소 시 아무것도 안 씀", await pg.evaluate("Object.keys(window.__written).length")==0)
        ck("저장 창 기본 경로 = 첫 파일 폴더", await pg.evaluate("window.__saveDefs[0]") == "C:\\in\\a_병합.pdf", await pg.evaluate("window.__saveDefs[0]"))
        # 원본과 같은 이름
        await pg.evaluate("window.__saveAns='C:\\\\in\\\\A.PDF'"); await pg.click("#mgRun"); await pg.wait_for_timeout(300)
        ck("원본과 같은 파일에 저장 막음", "원본 파일과 같은" in await pg.inner_text("#mgMsg") and await pg.evaluate("Object.keys(window.__written).length")==0)
        # 저장 (확장자 없이)
        await pg.evaluate("window.__saveAns='D:\\\\out\\\\합친결과'"); await pg.click("#mgRun")
        await pg.wait_for_function("document.querySelector('#mgMsg').textContent.includes('저장했습니다')||document.querySelector('#mgMsg').textContent.includes('실패')", timeout=30000)
        msg = await pg.inner_text("#mgMsg")
        ck("병합 저장 완료", "8쪽" in msg and "D:\\out\\합친결과.pdf" in msg, msg)
        ck("암호 없이 합쳐졌다는 안내", "암호 없이" in msg)
        ck("폴더 열기 버튼", await pg.locator("#mgOpenDir").is_visible())
        await pg.click("#mgOpenDir"); ck("폴더 열기 경로", await pg.evaluate("window.__opened") == "D:\\out")
        b = bytes(await pg.evaluate("Array.from(window.__written['D:\\\\out\\\\합친결과.pdf'])"))
        tx, enc = texts(b)
        ck("결과 쪽 순서·내용", tx == ["A3","A1","B1","B2","C2","C3","D1","E2"], tx)
        ck("결과 파일 암호 없음", not enc)
        r = PdfReader(io.BytesIO(b))
        ck("가로 쪽 유지", float(r.pages[2].mediabox.width) > float(r.pages[2].mediabox.height))
        ck("버튼 원래대로", await pg.inner_text("#mgRun") == "병합하여 저장" and await pg.locator("#mgAdd").is_enabled())
        # 파일명 직접 입력 유지
        await pg.fill("#mgName", "내이름")
        await pg.click("#mgTbl tbody tr:nth-child(1) button[data-a=down]")
        ck("직접 입력한 이름은 순서 바꿔도 유지", await pg.input_value("#mgName") == "내이름")
        await pg.evaluate("window.__saveDefs=[];window.__saveAns=null"); await pg.click("#mgRun"); await pg.wait_for_timeout(200)
        ck("입력 이름에 .pdf 붙여 저장 창에 전달", await pg.evaluate("window.__saveDefs[0]") == "C:\\in\\내이름.pdf", await pg.evaluate("window.__saveDefs[0]"))
        await pg.click("#mgNameReset"); ck("기본값 버튼", await pg.input_value("#mgName") == "b_병합.pdf")
        # 빼기, 비우기
        await pg.click("#mgTbl tbody tr:nth-child(1) button[data-a=del]")
        ck("× 빼기", await pg.evaluate("MG.items.length")==4)
        await pg.click("#mgClear")
        ck("목록 비우기", await pg.evaluate("MG.items.length")==0 and await pg.locator("#mgRun").is_disabled())
        # 1개만
        await pg.evaluate("window.__open=['C:\\\\in\\\\a.pdf']"); await pg.click("#mgAdd"); await pg.wait_for_function("MG.items.length===1")
        ck("1개면 병합 비활성", await pg.locator("#mgRun").is_disabled())
        # Esc
        await pg.evaluate("window.__open=['C:\\\\in\\\\c_enc.pdf']"); await pg.evaluate("OPW.last=''"); await pg.click("#mgAdd")
        await pg.wait_for_selector("#opwModal.show")
        await pg.keyboard.press("Escape")
        await pg.wait_for_timeout(200)
        ck("암호 창에서 Esc → 암호 창만 닫힘", not await pg.locator("#opwModal").is_visible() and await pg.locator("#mgModal").is_visible())
        ck("건너뛴 파일 안내", "암호 입력 안 함" in await pg.inner_text("#mgMsg"))
        await pg.keyboard.press("Escape"); await pg.wait_for_timeout(100)
        ck("Esc로 병합 창 닫힘", not await pg.locator("#mgModal").is_visible())
        # 1단계 PDF 가져오기 (암호 자동)
        await pg.set_input_files("#pdfInput", [f"{T}/a.pdf", f"{T}/c_enc.pdf"])
        await pg.wait_for_selector("#opwModal.show"); await pg.fill("#opwInput","1234"); await pg.click("#opwOk")
        await pg.wait_for_function("FILES.length===2", timeout=20000)
        await pg.evaluate("OPW.last=''")
        await pg.click("#openMg")
        ck("1단계 PDF 있으면 가져오기 표시", await pg.locator("#mgUseLoaded").is_visible())
        await pg.click("#mgClear"); await pg.click("#mgUseLoaded")
        await pg.wait_for_function("MG.items.length===2", timeout=10000)
        ck("1단계 암호로 자동 열림(암호 창 안 뜸)", not await pg.locator("#opwModal").is_visible() and await pg.evaluate("MG.items[1].enc"))
        await pg.evaluate("window.__saveAns='D:\\\\out\\\\s1.pdf'"); await pg.click("#mgRun")
        await pg.wait_for_function("document.querySelector('#mgMsg').textContent.includes('저장했습니다')||document.querySelector('#mgMsg').textContent.includes('실패')", timeout=30000)
        tx,_ = texts(bytes(await pg.evaluate("Array.from(window.__written['D:\\\\out\\\\s1.pdf'])")))
        ck("1단계 PDF 병합 결과", tx == ["A1","A2","A3","C1","C2","C3","C4"], tx)
        await pg.keyboard.press("Escape")
        # 회귀: 다른 창
        await pg.click("#openVw"); ck("회귀: 미리보기 창", await pg.locator("#vwModal").is_visible()); await pg.keyboard.press("Escape")
        await pg.click("#openPw"); ck("회귀: 암호 창", await pg.locator("#pwModal").is_visible()); await pg.keyboard.press("Escape")
        await pg.click("#openFm"); ck("회귀: 서식 관리 창", await pg.locator("#fmModal").is_visible()); await pg.click("#fmCancel")
        ck("회귀: 1단계 목록 유지", await pg.evaluate("FILES.length")==2)
        ck("exe 경로 JS 오류 없음", not errs, errs)
        await ctx.close()

        # ===== 브라우저 경로 (내려받기) =====
        ctx = await br.new_context(accept_downloads=True); pg = await ctx.new_page(); errs2=[]
        pg.on("pageerror", lambda e: errs2.append(str(e)))
        await ctx.add_init_script("delete window.showSaveFilePicker;")
        await pg.goto(HTML); await pg.wait_for_function("window.__ready===true", timeout=60000)
        await pg.click("#openMg")
        await pg.set_input_files("#mgInput", [f"{T}/b.pdf", f"{T}/a.pdf"])
        await pg.wait_for_function("MG.items.length===2", timeout=20000)
        # 끌어다 놓기로 추가 (DataTransfer)
        await pg.evaluate("""async()=>{const r=await fetch('data:application/pdf;base64,%s');const f=new File([await r.blob()],'d_owner.pdf',{type:'application/pdf'});
          const dt=new DataTransfer();dt.items.add(f);const dl=document.querySelector('#mgModal .dialog');
          dl.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true}));dl.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));}""" % files["C:\\in\\d_owner.pdf"])
        await pg.wait_for_function("MG.items.length===3", timeout=10000)
        ck("브라우저: 끌어다 놓기 추가", True)
        async with pg.expect_download() as dl:
            await pg.click("#mgRun")
        d = await dl.value
        ck("브라우저: 내려받기 이름", d.suggested_filename == "b_병합.pdf", d.suggested_filename)
        tx,enc = texts(open(await d.path(),"rb").read())
        ck("브라우저: 결과 내용", tx == ["B1","B2","A1","A2","A3","D1","D2"], tx)
        await pg.wait_for_timeout(200)
        ck("브라우저: 완료 문구", "7쪽" in await pg.inner_text("#mgMsg"))
        ck("브라우저: 폴더 열기 버튼 없음", await pg.locator("#mgOpenDir").count()==0)
        ck("브라우저 JS 오류 없음", not errs2, errs2)
        await br.close()
    n = sum(1 for _,ok in R if ok); print(f"\n{n}/{len(R)} 통과")
asyncio.run(main())
