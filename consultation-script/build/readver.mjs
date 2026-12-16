import * as ResEdit from 'resedit';
import * as PELibrary from 'pe-library';
import { readFileSync } from 'fs';
for (const f of process.argv.slice(2)) {
  const exe = PELibrary.NtExecutable.from(readFileSync(f), { ignoreCert: true });
  const res = PELibrary.NtExecutableResource.from(exe);
  const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  console.log('==', f.split('/').pop());
  for (const v of vis) {
    const fx=v.fixedInfo; const fv=[fx.fileVersionMS>>>16,fx.fileVersionMS&0xffff,fx.fileVersionLS>>>16,fx.fileVersionLS&0xffff], pv=[fx.productVersionMS>>>16,fx.productVersionMS&0xffff,fx.productVersionLS>>>16,fx.productVersionLS&0xffff];
    console.log('  FileVersion', fv.join(','), ' ProductVersion', pv.join(','));
    for (const lang of v.getAllLanguagesForStringValues()) {
      console.log('  lang', JSON.stringify(lang), JSON.stringify(v.getStringValues(lang)));
    }
  }
  const icons = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  console.log('  icon groups:', icons.map(g=>g.id+':'+g.icons.length).join(' '));
}
