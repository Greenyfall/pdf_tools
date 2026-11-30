# -*- coding: utf-8 -*-
"""PDF 병합(1.0.13) 테스트용 PDF 만들기 → tests/out_merge/"""
import os
D=os.path.join(os.path.dirname(os.path.abspath(__file__)),"out_merge");os.makedirs(D,exist_ok=True);os.chdir(D)
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4, landscape
import pikepdf
def mk(fn,label,n,size=A4):
    c=canvas.Canvas(fn,pagesize=size)
    for i in range(1,n+1):
        c.setFont("Helvetica",40);c.drawString(100,400,f"{label}{i}");c.showPage()
    c.save()
mk("a.pdf","A",3); mk("b.pdf","B",2,landscape(A4)); mk("c_plain.pdf","C",4); mk("d_plain.pdf","D",2); mk("e_plain.pdf","E",2)
with pikepdf.open("c_plain.pdf") as p: p.save("c_enc.pdf",encryption=pikepdf.Encryption(user="1234",owner="1234",R=6))
with pikepdf.open("d_plain.pdf") as p: p.save("d_owner.pdf",encryption=pikepdf.Encryption(user="",owner="ownerpw",R=4,allow=pikepdf.Permissions(modify_other=False)))
with pikepdf.open("e_plain.pdf") as p: p.save("e_rc4.pdf",encryption=pikepdf.Encryption(user="abcd",owner="abcd",R=3,metadata=False,aes=False))
open("not.pdf","wb").write(b"hello not a pdf")
