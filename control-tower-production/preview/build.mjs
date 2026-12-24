// Builds the clickable preview: the real screens with sample records and no live address.
// node preview/build.mjs <output folder>
import {cpSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
const out=process.argv[2];if(!out)throw Error('Give an output folder.');
const root=new URL('..',import.meta.url).pathname,file=(...p)=>join(root,...p);
mkdirSync(out,{recursive:true});cpSync(file('public'),out,{recursive:true});rmSync(join(out,'data.js'));
for(const f of ['engine.mjs','public/data.js','preview/mock.js'])cpSync(file(f),join(out,f.split('/').at(-1)));
writeFileSync(join(out,'live-config.js'),"const LIVE_CONFIG=Object.freeze({url:'https://preview.invalid',publishableKey:'preview'});\n");
const mock='<script src="live-data.js"></script><script src="mock.js"></script>';
for(const [from,to] of [['dispatch.html','dispatch.html'],['index.html','tracking.html']]){
 let html=readFileSync(file('public',from),'utf8');
 if(!html.includes('<script src="live-data.js"></script>'))throw Error(from+' has no live-data.js');
 html=html.replace('<script src="live-data.js"></script>',mock).replaceAll('href="./#','href="tracking.html#').replaceAll('href="./"','href="tracking.html"');
 writeFileSync(join(out,to),html);
}
writeFileSync(join(out,'live-ui.js'),readFileSync(file('public/live-ui.js'),'utf8').replace("'LIVE DATA · READ ONLY'","'SAMPLE DATA · PREVIEW'"));
cpSync(file('preview/index.html'),join(out,'index.html'));
