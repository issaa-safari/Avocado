import worker from './worker.mjs';
import files from './files.mjs';
// Same address rules as Cloudflare assets: / and /name serve the page, /name.html redirects to them.
export const ASSETS={async fetch(request){
 const url=new URL(request.url),path=url.pathname,name=path==='/'?'/index.html':path;
 if(path.endsWith('.html')&&Object.hasOwn(files,path))return new Response(null,{status:307,headers:{Location:(path==='/index.html'?'/':path.slice(0,-5))+url.search}});
 const file=Object.hasOwn(files,name)?files[name]:Object.hasOwn(files,name+'.html')?files[name+'.html']:null;
 return file?new Response(request.method==='HEAD'?null:file.body,{headers:{'Content-Type':file.type}}):new Response(null,{status:404});
}};
export default {fetch:(request,env)=>worker.fetch(request,{...env,ASSETS})};
