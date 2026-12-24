// Offline checks for accidental changes to Control Tower deployment destinations.
// These cannot attest to the credentials or scheduled jobs on the hosted project.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from '../worker.mjs';
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const project='fsdecqszibvqgmkvwgai.supabase.co';
const host='control.autotrucks.co.ke';
const config=JSON.parse(read('wrangler.jsonc'));
assert.equal(config.name,'autotrucks-control-tower');
assert.deepEqual(config.routes,[{pattern:host,custom_domain:true}]);
assert.equal(config.main,'worker.mjs');
for(const file of ['public/live-config.js','snapshot.mjs','dispatch.mjs','worker.mjs']){
 const targets=read(file).match(/[a-z0-9-]+\.supabase\.co/g);
 assert.deepEqual([...new Set(targets)],[project],file);
}
const response=await worker.fetch(new Request('https://'+host+'/health'));
assert.equal((await response.json()).service,config.name);
const policy=response.headers.get('Content-Security-Policy').split(';').map(x=>x.trim());
assert.ok(policy.includes("connect-src 'self' https://"+project));
assert.ok(policy.includes("img-src 'self' data: https://tile.openstreetmap.org"),'Pictures only from this site and the map service');
console.log('Control Tower Worker route, browser connection policy and project targets passed.');
const env={ASSETS:{fetch(request){
 const path=new URL(request.url).pathname;
 assert.notEqual(path,'/index.html','Asset canonicalization would redirect the root back to itself');
 return new Response(path==='/'?'home':read('public'+path));
}}};
const root=await worker.fetch(new Request('https://'+host+'/'),env);
assert.equal(await root.text(),'home');
for(const file of ['dispatch-ui.mjs','dispatch-model.mjs']){
 const result=await worker.fetch(new Request('https://'+host+'/'+file),env);
 assert.match(result.headers.get('content-type'),/^text\/javascript/);
 assert.equal(await result.text(),read('public/'+file));
}

for(const old of ['/dispatch','/dispatch.html']){const r=await worker.fetch(new Request('https://'+host+old),env);assert.equal(r.status,302);assert.equal(r.headers.get('location'),'/')}
