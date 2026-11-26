"""
PDF 암호 도구 (오프라인 / 단독 실행용)

- [암호 설정] PDF에 암호를 걸어 '파일명_암호.pdf'로 저장
- [암호 해제] 현재 암호를 입력해 암호를 제거(초기화)하고 '파일명_암호해제.pdf'로 저장
- 암호는 최소 4자 이상, AES-256 암호화 사용, 인터넷 연결 불필요
- 원본 파일은 변경하지 않고 항상 새 파일로 저장

※ 암호 해제는 '현재 암호를 아는' PDF만 처리합니다. (모르는 암호를 푸는 기능이 아닙니다.)

의존 패키지: pypdf, cryptography  (exe 빌드 시 자동 포함)
"""
import os
import sys

from pypdf import PdfReader, PdfWriter

MIN_PASSWORD_LENGTH = 4


def encrypt_pdf(src_path: str, dst_path: str, password: str) -> None:
    """src_path의 PDF를 password로 암호화하여 dst_path에 저장."""
    if len(password) < MIN_PASSWORD_LENGTH:
        raise ValueError(f"암호는 최소 {MIN_PASSWORD_LENGTH}자 이상이어야 합니다.")
    if os.path.abspath(src_path) == os.path.abspath(dst_path):
        raise ValueError("원본과 같은 파일로는 저장할 수 없습니다.")

    reader = PdfReader(src_path)
    if reader.is_encrypted:
        raise ValueError("이미 암호가 설정된 PDF 파일입니다.")

    writer = PdfWriter(clone_from=reader)  # 페이지, 북마크, 메타데이터 유지
    writer.encrypt(user_password=password, owner_password=password, algorithm="AES-256")

    with open(dst_path, "wb") as f:
        writer.write(f)


def decrypt_pdf(src_path: str, dst_path: str, password: str) -> None:
    """src_path의 암호 PDF를 password로 열어 암호를 제거하고 dst_path에 저장."""
    if os.path.abspath(src_path) == os.path.abspath(dst_path):
        raise ValueError("원본과 같은 파일로는 저장할 수 없습니다.")

    reader = PdfReader(src_path)
    if not reader.is_encrypted:
        raise ValueError("암호가 설정되어 있지 않은 PDF 파일입니다.")

    if reader.decrypt(password) == 0:  # 0 = 복호화 실패(암호 불일치)
        raise ValueError("암호가 올바르지 않습니다.")

    writer = PdfWriter(clone_from=reader)  # 암호화하지 않고 저장 → 암호 제거
    with open(dst_path, "wb") as f:
        writer.write(f)


def default_output_path(src_path: str) -> str:
    base, _ = os.path.splitext(src_path)
    return base + "_암호.pdf"


def default_decrypt_path(src_path: str) -> str:
    base, _ = os.path.splitext(src_path)
    return base + "_암호해제.pdf"


