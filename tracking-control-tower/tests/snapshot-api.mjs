import assert from 'node:assert/strict';
import {buildSnapshot} from '../snapshot.mjs';
const token='aaaa.bbbbbbbbbbbbbbbbbbbbb.cccc',id='12345678-1234-1234-1234-1234567890ab';
const req=()=>new Request('https://tracking-test.autotrucks.co.ke/api/snapshot',{headers:{Authorization:'Bearer '+token}});
const response=j=>new Response(JSON.stringify(j),{headers:{'Content-Type':'application/json'}});
let calls=[];
function fake(permissions,active=true){
 return async (u,opts)=>{
  assert.ok(u.startsWith('https://radftqkhpwxsnyspapfd.supabase.co/'));
  assert.equal(opts.method,'GET');
  assert.equal(opts.headers.Authorization,'Bearer '+token);
  const url=new URL(u);calls.push(url.pathname);
  if(url.pathname==='/auth/v1/user')return response({id});
  if(url.pathname==='/rest/v1/profiles')return response([{id,active,permissions}]);
  if(url.pathname==='/rest/v1/trucks')return response([{id:'t1',plate:'TEST-A',active:true,wialon_unit_id:null}]);
  return response([]);
 }
}
assert.equal((await buildSnapshot(new Request('https://tracking-test.autotrucks.co.ke/api/snapshot'))).status,401);
assert.equal((await buildSnapshot(new Request('https://tracking-test.autotrucks.co.ke/api/snapshot',{method:'POST'}))).status,405);
assert.equal((await buildSnapshot(req(),{fetcher:fake([])})).status,403);
assert.equal((await buildSnapshot(req(),{fetcher:fake(['dashboard'],false)})).status,403);
calls=[];let a=await buildSnapshot(req(),{fetcher:fake(['dashboard'])});assert.equal(a.status,200);let j=await a.json();assert.equal(j.trucks[0].status,'No tracker link');assert.equal(j.ethosAllowed,false);assert.equal(calls.some(x=>x.includes('ethos_')),false);assert.equal(a.headers.get('cache-control'),'no-store');
calls=[];a=await buildSnapshot(req(),{fetcher:fake(['dashboard','job_control'])});assert.equal(a.status,200);j=await a.json();assert.equal(j.ethosAllowed,true);assert.ok(calls.includes('/rest/v1/ethos_delivery_notes'));
a=await buildSnapshot(req(),{fetcher:async()=>new Response('{}',{status:401})});assert.equal(a.status,401);
console.log('API tests passed: unauthenticated rejection, inactive/permission rejection, GET-only queries, ERP permissions, no-store, authorized snapshot.');
