import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {pathToFileURL} from 'node:url';
const root=new URL('..',import.meta.url).pathname,dir=mkdtempSync(join(tmpdir(),'ct-pack-'));
try{
 execFileSync(process.execPath,[join(root,'release/pack.mjs'),dir]);
 const app=(await import(pathToFileURL(join(dir,'entry.mjs')))).default,get=(p,method='GET')=>app.fetch(new Request('https://control.autotrucks.co.ke'+p,{method}),{});
 for(const f of readdirSync(join(root,'public'))){
  let r=await get('/'+f);
  if(f.endsWith('.html')){assert.equal(r.status,307);const to=r.headers.get('location');assert.equal(to,f==='index.html'?'/':'/'+f.slice(0,-5));r=await get(to)}
  assert.equal(r.status,200);assert.equal(await r.text(),readFileSync(join(root,'public',f),'utf8'),f);
  assert.match(r.headers.get('content-security-policy'),/default-src 'none'/);assert.match(r.headers.get('content-type'),/charset=utf-8/);
 }
 assert.equal((await get('/nope')).status,404);assert.equal((await get('/__proto__')).status,404);assert.equal((await get('/api/dispatch')).status,401);assert.equal((await get('/','POST')).status,405);assert.equal(await (await get('/','HEAD')).text(),'');
 const config=JSON.parse(readFileSync(join(dir,'wrangler.json'),'utf8'));assert.equal(config.name,'autotrucks-control-tower');assert.deepEqual(config.routes,[{pattern:'control.autotrucks.co.ke',custom_domain:true}]);
 console.log('Packed release passed.');
}finally{rmSync(dir,{recursive:true,force:true})}
