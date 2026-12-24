// Packs the Worker and the public files into one upload, for networks where Cloudflare's separate
// asset upload is not possible. Same Worker code, same files, same addresses.
// node release/pack.mjs <output folder>, then: wrangler deploy -c <output folder>/wrangler.json
import {cpSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const out=process.argv[2];if(!out)throw Error('Give an output folder.');
const root=new URL('..',import.meta.url).pathname;mkdirSync(out,{recursive:true});
const types={html:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript'},files={};
for(const name of readdirSync(join(root,'public')).sort()){
 const type=types[name.split('.').at(-1)];if(!type)throw Error('No content type for '+name);
 files['/'+name]={type:type+'; charset=utf-8',body:readFileSync(join(root,'public',name),'utf8')};
}
for(const f of ['worker.mjs','dispatch.mjs','snapshot.mjs','engine.mjs'])cpSync(join(root,f),join(out,f));
cpSync(join(root,'public'),join(out,'public'),{recursive:true});
writeFileSync(join(out,'files.mjs'),'export default '+JSON.stringify(files)+';\n');
writeFileSync(join(out,'entry.mjs'),`import worker from './worker.mjs';
import files from './files.mjs';
// Same address rules as Cloudflare assets: / and /name serve the page, /name.html redirects to them.
export const ASSETS={async fetch(request){
 const url=new URL(request.url),path=url.pathname,name=path==='/'?'/index.html':path;
 if(path.endsWith('.html')&&Object.hasOwn(files,path))return new Response(null,{status:307,headers:{Location:(path==='/index.html'?'/':path.slice(0,-5))+url.search}});
 const file=Object.hasOwn(files,name)?files[name]:Object.hasOwn(files,name+'.html')?files[name+'.html']:null;
 return file?new Response(request.method==='HEAD'?null:file.body,{headers:{'Content-Type':file.type}}):new Response(null,{status:404});
}};
export default {fetch:(request,env)=>worker.fetch(request,{...env,ASSETS})};
`);
const config=JSON.parse(readFileSync(join(root,'wrangler.jsonc'),'utf8'));delete config.assets;config.main='entry.mjs';
writeFileSync(join(out,'wrangler.json'),JSON.stringify(config,null,1));
