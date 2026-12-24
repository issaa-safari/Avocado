import assert from 'node:assert/strict';
import {buildSnapshot} from '../snapshot.mjs';
const token='aaaa.bbbbbbbbbbbbbbbbbbbbb.cccc',id='12345678-1234-1234-1234-1234567890ab';
const req=()=>new Request('https://control.autotrucks.co.ke/api/snapshot',{headers:{Authorization:'Bearer '+token}});
const response=j=>new Response(JSON.stringify(j),{headers:{'Content-Type':'application/json'}});
let calls=[];
function fake(permissions,active=true,pages=null){
 return async (u,opts)=>{
  assert.ok(u.startsWith('https://fsdecqszibvqgmkvwgai.supabase.co/'));
  assert.equal(opts.method,'GET');
  assert.equal(opts.headers.Authorization,'Bearer '+token);
  const url=new URL(u);calls.push(url.pathname);
  if(url.pathname==='/auth/v1/user')return response({id});
  if(url.pathname==='/rest/v1/profiles')return response([{id,active,permissions,pages}]);
  if(url.pathname==='/rest/v1/trucks')return response([{id:'t1',plate:'TEST-A',active:true,wialon_unit_id:null}]);
  if(url.pathname.endsWith('/ct_continuity_context'))return response({open_work:[]});
  return response([]);
 }
}
assert.equal((await buildSnapshot(new Request('https://control.autotrucks.co.ke/api/snapshot'))).status,401);
assert.equal((await buildSnapshot(new Request('https://control.autotrucks.co.ke/api/snapshot',{method:'POST'}))).status,405);
assert.equal((await buildSnapshot(req(),{fetcher:fake([])})).status,403);
assert.equal((await buildSnapshot(req(),{fetcher:fake(['dashboard'],false)})).status,403);
calls=[];let a=await buildSnapshot(req(),{fetcher:fake(['dashboard'])});assert.equal(a.status,200);let j=await a.json();assert.equal(j.trucks[0].status,'No tracker link');assert.equal(j.ethosAllowed,true);assert.equal(calls.some(x=>x.includes('ethos_')),true);assert.equal(a.headers.get('cache-control'),'no-store');
calls=[];a=await buildSnapshot(req(),{fetcher:fake(['dashboard','job_control'])});assert.equal(a.status,200);j=await a.json();assert.equal(j.ethosAllowed,true);assert.ok(calls.includes('/rest/v1/ethos_delivery_notes'));
// Page access: a tracking page without the dashboard permission shows trucks but never Ethos records.
calls=[];a=await buildSnapshot(req(),{fetcher:fake(['shift.enter'],true,['today','map'])});assert.equal(a.status,200);assert.equal((await a.json()).ethosAllowed,false);assert.ok(!calls.some(x=>x.includes('ethos_')));
calls=[];assert.equal((await buildSnapshot(req(),{fetcher:fake(['dashboard'],true,['today','daily'])})).status,403);assert.ok(!calls.some(x=>x.includes('gps_')),'A hidden page reads nothing');
a=await buildSnapshot(req(),{fetcher:async()=>new Response('{}',{status:401})});assert.equal(a.status,401);
console.log('API tests passed: unauthenticated rejection, inactive/permission rejection, GET-only queries, ERP permissions, no-store, authorized snapshot.');

// 02:00 EAT is the third shift of the previous operational date.
const overnight=Date.parse('2026-12-23T02:00:00+03:00');
const handover={base_id:'mombasa',target_shift:'3rd',state:'loading',reported_at:'2026-12-22T22:58:00+03:00',
 truck_id:'t1',allocation_truck_id:'line',remarks:'private handoff note'};
async function fromShift(change={}){
 const requests=[];
 const other=fake(['dashboard']);
 const fetcher=async (u,options)=>{
  assert.equal(options.method,'GET');
  const url=new URL(u);
  const table=url.pathname.split('/').at(-1);
  if(table==='gps_sync_log')assert.equal(url.searchParams.get('mode'),'eq.positions');
  if(table==='profiles')return response([{id,active:true,permissions:['dashboard'],bases:['mombasa']}]);
  if(table==='bases')return response([{id:'mombasa'},{id:'nairobi'}]);
  if(table==='ct_handover_context'){
   requests.push(Object.fromEntries(url.searchParams));
   return response({carry:[{...handover,...change}]});
  }
  if(table==='allocation_jobs')return response([{id:'job',date:'2026-12-22',base_id:'mombasa'}]);
  if(table==='allocation_trucks')return response([{id:'line',job_id:'job',truck_id:'t1',status:'active'}]);
  if(table==='trip_lines'){
   assert.ok(url.searchParams.get('select').includes('activity_kind'));
   return response([{truck_id:'t1',allocation_truck_id:'line',activity_kind:'secondary',trips:4}]);
  }
  return other(u,options);
 };
 const res=await buildSnapshot(req(),{now:overnight,fetcher});
 assert.equal(res.status,200);
 assert.deepEqual(requests,[{p_base:'mombasa',p_date:'2026-12-22'}]);
 const result=await res.json();
 assert.ok(!JSON.stringify(result).includes(handover.remarks));
 assert.equal(result.jobs[0].reportedTrips,0);
 return result;
}
const carried=await fromShift();
assert.equal(carried.trucks[0].jobId,'line');
assert.equal(carried.jobs[0].handover,'Loading');
assert.equal(carried.jobs[0].carryover,true);
for(const change of [{base_id:'nairobi'},{target_shift:'1st'},{truck_id:'t2'},{allocation_truck_id:'other'}]){
 const mismatch=await fromShift(change);
 assert.equal(mismatch.trucks[0].jobId,'');
 assert.equal(mismatch.jobs[0].handover,'');
}
// Work older than the seven-day window is fetched by id and shown as unfinished.
{
 const other=fake(['dashboard','users']);const asked=[];
 const res=await buildSnapshot(req(),{now:overnight,fetcher:async(u,o)=>{
  const url=new URL(u),table=url.pathname.split('/').at(-1),ids=url.searchParams.get('id');
  if(table==='profiles')return response([{id,active:true,permissions:['dashboard'],bases:['mombasa']}]);
  if(table==='bases')return response([{id:'mombasa'}]);
  if(table==='ct_handover_context')return response({carry:[]});
  if(table==='ct_continuity_context')return response({open_work:[{line_id:'old',since:'2026-10-05'}]});
  if(ids&&table==='allocation_trucks'){asked.push(ids);return response([{id:'old',job_id:'oldjob',truck_id:'t1',status:'active',date:'2026-10-05'}])}
  if(ids&&table==='allocation_jobs'){asked.push(ids);return response([{id:'oldjob',date:'2026-10-05',base_id:'mombasa'}])}
  return other(u,o);
 }});
 const r=await res.json();assert.deepEqual(asked,['in.(old)','in.(oldjob)']);
 assert.equal(r.jobs[0].openSince,'2026-10-05');assert.equal(r.jobs[0].carryover,true);assert.equal(r.trucks[0].jobId,'','Age alone never assigns a truck to a job');
}
{const r=await buildSnapshot(req(),{fetcher:fake(['shift.enter'])});assert.equal(r.status,403);assert.match((await r.json()).error,/not switched on/)}
const stopped=await fromShift({state:'breakdown'});
assert.equal(stopped.jobs[0].carryover,true);
assert.equal(stopped.trucks[0].jobId,'');
console.log('Verified shift scope, overnight loading, breakdown review and separate secondary trip counts.');
