// Reproduce the single-Worker deployment from the isolated source tree.
import fs from 'node:fs';
const files={};
for(const name of ['index.html','dispatch.css','live-data.js','live-config.js','desk.mjs','control.mjs','access.mjs','daily-report.mjs','dialogs.mjs','dispatch-model.mjs','dispatch-ui.mjs','map.mjs','tracking.mjs','whatsapp-report.mjs']){
 const mime=name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':'text/javascript';
 files['/'+name]={type:mime+'; charset=utf-8',body:fs.readFileSync(new URL('./public/'+name,import.meta.url),'utf8')};
}
fs.writeFileSync(new URL('./files.mjs',import.meta.url),'export default '+JSON.stringify(files)+';\n');
