const {contextBridge,ipcRenderer,webUtils}=require("electron");
contextBridge.exposeInMainWorld("native",{
  pickFolder:d=>ipcRenderer.invoke("pickFolder",d),
  openPdf:d=>ipcRenderer.invoke("openPdf",d),
  openPdfs:d=>ipcRenderer.invoke("openPdfs",d),
  openImages:d=>ipcRenderer.invoke("openImages",d),
  saveDialog:d=>ipcRenderer.invoke("saveDialog",d),
  exists:p=>ipcRenderer.invoke("exists",p),
  readFile:p=>ipcRenderer.invoke("readFile",p),
  readLib:n=>ipcRenderer.invoke("readLib",n),
  writeFile:(p,d)=>ipcRenderer.invoke("writeFile",p,d),
  openPath:p=>ipcRenderer.invoke("openPath",p),
  join:(a,b)=>ipcRenderer.sendSync("join",a,b),
  pathForFile:f=>{try{return webUtils.getPathForFile(f)||null;}catch(e){return null;}}
});
