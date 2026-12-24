import assert from 'node:assert/strict';
import {NO_FILE,groupsFrom,copyGroups,effectiveSlot,validateAllocation,matchingFiles,shiftExpected,isCarry,normalizeTrip,validateTrips,counts} from '../public/dispatch-model.mjs';
import {selectFiles,dispatchWorkspace} from '../dispatch.mjs';
const data={date:'2026-12-22',base:'mombasa',bases:[{id:'mombasa',has_shifts:true}],types:[{id:'s',is_shunting:true},{id:'t',is_shunting:false}],statuses:[{id:'A',name:'Allocated'}],trucks:[{id:'T',plate:'TEST-1'},{id:'U',plate:'TEST-2'}],files:[{name:'JF-1',clientId:'C'}],jobs:[{id:'J',date:'2026-12-22',base_id:'mombasa',slot:'day',job_type_id:'s',client_id:'C',status_id:'A'},{id:'J2',date:'2026-12-22',base_id:'mombasa',slot:'day',job_type_id:'t',client_id:'C',status_id:'A'}],lines:[{id:'L',job_id:'J',date:'2026-12-22',base_id:'mombasa',slot:'day',truck_id:'T',driver_id:'D',trailer_id:'X',status:'active',job_file:'JF-1'},{id:'L2',job_id:'J2',date:'2026-12-22',base_id:'mombasa',slot:'day',truck_id:'U',driver_id:'E',status:'active',job_file:null}]};
const g=groupsFrom(data,data.date,data.base,'day');
assert.equal(g.length,2);assert.equal(g[0].file,'JF-1');
assert.ok(validateAllocation(g,data,'day').some(x=>x.includes('No job file created')));
g[1].trucks[0].file=NO_FILE;assert.equal(validateAllocation(g,data,'day').length,0);
g[1].trucks[0].truck_id='T';assert.ok(validateAllocation(g,data,'day').some(x=>x.includes('twice')));g[1].trucks[0].truck_id='U';
g[1].trucks[0].file='WRONG';assert.ok(validateAllocation(g,data,'day').length);g[1].trucks[0].file=NO_FILE;
assert.equal(copyGroups(g)[0].trucks[0].file,'');
assert.equal(effectiveSlot([{slot:'1st'}],'2nd'),'1st');assert.equal(effectiveSlot([{slot:'1st'},{slot:'day'}],'2nd'),'day');assert.equal(effectiveSlot([{slot:'day'},{slot:'2nd'}],'2nd'),'2nd');
assert.equal(shiftExpected(g,data,'2nd').rows.length,1);
assert.equal(shiftExpected(g,{...data,bases:[{id:'mombasa',has_shifts:false}]},'Day').rows.length,2);
assert.ok(isCarry({started_date:'2026-12-21',started_shift:'3rd'},'2026-12-22','1st'));
assert.equal(normalizeTrip({mode:'worked',unit_type:'containers',units:'2',trips:'1',weight_t:''}).trips,1);
for(const one of [{units:'2',trips:''},{units:'',trips:'2'}]){const r=normalizeTrip({mode:'worked',unit_type:'containers',weight_t:'',...one});assert.equal(r.trips,2);assert.equal(r.units,2)}
assert.equal(counts([{mode:'road',trips:2,units:2,unit_type:'containers'}]).trips,0);
assert.equal(validateTrips([{mode:'nil',nil_reason:'other',remarks:''}],{},'T').length,1);
assert.ok(validateTrips([{mode:'worked',trips:1,dn_or_gate_pass:'DN1',weight_t:'',units:'',unit_type:''}],{U:[{dn_or_gate_pass:'DN1'}]},'T').some(x=>x.includes('Duplicate')));
const orders=[{name:'AT-SO-2026-001',source_system:'S',docstatus:1,status:'To Deliver',customer_name:'OWNER',consignee:'Other'},{name:'AT-SO-2026-001-1',source_system:'S',docstatus:1,status:'Closed',customer_name:'OWNER'},{name:'AT-SO-2026-002',source_system:'S',docstatus:1,status:'To Deliver',customer_name:'OWNER'},{name:'AT-SO-2026-003',source_system:'S',docstatus:1,status:'To Deliver',customer_name:'UNKNOWN',consignee:'Other'}];
const aliases=[{source_system:'S',ethos_name:'OWNER',kind:'owner',client_id:'C'},{source_system:'S',ethos_name:'Other',kind:'owner',client_id:'D'}];
const f=selectFiles(orders,aliases,[{job_file:'AT-SO-2026-002',client_id:'X'}]);
assert.deepEqual(f.files.map(x=>[x.name,x.clientId]),[['AT-SO-2026-003','D'],['AT-SO-2026-002','X']]);
assert.equal((await dispatchWorkspace(new Request('https://control.autotrucks.co.ke/api/dispatch'))).status,401);
assert.equal((await dispatchWorkspace(new Request('https://control.autotrucks.co.ke/api/dispatch',{method:'POST'}))).status,405);
const r=(j)=>new Response(JSON.stringify(j)),token='aaa.bbbbbbbbbbbbbbbbbbbbbbbb.ccc',id='12345678-1234-1234-1234-1234567890ab',calls=[];
const fake=async (u,opts)=>{assert.equal(opts.method,'GET');assert.equal(opts.headers.Authorization,'Bearer '+token);let p=new URL(u).pathname;calls.push(p);if(p==='/auth/v1/user')return r({id});if(p==='/rest/v1/profiles')return r([{id,active:true,permissions:['allocation.edit','shift.enter','shift.close'],bases:['mombasa'],all_bases:false}]);if(p==='/rest/v1/rpc/ct_dispatch_choices')return r({files:[],customers:[],consignees:[],customerSyncAt:null});if(p==='/rest/v1/bases')return r([{id:'mombasa',name:'Mombasa',has_shifts:true},{id:'nairobi',name:'Nairobi'}]);return r([])};
const req=(base='mombasa')=>new Request('https://control.autotrucks.co.ke/api/dispatch?base='+base+'&date=2026-12-22',{headers:{Authorization:'Bearer '+token}});
const x=await dispatchWorkspace(req(),{fetcher:fake,now:Date.parse('2026-12-22T14:00:00Z')});assert.equal(x.status,200);const body=await x.json();assert.equal(body.capabilities.allocate,true);assert.equal(body.jobFilesAuthorized,true);assert.equal(calls.some(x=>x.includes('ethos_sales_orders')),false);
assert.equal((await dispatchWorkspace(req('nairobi'),{fetcher:fake,now:Date.parse('2026-12-22T14:00:00Z')})).status,403);
console.log('Dispatch tests passed: client-owner job file filter, latest revision, explicit no-file selection, duplicate truck / driver rules, shift fallback, shunting, NIL, carryover, duplicate DN, base RBAC, GET-only production reads.');

