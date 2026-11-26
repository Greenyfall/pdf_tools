import * as ResEdit from 'resedit';
import * as PELibrary from 'pe-library';
import { readFileSync, writeFileSync } from 'fs';
const [f, ver] = process.argv.slice(2);
const exe = PELibrary.NtExecutable.from(readFileSync(f), { ignoreCert: true });
const res = PELibrary.NtExecutableResource.from(exe);
const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const [a,b,c,d] = (ver+'.0').split('.').slice(0,4).map(Number);
for (const v of vis) {
  v.setFileVersion(a,b,c,d, 1033); v.setProductVersion(a,b,c,d, 1033);
  for (const lang of v.getAllLanguagesForStringValues())
    v.setStringValues(lang, { FileVersion: ver, ProductVersion: ver });
  v.outputToResourceEntries(res.entries);
}
res.outputResource(exe);
writeFileSync(f, Buffer.from(exe.generate()));
console.log('버전 기록:', f.split('/').pop(), '->', ver);