# ----------------------------------------------------------------------
# GUI
# ----------------------------------------------------------------------
def run_gui() -> None:
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk

    root = tk.Tk()
    root.title("PDF 암호 도구")
    root.resizable(False, False)

    pad = {"padx": 8, "pady": 5}
    nb = ttk.Notebook(root)
    nb.grid(row=0, column=0, padx=12, pady=12)

    # ------------------------------------------------------------------
    # 탭 1: 암호 설정
    # ------------------------------------------------------------------
    enc_frm = ttk.Frame(nb, padding=12)
    nb.add(enc_frm, text="  암호 설정  ")

    src_var = tk.StringVar()
    dst_var = tk.StringVar()
    pw_var = tk.StringVar()
    pw2_var = tk.StringVar()
    show_var = tk.BooleanVar(value=False)
    status_var = tk.StringVar(value="PDF 파일을 선택하세요.")

    def choose_src():
        path = filedialog.askopenfilename(
            title="PDF 파일 선택", filetypes=[("PDF 파일", "*.pdf")]
        )
        if path:
            src_var.set(path)
            dst_var.set(default_output_path(path))
            status_var.set("암호를 입력하세요.")

    def choose_dst():
        initial = dst_var.get() or "output.pdf"
        path = filedialog.asksaveasfilename(
            title="저장할 위치",
            defaultextension=".pdf",
            initialfile=os.path.basename(initial),
            initialdir=os.path.dirname(initial) or None,
            filetypes=[("PDF 파일", "*.pdf")],
        )
        if path:
            dst_var.set(path)

    def toggle_show():
        ch = "" if show_var.get() else "*"
        pw_entry.config(show=ch)
        pw2_entry.config(show=ch)

    def run_encrypt():
        src, dst = src_var.get().strip(), dst_var.get().strip()
        pw, pw2 = pw_var.get(), pw2_var.get()

        if not src or not os.path.isfile(src):
            messagebox.showwarning("확인", "PDF 파일을 선택해 주세요.")
            return
        if not dst:
            messagebox.showwarning("확인", "저장할 위치를 지정해 주세요.")
            return
        if len(pw) < MIN_PASSWORD_LENGTH:
            messagebox.showwarning(
                "확인", f"암호는 최소 {MIN_PASSWORD_LENGTH}자 이상이어야 합니다."
            )
            return
        if pw != pw2:
            messagebox.showwarning("확인", "암호와 암호 확인이 일치하지 않습니다.")
            return

        try:
            status_var.set("처리 중...")
            root.update_idletasks()
            encrypt_pdf(src, dst, pw)
        except Exception as e:  # noqa: BLE001
            status_var.set("실패")
            messagebox.showerror("오류", f"암호 설정에 실패했습니다.\n\n{e}")
            return

        status_var.set("완료")
        messagebox.showinfo(
            "완료",
            f"암호가 설정된 파일을 저장했습니다.\n\n{dst}\n\n"
            "※ 암호를 잊어버리면 복구할 수 없으니 꼭 기억해 두세요.",
        )
        pw_var.set("")
        pw2_var.set("")

    ttk.Label(enc_frm, text="원본 PDF").grid(row=0, column=0, sticky="w", **pad)
    ttk.Entry(enc_frm, textvariable=src_var, width=48, state="readonly").grid(row=0, column=1, **pad)
    ttk.Button(enc_frm, text="찾아보기", command=choose_src).grid(row=0, column=2, **pad)

    ttk.Label(enc_frm, text="저장 위치").grid(row=1, column=0, sticky="w", **pad)
    ttk.Entry(enc_frm, textvariable=dst_var, width=48).grid(row=1, column=1, **pad)
    ttk.Button(enc_frm, text="변경", command=choose_dst).grid(row=1, column=2, **pad)

    ttk.Label(enc_frm, text=f"암호 (최소 {MIN_PASSWORD_LENGTH}자)").grid(row=2, column=0, sticky="w", **pad)
    pw_entry = ttk.Entry(enc_frm, textvariable=pw_var, width=48, show="*")
    pw_entry.grid(row=2, column=1, **pad)

    ttk.Label(enc_frm, text="암호 확인").grid(row=3, column=0, sticky="w", **pad)
    pw2_entry = ttk.Entry(enc_frm, textvariable=pw2_var, width=48, show="*")
    pw2_entry.grid(row=3, column=1, **pad)

    ttk.Checkbutton(enc_frm, text="암호 보이기", variable=show_var, command=toggle_show).grid(
        row=4, column=1, sticky="w", **pad
    )

    ttk.Button(enc_frm, text="암호 설정", command=run_encrypt).grid(row=5, column=1, sticky="ew", **pad)
    ttk.Label(enc_frm, textvariable=status_var, foreground="#555").grid(
        row=6, column=0, columnspan=3, sticky="w", **pad
    )

    # ------------------------------------------------------------------
    # 탭 2: 암호 해제(초기화)
    # ------------------------------------------------------------------
    dec_frm = ttk.Frame(nb, padding=12)
    nb.add(dec_frm, text="  암호 해제(초기화)  ")

    dsrc_var = tk.StringVar()
    ddst_var = tk.StringVar()
    dpw_var = tk.StringVar()
    dshow_var = tk.BooleanVar(value=False)
    dstatus_var = tk.StringVar(value="암호가 걸린 PDF 파일을 선택하세요.")

    def choose_dsrc():
        path = filedialog.askopenfilename(
            title="암호 PDF 선택", filetypes=[("PDF 파일", "*.pdf")]
        )
        if path:
            dsrc_var.set(path)
            ddst_var.set(default_decrypt_path(path))
            dstatus_var.set("현재 암호를 입력하세요.")

    def choose_ddst():
        initial = ddst_var.get() or "output.pdf"
        path = filedialog.asksaveasfilename(
            title="저장할 위치",
            defaultextension=".pdf",
            initialfile=os.path.basename(initial),
            initialdir=os.path.dirname(initial) or None,
            filetypes=[("PDF 파일", "*.pdf")],
        )
        if path:
            ddst_var.set(path)

    def toggle_dshow():
        dpw_entry.config(show="" if dshow_var.get() else "*")

    def run_decrypt():
        src, dst = dsrc_var.get().strip(), ddst_var.get().strip()
        pw = dpw_var.get()

        if not src or not os.path.isfile(src):
            messagebox.showwarning("확인", "암호 PDF 파일을 선택해 주세요.")
            return
        if not dst:
            messagebox.showwarning("확인", "저장할 위치를 지정해 주세요.")
            return
        if not pw:
            messagebox.showwarning("확인", "현재 암호를 입력해 주세요.")
            return

        try:
            dstatus_var.set("처리 중...")
            root.update_idletasks()
            decrypt_pdf(src, dst, pw)
        except Exception as e:  # noqa: BLE001
            dstatus_var.set("실패")
            messagebox.showerror("오류", f"암호 해제에 실패했습니다.\n\n{e}")
            return

        dstatus_var.set("완료")
        messagebox.showinfo(
            "완료",
            f"암호를 제거한 파일을 저장했습니다.\n\n{dst}",
        )
        dpw_var.set("")

    ttk.Label(dec_frm, text="암호 PDF").grid(row=0, column=0, sticky="w", **pad)
    ttk.Entry(dec_frm, textvariable=dsrc_var, width=48, state="readonly").grid(row=0, column=1, **pad)
    ttk.Button(dec_frm, text="찾아보기", command=choose_dsrc).grid(row=0, column=2, **pad)

    ttk.Label(dec_frm, text="저장 위치").grid(row=1, column=0, sticky="w", **pad)
    ttk.Entry(dec_frm, textvariable=ddst_var, width=48).grid(row=1, column=1, **pad)
    ttk.Button(dec_frm, text="변경", command=choose_ddst).grid(row=1, column=2, **pad)

    ttk.Label(dec_frm, text="현재 암호").grid(row=2, column=0, sticky="w", **pad)
    dpw_entry = ttk.Entry(dec_frm, textvariable=dpw_var, width=48, show="*")
    dpw_entry.grid(row=2, column=1, **pad)

    ttk.Checkbutton(dec_frm, text="암호 보이기", variable=dshow_var, command=toggle_dshow).grid(
        row=3, column=1, sticky="w", **pad
    )

    ttk.Button(dec_frm, text="암호 해제", command=run_decrypt).grid(row=4, column=1, sticky="ew", **pad)
    ttk.Label(
        dec_frm,
        text="※ 현재 암호를 아는 파일만 처리됩니다. (모르는 암호를 푸는 기능이 아닙니다.)",
        foreground="#555",
        wraplength=430,
        justify="left",
    ).grid(row=5, column=0, columnspan=3, sticky="w", **pad)
    ttk.Label(dec_frm, textvariable=dstatus_var, foreground="#555").grid(
        row=6, column=0, columnspan=3, sticky="w", **pad
    )

    root.mainloop()


