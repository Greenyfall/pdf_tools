import { readFileSync, writeFileSync } from 'fs';
const code = readFileSync('/home/claude/pdflib.js','utf8');
const mod={exports:{}}; new Function('module','exports',code)(mod,mod.exports);
const { PDFDocument, StandardFonts } = mod.exports;
async function mk(text, pw){
  const d=await PDFDocument.create(); const f=await d.embedFont(StandardFonts.Helvetica);
  d.addPage([300,200]).drawText(text,{x:30,y:120,size:18,font:f});
  d.addPage([300,200]).drawText(text+' p2',{x:30,y:120,size:18,font:f});
  if(pw) d.encrypt({userPassword:pw,ownerPassword:pw,permissions:{printing:'highResolution'}});
  return d.save({useObjectStreams:false});
}
writeFileSync('enc_doc.pdf', await mk('SECRET-A','abcd1234'));
writeFileSync('enc_doc2.pdf', await mk('SECRET-B','abcd1234'));
writeFileSync('plain_doc.pdf', await mk('PLAIN',null));
console.log('PDF 생성 완료');