const exactFiles=[{name:'ONE',customerId:'A',consigneeId:'X'},{name:'TWO',customerId:'A',consigneeId:'Y'},{name:'THREE',customerId:'B',consigneeId:'X'}];
assert.deepEqual(matchingFiles({ethos_customer:'A'},exactFiles).map(x=>x.name),['ONE','TWO']);
assert.deepEqual(matchingFiles({ethos_consignee:' x '},exactFiles).map(x=>x.name),['ONE','THREE']);
assert.deepEqual(matchingFiles({ethos_customer:'A',ethos_consignee:'X'},exactFiles).map(x=>x.name),['ONE']);
assert.deepEqual(matchingFiles({ethos_customer:'B',ethos_consignee:'Y'},exactFiles),[]);
assert.deepEqual(matchingFiles({},exactFiles),[]);
console.log('ERP party filter tests: customer only, consignee only, both, no match, neither.');

const {currentShift,existingTrip,PENDING_FILE}=await import('../public/dispatch-model.mjs');
for(const [time,date,shift] of [
 ['00:01','2026-12-22','3rd'],['05:59','2026-12-22','3rd'],['06:00','2026-12-23','1st'],
 ['15:30','2026-12-23','2nd'],['23:00','2026-12-23','3rd']
]){
 assert.deepEqual(currentShift(Date.parse('2026-12-23T'+time+':00+03:00')),{date,shift});
}
const pending=existingTrip({id:'work',activity_kind:'secondary',activity_ethos_customer:'C',activity_file_state:'not_sure',trips:1});
assert.equal(pending.activity_job_file,PENDING_FILE);
assert.deepEqual(validateTrips([pending],{},'T'),[]);
assert.ok(validateTrips([{...pending,mode:'road'}],{},'T').length);
assert.deepEqual(validateTrips([],{},'T',true),[]);
assert.ok(validateTrips([],{},'T').length);
assert.ok(calls.includes('/rest/v1/rpc/ct_handover_context'));
assert.ok(calls.includes('/rest/v1/rpc/ct_work_summary'));
const requested=[];
const shiftOnly=async(u,opts)=>{
 const path=new URL(u).pathname;
 requested.push(path);
 if(path==='/rest/v1/profiles')return r([{id,active:true,permissions:['shift.enter'],bases:['mombasa']}]);
 if(path==='/rest/v1/rpc/ct_shift_activity_choices')return r({files:[],customers:[],consignees:[]});
 return fake(u,opts);
};
const shiftResponse=await dispatchWorkspace(req(),{fetcher:shiftOnly,now:Date.parse('2026-12-22T14:00:00Z')});
assert.equal(shiftResponse.status,200);
assert.ok(requested.includes('/rest/v1/rpc/ct_shift_activity_choices'));
assert.ok(!requested.includes('/rest/v1/rpc/ct_dispatch_choices'));
assert.equal((await shiftResponse.json()).capabilities.allocate,false);
console.log('Verified EAT shifts, secondary work, pending job files and shift-only choices.');

