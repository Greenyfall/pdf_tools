// 상담내용 자동스크립트 제작기 — 데스크톱 프로그램 (오프라인)
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require("electron");
const fs = require("fs");
const path = require("path");

Menu.setApplicationMenu(null);
let win = null;

function create() {
  win = new BrowserWindow({
    width: 1400,
    height: 960,
    minWidth: 960,
    minHeight: 640,
    title: "상담내용 자동스크립트 제작기",
    icon: path.join(__dirname, "icon.png"),
    backgroundColor: "#f4f5f7",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, "index.html"));
  win.once("ready-to-show", () => {
    win.maximize();
    win.show();
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.session.on("will-download", (e, item) => {
    item.setSaveDialogOptions({
      title: "저장",
      defaultPath: path.join(app.getPath("downloads"), item.getFilename()),
    });
  });
}

const one = app.requestSingleInstanceLock();
if (!one) app.quit();
else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(create);
  app.on("window-all-closed", () => app.quit());
}

const W = () => BrowserWindow.getFocusedWindow() || win;

ipcMain.handle("openPdfs", async (e, def) => {
  const r = await dialog.showOpenDialog(W(), {
    title: "PDF 파일 선택 (여러 개 가능)",
    defaultPath: def || app.getPath("documents"),
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle("pickFolder", async (e, def) => {
  const r = await dialog.showOpenDialog(W(), {
    title: "이미지 저장 폴더 선택",
    defaultPath: def || app.getPath("documents"),
    properties: ["openDirectory", "createDirectory"],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle("saveTextDialog", async (e, defName, ext) => {
  const filters =
    ext === "json"
      ? [{ name: "JSON", extensions: ["json"] }]
      : ext === "md"
      ? [{ name: "Markdown", extensions: ["md"] }, { name: "텍스트", extensions: ["txt"] }]
      : [{ name: "텍스트 파일", extensions: ["txt"] }, { name: "Markdown", extensions: ["md"] }];
  const r = await dialog.showSaveDialog(W(), {
    title: "상담 스크립트 저장",
    defaultPath: path.join(app.getPath("documents"), defName || "상담내용_스크립트.txt"),
    filters,
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle("exists", (e, p) => fs.existsSync(p));
ipcMain.handle("readFile", (e, p) => new Uint8Array(fs.readFileSync(p)));

ipcMain.handle("writeFile", async (e, p, data) => {
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  const tmp = p + ".tmp-" + process.pid;
  await fs.promises.writeFile(tmp, Buffer.from(data));
  await fs.promises.rename(tmp, p);
  return true;
});

ipcMain.handle("writeTextFile", async (e, p, text) => {
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  const tmp = p + ".tmp-" + process.pid;
  await fs.promises.writeFile(tmp, String(text), "utf8");
  await fs.promises.rename(tmp, p);
  return true;
});

ipcMain.handle("openPath", (e, p) => shell.openPath(p));
ipcMain.on("join", (e, a, b) => { e.returnValue = path.join(a, b); });