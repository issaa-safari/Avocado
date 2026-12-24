// Builds the clickable preview: the real screens with sample records and no live address.
// node preview/build.mjs <output folder>
import {cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const out=process.argv[2];if(!out)throw Error('Give an output folder.');
const root=new URL('..',import.meta.url).pathname,file=(...p)=>join(root,...p);
mkdirSync(out,{recursive:true});cpSync(file('public'),out,{recursive:true});
for(const f of ['engine.mjs','preview/mock.js'])cpSync(file(f),join(out,f.split('/').at(-1)));
// No map address either: the preview draws towns in place of roads.
writeFileSync(join(out,'live-config.js'),"const LIVE_CONFIG=Object.freeze({url:'https://preview.invalid',publishableKey:'preview',mapTiles:''});\n");
const html=readFileSync(file('public/index.html'),'utf8'),at='<script src="live-data.js"></script>';
if(!html.includes(at))throw Error('index.html has no live-data.js');
writeFileSync(join(out,'app.html'),html.replace(at,at+'<script src="mock.js"></script>'));
cpSync(file('preview/index.html'),join(out,'index.html'));