// Regression: copying a day used to carry yesterday's job and truck progress.
{
 const started=groupsFrom({...data,statuses:[{id:'A',name:'Allocated'},{id:'W',name:'On Way'}],
  jobs:[{...data.jobs[0],status_id:'W'}],lines:[{...data.lines[0],truck_status_id:'W'}]},data.date,data.base,'day');
 const [copy]=copyGroups(started,'A');
 assert.equal(copy.status_id,'A');
 assert.equal(copy.trucks[0].truck_status_id,'');
 assert.equal(copy.id,undefined);
 assert.equal(copy.trucks[0].driver_id,'D');
 assert.equal(started[0].status_id,'W','The original plan must not change');
}
// Regression: a driver or trailer may change trucks between shifts at one base.
{
 const plan=line=>({...data,lines:[{...data.lines[0],id:'other',truck_id:'T',driver_id:'E',trailer_id:'X',...line}]});
 const second=[{...g[1],trucks:[{...g[1].trucks[0],truck_id:'U',driver_id:'E',trailer_id:'X',file:NO_FILE}]}];
 assert.deepEqual(validateAllocation(second,plan({slot:'1st'}),'2nd'),[]);
 assert.equal(validateAllocation(second,plan({slot:'1st',base_id:'nairobi'}),'2nd').length,2);
 const twice=[{...second[0],trucks:[second[0].trucks[0],{...second[0].trucks[0],key:'z',truck_id:'T',trailer_id:''}]}];
 assert.ok(validateAllocation(twice,data,'day').some(x=>x.includes('Driver is already assigned')));
}
{
 const {shiftEnd}=await import('../public/dispatch-model.mjs');
 for(const [shift,at] of [['1st','2026-12-22T15:00+03:00'],['2nd','2026-12-22T23:00+03:00'],['3rd','2026-12-23T05:30+03:00']])
  assert.equal(shiftEnd('2026-12-22',shift),Date.parse(at));
}
console.log('Copied plans start fresh, shift-to-shift driver changes and shift end times passed.');
