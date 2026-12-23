import {dispatchWorkspace} from './dispatch.mjs';
import {buildSnapshot} from './snapshot.mjs';
const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://fsdecqszibvqgmkvwgai.supabase.co; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "geolocation=(), microphone=(), camera=()",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Strict-Transport-Security": "max-age=31536000"
};
function secure(response) {
  const h = new Headers(response.headers);
  for (const [key,value] of Object.entries(headers)) h.set(key,value);
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers:h});
}
export default {
  async fetch(request, env) {
    if (!['GET','HEAD'].includes(request.method)) return secure(new Response("Method not allowed",{status:405,headers:{Allow:"GET, HEAD"}}));
    if (new URL(request.url).pathname === '/health') return secure(new Response(request.method==='HEAD'?null:JSON.stringify({status:"ok",service:"autotrucks-control-tower",release:"production-2-ethos-parties"}),{headers:{"Content-Type":"application/json"}}));
    if (new URL(request.url).pathname === "/api/dispatch") return secure(await dispatchWorkspace(request));
    if (new URL(request.url).pathname === "/api/snapshot") return secure(await buildSnapshot(request));
    const url=new URL(request.url); if(url.pathname==='/')url.pathname='/index.html'; return secure(await env.ASSETS.fetch(new Request(url,request)));
  }
};
