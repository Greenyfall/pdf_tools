// PDF 도구 — 데스크톱 프로그램 (오프라인)
const {app,BrowserWindow,ipcMain,dialog,shell,Menu}=require("electron");
const fs=require("fs"),path=require("path");
Menu.setApplicationMenu(null);
let win=null;
function create(){
  win=new BrowserWindow({width:1320,height:960,minWidth:900,minHeight:600,title:"PDF 도구",
    icon:path.join(__dirname,"icon.png"),backgroundColor:"#f4f5f7",show:false,
    webPreferences:{preload:path.join(__dirname,"preload.js"),contextIsolation:true,nodeIntegration:false,spellcheck:false}});
  win.loadFile(path.join(__dirname,"index.html"));
  win.once("ready-to-show",()=>{win.maximize();win.show();});
  // 미리보기 새 창
  win.webContents.setWindowOpenHandler(()=>({action:"allow",overrideBrowserWindowOptions:{autoHideMenuBar:true,icon:path.join(__dirname,"icon.png"),title:"미리보기",backgroundColor:"#f4f6f9"}}));
  win.webContents.on("will-navigate",e=>e.preventDefault());   // 파일을 창에 떨어뜨려도 화면이 바뀌지 않게
  // ZIP 내려받기: 저장 위치를 묻는 창
  win.webContents.session.on("will-download",(e,item)=>{item.setSaveDialogOptions({title:"저장",defaultPath:path.join(app.getPath("downloads"),item.getFilename())});});
}
const one=app.requestSingleInstanceLock();
if(!one)app.quit();
else{
  app.on("second-instance",()=>{if(win){if(win.isMinimized())win.restore();win.focus();}});
  app.whenReady().then(create);
  app.on("window-all-closed",()=>app.quit());
}
const W=()=>BrowserWindow.getFocusedWindow()||win;
ipcMain.handle("pickFolder",async(e,def)=>{const r=await dialog.showOpenDialog(W(),{title:"저장 폴더 선택",defaultPath:def||app.getPath("documents"),properties:["openDirectory","createDirectory"]});return r.canceled?null:r.filePaths[0];});
ipcMain.handle("openPdf",async(e,def)=>{const r=await dialog.showOpenDialog(W(),{title:"PDF 파일 선택",defaultPath:def||app.getPath("documents"),properties:["openFile"],filters:[{name:"PDF",extensions:["pdf"]}]});return r.canceled?null:r.filePaths[0];});
ipcMain.handle("openPdfs",async(e,def)=>{const r=await dialog.showOpenDialog(W(),{title:"PDF·ZIP 파일 선택 (여러 개 가능)",defaultPath:def||app.getPath("documents"),properties:["openFile","multiSelections"],filters:[{name:"PDF·ZIP",extensions:["pdf","zip"]},{name:"PDF",extensions:["pdf"]},{name:"ZIP",extensions:["zip"]}]});return r.canceled?[]:r.filePaths;});
ipcMain.handle("openImages",async(e,def)=>{const r=await dialog.showOpenDialog(W(),{title:"이미지 파일 선택 (여러 개 가능)",defaultPath:def||app.getPath("documents"),properties:["openFile","multiSelections"],filters:[{name:"이미지",extensions:["jpg","jpeg","png","webp","bmp","gif"]},{name:"JPG",extensions:["jpg","jpeg"]},{name:"PNG",extensions:["png"]},{name:"모든 파일",extensions:["*"]}]});return r.canceled?[]:r.filePaths;});
ipcMain.handle("saveDialog",async(e,def)=>{const r=await dialog.showSaveDialog(W(),{title:"저장할 위치",defaultPath:def||"output.pdf",filters:[{name:"PDF",extensions:["pdf"]}]});return r.canceled?null:r.filePath;});
ipcMain.handle("exists",(e,p)=>fs.existsSync(p));
ipcMain.handle("readFile",(e,p)=>new Uint8Array(fs.readFileSync(p)));
ipcMain.handle("readLib",(e,name)=>new Uint8Array(fs.readFileSync(path.join(__dirname,"libs",path.basename(String(name))))));
ipcMain.handle("writeFile",async(e,p,data)=>{await fs.promises.mkdir(path.dirname(p),{recursive:true});const tmp=p+".tmp-"+process.pid;await fs.promises.writeFile(tmp,Buffer.from(data));await fs.promises.rename(tmp,p);return true;});
ipcMain.handle("openPath",(e,p)=>shell.openPath(p));
ipcMain.on("join",(e,a,b)=>{e.returnValue=path.join(a,b);});