# ----------------------------------------------------------------------
# CLI 겸용
#   암호 설정 :  pdf_password.py 입력.pdf 암호 [출력.pdf]
#   암호 해제 :  pdf_password.py -d 입력.pdf 암호 [출력.pdf]
# ----------------------------------------------------------------------
if __name__ == "__main__":
    args = sys.argv[1:]

    if args and args[0] in ("-d", "--decrypt"):
        rest = args[1:]
        if len(rest) >= 2:
            src, pw = rest[0], rest[1]
            dst = rest[2] if len(rest) >= 3 else default_decrypt_path(src)
            try:
                decrypt_pdf(src, dst, pw)
                print(f"완료: {dst}")
            except Exception as e:  # noqa: BLE001
                print(f"오류: {e}")
                sys.exit(1)
        else:
            print("사용법: pdf_password.py -d 입력.pdf 암호 [출력.pdf]")
            sys.exit(1)
    elif len(args) >= 2:
        src, pw = args[0], args[1]
        dst = args[2] if len(args) >= 3 else default_output_path(src)
        try:
            encrypt_pdf(src, dst, pw)
            print(f"완료: {dst}")
        except Exception as e:  # noqa: BLE001
            print(f"오류: {e}")
            sys.exit(1)
    else:
        run_gui()
