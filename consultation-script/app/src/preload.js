const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("native", {
  openPdfs: (d) => ipcRenderer.invoke("openPdfs", d),
  pickFolder: (d) => ipcRenderer.invoke("pickFolder", d),
  saveTextDialog: (name, ext) => ipcRenderer.invoke("saveTextDialog", name, ext),
  exists: (p) => ipcRenderer.invoke("exists", p),
  readFile: (p) => ipcRenderer.invoke("readFile", p),
  writeFile: (p, data) => ipcRenderer.invoke("writeFile", p, data),
  writeTextFile: (p, text) => ipcRenderer.invoke("writeTextFile", p, text),
  openPath: (p) => ipcRenderer.invoke("openPath", p),
  join: (a, b) => ipcRenderer.sendSync("join", a, b),
  pathForFile: (f) => {
    try {
      return webUtils.getPathForFile(f) || null;
    } catch (e) {
      return null;
    }
  },
});