// Runs the real Control Tower migrations and save functions on a throwaway local database.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildDatabase} from './db/build.mjs';
import {shiftEnd} from '../public/dispatch-model.mjs';
const db=await buildDatabase();
try{
 await db.query(readFileSync(new URL('../../supabase/seed.sql',import.meta.url),'utf8'));
 const one=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
 const add=(table,column,value)=>one(`insert into public.${table}(${column},base_id) values($1,'mombasa') returning id`,[value]);
 const staff=async(permissions,bases=['mombasa'])=>{
  const id=await one("insert into auth.users(email) values(gen_random_uuid()||'@example.test') returning id");
  await db.query("insert into public.profiles(id,full_name,role,base_id,permissions,bases) values($1,'Test','dispatcher',$2,$3,$4)",[id,bases[0],permissions,bases]);
  await db.query('update public.profiles set permissions=$2,bases=$3 where id=$1',[id,permissions,bases]);
  return id;
 };
 // Run as the signed-in user, as the API does. A failed call is undone and its message returned.
 const as=async(user,sql,args=[])=>{
  await db.query('begin');
  try{
   await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:user,role:'authenticated'})]);
   await db.query('set local role authenticated');
   const {rows}=await db.query(sql,args);
   await db.query('commit');
   return rows[0]&&Object.values(rows[0])[0];
  }catch(e){await db.query('rollback');return {ok:false,error:e.message}}
 };
 const trucks=[];for(const plate of ['TST001A','TST002B','TST003C'])trucks.push(await add('trucks','plate',plate));
 const driver=await add('drivers','full_name','TEST DRIVER'),trailer=await one("insert into public.trailers(plate) values('TSTZ1') returning id");
 await db.query("insert into public.ethos_customers(name,customer_name) values('CUST-1','Test Customer')");
 const type=await one("select id from public.job_types where name='Container Shunting'");
 const dispatcher=await staff(['allocation.edit','shift.enter','shift.close','any_date']);
 const reader=await staff(['allocation.view']);
 const plan=(date,slot,truck,extra={},base='mombasa')=>({date,base_id:base,slot,jobs:[{id:null,job_type_id:type,ethos_customer:'CUST-1',trucks:[{truck_id:truck,driver_id:driver,trailer_id:trailer,file_choice:'__NO_FILE__',...extra}]}],confirm_moves:[],reasons:{},still_out:{}});
 const save=(user,p)=>as(user,'select public.ct_save_allocation_plan_v2($1)',[p]);
 const day='2026-12-01';

 let r=await save(dispatcher,plan(day,'1st',trucks[0]));
 assert.equal(r.ok,true,JSON.stringify(r));
 assert.equal(await one("select s.name from public.allocation_jobs j join public.statuses s on s.id=j.status_id where j.date=$1",[day]),'Allocated');
 // The screen now allows what the database always has.
 r=await save(dispatcher,plan(day,'2nd',trucks[1]));
 assert.equal(r.ok,true,JSON.stringify(r));
 // Still refused: the same driver twice in one shift, and another base on the same day.
 const both=plan('2026-12-02','1st',trucks[0]);both.jobs[0].trucks.push({...both.jobs[0].trucks[0],truck_id:trucks[1],trailer_id:null});
 r=await save(dispatcher,both);assert.equal(r.ok,false);assert.match(JSON.stringify(r),/on two trucks/);
 const roaming=await staff(['allocation.edit','any_date'],['mombasa','nairobi']);
 r=await save(roaming,plan(day,'day',trucks[2],{},'nairobi'));assert.equal(r.ok,false);assert.match(JSON.stringify(r),/already driving/);
 r=await save(reader,plan('2026-12-03','day',trucks[0]));assert.equal(r.ok,false);assert.match(JSON.stringify(r),/Not authorized/);
 console.log('Allocation saves, shift-to-shift drivers and refusals passed.');

 // Shift ends match the screen, and an open shift cannot be closed early.
 for(const shift of ['1st','2nd','3rd'])
  assert.equal((await one('select app.ct_shift_end($1,$2)',[day,shift])).getTime(),shiftEnd(day,shift));
 // Midday today cannot be used as "now", so test the shift of today that is always still open.
 const today=await one('select app.today()::text');
 r=await as(dispatcher,'select public.ct_close_shift_v3($1,$2,$3)',[today,'mombasa','3rd']);
 assert.match(r.error,/has not ended/);
 r=await as(dispatcher,'select public.ct_close_shift_v3($1,$2,$3)',[day,'mombasa','1st']);
 assert.equal(r.ok,false);assert.match(JSON.stringify(r),/TST001A/,'A truck without a handover must block closing');
 // The older save functions are closed to staff; the page sends what it showed ("seen").
 const saveReport=async(user,p)=>{const at=await one('select max(reported_at)::text from public.ct_shift_handover where date=$1 and base_id=$2 and shift=$3 and truck_id=$4',[p.date,p.base_id,p.shift,p.truck_id]),
  lines=await one("select coalesce(jsonb_object_agg(id,updated_at),'{}') from public.trip_lines where date=$1 and base_id=$2 and shift=$3 and truck_id=$4",[p.date,p.base_id,p.shift,p.truck_id]);
  return as(user,'select public.ct_save_truck_report($1)',[{...p,seen:{at:at??null,lines}}])};
 r=await as(dispatcher,'select public.ct_save_trip_lines_v3($1)',[{}]);assert.match(r.error,/permission denied/);
 const handover=(state,shift='1st')=>saveReport(dispatcher,{date:day,base_id:'mombasa',shift,truck_id:trucks[0],handover_state:state,confirm_containers:[],lines:[]});
 r=await handover('loading');assert.equal(r.ok,true,JSON.stringify(r));
 r=await as(dispatcher,'select public.ct_close_shift_v3($1,$2,$3)',[day,'mombasa','1st']);
 assert.equal(r.ok,true,JSON.stringify(r));
 r=await handover('standby');assert.notEqual(r.ok,true,'A closed shift must refuse new reports');
 // Staff can only write through the checked functions.
 for(const sql of ["update public.shift_reports set closed_at=null","delete from public.trip_lines","update public.allocation_jobs set note='x'","insert into public.allocation_trucks(job_id,truck_id) values(gen_random_uuid(),gen_random_uuid())"]){
  r=await as(dispatcher,sql);assert.match(r?.error||'',/permission denied/,sql);
 }
 console.log('Shift closing, handover lock and direct-write protection passed.');
 // ---- Continuity ----
 const context=(date,user=dispatcher)=>as(user,'select public.ct_continuity_context($1,$2)',['mombasa',date]);
 const openFor=async(date,plate='TST003C')=>(await context(date)).open_work.filter(x=>x.plate===plate);
 const expected=async(date,shift)=>(await db.query('select t.plate from app.ct_shift_expected($1,$2,$3) e join public.trucks t on t.id=e.truck_id order by 1',[date,'mombasa',shift])).rows.map(r=>r.plate);
 const report=(date,shift,truck,state,lines=[])=>saveReport(dispatcher,{date,base_id:'mombasa',shift,truck_id:truck,handover_state:state,confirm_containers:[],lines});
 const long=await one("select id from public.job_types where not is_shunting order by sort_order limit 1");
 const main=(date,slot,truck)=>{const p=plan(date,slot,truck,{driver_id:null,trailer_id:null});p.jobs[0].job_type_id=long;return p};
 // Waiting for fuel carries to the next shift, day and month, although no shift was closed.
 const old='2026-10-05';
 r=await save(dispatcher,main(old,'1st',trucks[2]));assert.equal(r.ok,true,JSON.stringify(r));
 r=await report(old,'1st',trucks[2],'waiting_fuel');assert.equal(r.ok,true,JSON.stringify(r));
 assert.ok((await expected(old,'2nd')).includes('TST003C'));
 assert.ok((await expected('2026-12-05','1st')).includes('TST003C'));
 r=await context('2026-12-05');
 const work=r.open_work.find(x=>x.plate==='TST003C');
 assert.equal(work.state,'waiting_fuel');assert.equal(work.since,old);
 assert.equal((await openFor(old)).length,0);
 const finish=(user,extra={})=>as(user,'select public.ct_finish_work($1)',[{base_id:'mombasa',truck_id:trucks[2],line_id:work.line_id,before:'2026-12-05',outcome:'completed',note:'Delivered',...extra}]);
 assert.match((await finish(reader)).error,/permission denied/);
 assert.match((await finish(dispatcher)).error,/permission denied/);
 const resolve=async (user,shift,extra={})=>{
  const seen=await one("select max(reported_at)::text from public.ct_shift_handover where truck_id=$1 and date='2026-12-05' and shift=$2",[trucks[2],shift]);
  return as(user,'select public.ct_resolve_shift_job($1)',[{base_id:'mombasa',date:'2026-12-05',shift,truck_id:trucks[2],line_id:work.line_id,seen,actual:'2026-12-05T'+(shift==='1st'?'11':'18')+':00:00+03:00',outcome:'completed',location:'Sample gate',note:'Delivered',empty:'none',dispatch:'release',...extra}]);
 };
 // Secondary work spans shifts, keeps the main job reserved and is counted once.
 const side=(action,p,user=dispatcher)=>as(user,`select public.ct_side_work_${action}($1)`,[p]);
 const start={base_id:'mombasa',date:'2026-12-05',shift:'1st',truck_id:trucks[2],ethos_customer:'CUST-1',job_file:'__NO_FILE__',route:'Yard to wagon'};
 assert.match((await side('start',{...start,ethos_customer:''})).error,/client or consignee/);
 assert.match((await side('start',start,reader)).error,/not authorized/);
 // A pending receipt blocks all reporting routes, even for a supervisor.
 const receive=(user,date,shift,reason)=>as(user,reason===undefined?'select public.ct_confirm_handover($1,$2,$3)':'select public.ct_override_handover($1,$2,$3,$4)', ['mombasa',date,shift,...(reason===undefined?[]:[reason])]);
 const supervisor=await staff(['shift.enter','shift.reopen','any_date']);
 assert.match((await side('start',start)).error,/incoming handover/);
 assert.match((await report(start.date,'1st',trucks[2],'loading')).error,/incoming handover/);
 assert.match((await as(dispatcher,"select public.ct_close_shift_v3('2026-12-05','mombasa','1st')")).error,/incoming handover/);
 assert.match((await as(dispatcher,"select public.ct_confirm_offload(gen_random_uuid(),'2026-12-05','mombasa','1st',now())")).error,/incoming handover/);
 assert.match((await receive(dispatcher,start.date,'1st','Urgent')).error,/Supervisor/);
 assert.match((await receive(supervisor,start.date,'1st','   ')).error,/reason/);
 assert.equal((await receive(supervisor,start.date,'1st','Previous officer unavailable')).ok,true);
 assert.equal(await one("select supervisor_override and confirmed_by=$1 and note='Previous officer unavailable' from public.ct_handover_receipt where date='2026-12-05' and shift='1st'",[supervisor]),true);
 r=await side('start',start);assert.equal(r.ok,true,JSON.stringify(r));const sideId=r.id;
 assert.match((await side('start',start)).error,/already has open/);
 assert.equal(await one('select allocation_truck_id from public.ct_side_work where id=$1',[sideId]),work.line_id);
 assert.ok(!(await report('2026-12-05','1st',trucks[2],'available')).ok);
 assert.match((await resolve(dispatcher,'1st')).error,/secondary work/);
 r=await report('2026-12-05','1st',trucks[2],'waiting_job');assert.equal(r.ok,true,JSON.stringify(r));
 assert.ok((await expected('2026-12-05','2nd')).includes('TST003C'));
 const done={id:sideId,date:'2026-12-05',shift:'2nd',outcome:'done',trips:2,confirmed_offloaded:'true'};
 assert.match((await side('finish',{...done,confirmed_offloaded:undefined})).error,/Confirm the secondary offloads/);
 assert.match((await side('finish',{...done,trips:0})).error,/completed trips/);
 assert.match((await side('finish',done)).error,/incoming handover/);
 assert.ok((await receive(dispatcher,start.date,'2nd')).ok);
 r=await side('finish',done);assert.equal(r.ok,true,JSON.stringify(r));
 assert.match((await side('finish',done)).error,/already closed/);
 r=(await db.query("select shift,trips,activity_kind,activity_customer_name from public.trip_lines where truck_id=$1",[trucks[2]])).rows;
 assert.deepEqual(r,[{shift:'2nd',trips:2,activity_kind:'secondary',activity_customer_name:'Test Customer'}]);
 // The main job is still open, then ends with a record and stops carrying.
 assert.equal((await openFor('2026-12-05')).length,1);
 assert.match((await resolve(dispatcher,'1st')).error,/primary trip/);
 assert.match((await resolve(dispatcher,'1st',{outcome:'cancelled'})).error,/Supervisor/);
 r=await report('2026-12-05','2nd',trucks[2],'offloading',[{trips:1,units:2,unit_type:'containers',confirmed_offloaded:true}]);
 assert.ok(r.ok,JSON.stringify(r));
 assert.match((await resolve(dispatcher,'2nd',{empty:'pending'})).error,/empty return/);
 r=await resolve(dispatcher,'2nd');assert.ok(r.ok,JSON.stringify(r));
 assert.ok((await expected('2026-12-05','2nd')).includes('TST003C'));
 assert.ok(!(await expected('2026-12-05','3rd')).includes('TST003C'));
 assert.match((await resolve(dispatcher,'2nd')).error,/changed/);
 assert.equal((await openFor('2026-12-05')).length,0);
 assert.ok(!(await expected('2026-12-06','1st')).includes('TST003C'));
 assert.equal(await one("select count(*)::int from public.allocation_changes where note='Sample gate · Delivered'"),1);
 // Nairobi and other day bases have no handover: a main job without a completed trip stays open.
 r=await save(dispatcher,main('2026-11-10','day',trucks[1]));assert.equal(r.ok,true,JSON.stringify(r));
 r=await openFor('2026-12-05','TST002B');assert.equal(r.length,1);assert.equal(r[0].state,null);
 // Shunting planned again on a later day continues there; without a new plan the open line stays listed.
 const shunt=await one("select id from public.job_types where is_shunting order by sort_order limit 1");
 const daily=date=>{const p=plan(date,'day',trucks[0],{driver_id:null,trailer_id:null});p.jobs[0].job_type_id=shunt;return p};
 r=await save(dispatcher,daily('2026-12-08'));assert.equal(r.ok,true,JSON.stringify(r));
 assert.ok((await receive(dispatcher,'2026-12-08','1st')).ok);
 r=await report('2026-12-08','1st',trucks[0],'waiting_job');assert.equal(r.ok,true,JSON.stringify(r));
 assert.equal((await openFor('2026-12-09','TST001A')).filter(x=>x.date==='2026-12-08').length,1);
 r=await save(dispatcher,daily('2026-12-09'));assert.equal(r.ok,true,JSON.stringify(r));
 assert.equal((await openFor('2026-12-09','TST001A')).filter(x=>x.date==='2026-12-08').length,0);
 // Two people on one allocation: the second is refused until it has seen the first.
 const saveSeen=(seen,q)=>as(dispatcher,'select public.ct_save_allocation($1)',[{...q,seen}]),two=main('2026-09-21','1st',trucks[2]);
 r=await saveSeen(null,two);assert.equal(r.ok,true,JSON.stringify(r));
 r=await saveSeen(null,main('2026-09-21','1st',trucks[1]));assert.equal(r.changed,true);assert.equal(r.trucks,1);assert.ok(r.by&&r.seen);
 assert.equal(await one("select count(*)::int from public.allocation_trucks where date='2026-09-21' and truck_id=$1",[trucks[1]]),0,'Nothing written');
 assert.match((await saveSeen(undefined,two)).error,/Reload/);
 // Two people on one truck: the second save is refused until it has seen the first.
 const saveTruck=(seen,lines,state='loading')=>as(dispatcher,'select public.ct_save_truck_report($1)',[{date:'2026-09-20',base_id:'mombasa',shift:'1st',truck_id:trucks[2],handover_state:state,confirm_containers:[],lines,seen}]);
 const unseen={at:null,lines:{}},stored=async()=>(await db.query("select count(*)::int n,coalesce(sum(trips),0)::int t from public.trip_lines where date='2026-09-20' and truck_id=$1",[trucks[2]])).rows[0];
 r=await saveTruck(unseen,[{trips:2}]);assert.equal(r.ok,true,JSON.stringify(r));
 r=await saveTruck(unseen,[{trips:1}]);assert.equal(r.ok,false);assert.equal(r.changed,true);assert.equal(Number(r.trips),2);assert.equal(r.state,'loading');assert.ok(r.by);assert.deepEqual(await stored(),{n:1,t:2});
 const first=r.seen;r=await saveTruck(first,[{id:Object.keys(first.lines)[0],trips:2},{trips:1}]);assert.equal(r.ok,true,JSON.stringify(r));assert.deepEqual(await stored(),{n:2,t:3});
 r=await saveTruck(first,[]);assert.equal(r.changed,true,'An older view is refused again');
 assert.match((await saveTruck(undefined,[])).error,/Reload/);
 {
  // Planning the next day: who is still busy, and one unfinished job continuing on the new plan.
  const n=await staff(['allocation.edit','shift.enter','shift.close','any_date'],['nairobi']),D=k=>new Date(Date.parse(day+'T00:00:00Z')+(40+k)*86400000).toISOString().slice(0,10),ts=[];
  for(const x of ['OUT001A','OUT002B','OUT003C'])ts.push(await one("insert into public.trucks(plate,base_id) values($1,'nairobi') returning id",[x]));
  const planOf=(date,list,extra={})=>{const p=plan(date,'day',list[0],{driver_id:null,trailer_id:null},'nairobi');p.jobs[0].job_type_id=long;p.jobs[0].trucks=list.map(t=>({...p.jobs[0].trucks[0],truck_id:t}));return {...p,seen:null,...extra}},put=p=>as(n,'select public.ct_save_allocation($1)',[p]);
  const open=async date=>(await as(n,'select public.ct_continuity_context($1,$2)',['nairobi',date])).open_work.filter(w=>w.plate.startsWith('OUT'));
  // Reports for future dates are refused, so these are written directly.
  let q=await put(planOf(D(0),ts));assert.equal(q.ok,true,JSON.stringify(q));
  const lineOf=(date,t)=>one("select id from public.allocation_trucks where date=$1 and truck_id=$2 and status='active'",[date,t]);
  const trip=async(date,t,x)=>{const sr=await one("insert into public.shift_reports(date,base_id,shift) values($1,'nairobi','Day') on conflict(date,base_id,shift) do update set shift=excluded.shift returning id",[date]);
   await db.query("insert into public.trip_lines(shift_report_id,date,base_id,shift,truck_id,allocation_truck_id,trips,nil_reason,on_road,road_trips,started_date,started_shift) values($1,$2,'nairobi','Day',$3,$4,$5,$6,$7,$8,$9,$10)",[sr,date,t,await lineOf(date,t),x.trips||0,x.nil||null,!!x.road,x.road?1:null,x.road?date:null,x.road?'Day':null])};
  await trip(D(0),ts[0],{road:true});await trip(D(0),ts[1],{nil:'waiting'});await trip(D(0),ts[2],{trips:1});
  let w=await open(D(1));assert.deepEqual(w.map(x=>[x.plate,x.on_road,x.planned]),[['OUT001A',true,false],['OUT002B',false,false]]);assert.equal(w[1].plan.job_type_id,long);assert.equal(w[1].plan.ethos_customer,'CUST-1');assert.equal(w[1].plan.file_state,'none_yet');
  // Continuing links the two lines. A truck on the road, another truck's line or a wrong line is never linked.
  q=await put(planOf(D(1),[ts[1],ts[2],ts[0]],{continues:{[ts[1]]:w[1].line_id,[ts[2]]:w[1].line_id,[ts[0]]:w[0].line_id}}));assert.equal(q.ok,true,JSON.stringify(q));
  assert.equal(await one('select count(*)::int from public.allocation_trucks where moved_to_line is not null and truck_id=any($1)',[ts]),1);
  assert.equal((await open(D(1))).find(x=>x.plate==='OUT002B').continues_on,await lineOf(D(1),ts[1]));
  w=(await open(D(2))).filter(x=>x.plate==='OUT002B');assert.deepEqual([w.length,w[0].lines,w[0].since],[1,1,D(1)],'one job, not two');
  // Removed from the new plan: the old job is open again. Finished on the new plan: both are over.
  const now=await lineOf(D(1),ts[1]);await db.query("update public.allocation_trucks set status='replaced',replaced_at=now() where id=$1",[now]);assert.equal((await open(D(2))).find(x=>x.plate==='OUT002B').since,D(0));await db.query("update public.allocation_trucks set status='active',replaced_at=null where id=$1",[now]);
  await trip(D(1),ts[1],{trips:1});assert.equal((await open(D(2))).filter(x=>x.plate==='OUT002B').length,0);
  console.log('Still out: shown when planning, continued once, reopened when removed.');
 }
 console.log('Work of any age, fuel waiting and secondary work across shifts passed.');

 // The incoming shift confirms once what it received.
 r=await report('2026-12-05','2nd',trucks[1],'loading');assert.equal(r.ok,true,JSON.stringify(r));
 const confirm=(user,note)=>as(user,'select public.ct_confirm_handover($1,$2,$3,$4)',['mombasa','2026-12-05','3rd',note]);
 assert.match((await confirm(reader)).error,/not authorized/);
 r=await confirm(dispatcher,'One seal missing');assert.equal(r.ok,true,JSON.stringify(r));
 assert.match((await confirm(dispatcher)).error,/already confirmed/);
 r=(await context('2026-12-05')).receipts.find(x=>x.shift==='3rd');
 assert.equal(r.note,'One seal missing');assert.equal(r.items.find(x=>x.plate==='TST002B').state,'loading');

 // Two containers on one truck are one trip; a single number still fills both.
 r=await report('2026-12-05','3rd',trucks[1],'loading',[{trips:1,units:2,unit_type:'containers'},{units:3,unit_type:'containers'}]);
 assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.trips,4);assert.equal(Number(r.units),5);

 // Staff accounts: administrators only, and never lock yourself out.
 const boss=await staff(['users'],['mombasa']);
 const id=await one("insert into auth.users(email) values('new.person@example.test') returning id");
 const staffSave=(user,p)=>as(user,'select public.ct_staff_save($1)',[p]);
 const person={id,full_name:'New Person',permissions:['shift.enter'],bases:['mombasa'],active:true,temporary_password:true};
 assert.match((await staffSave(dispatcher,person)).error,/Not authorized/);
 assert.match((await as(dispatcher,'select public.ct_staff_list()')).error,/Not authorized/);
 assert.match((await staffSave(boss,{...person,bases:[]})).error,/at least one base/);
 assert.match((await staffSave(boss,{...person,permissions:['shift.enter','job_control']})).error,/Job control/);
 r=await staffSave(boss,person);assert.equal(r.ok,true,JSON.stringify(r));
 assert.match((await staffSave(boss,{id:boss,full_name:'Boss',permissions:['reports'],bases:['mombasa']})).error,/your own/);
 r=(await as(boss,'select public.ct_staff_list()')).find(x=>x.id===id);
 assert.equal(r.must_change_password,true);assert.deepEqual(r.permissions,['shift.enter']);
 await as(id,'select public.ct_password_changed()');
 assert.equal(await one('select must_change_password from public.profiles where id=$1',[id]),false);
 // Customer places: an administrator says what a place is, whose it is, and can correct a wrong answer.
 {
 await db.query("insert into public.gps_geofences(wialon_id,name,site_type) values(901,'CUST - Test place','customer'),(902,'Loading test','loading')");
 const [c1,c2]=[await one("insert into public.clients(name,free_hours) values('Place One',10) returning id"),await one("insert into public.clients(name,free_hours) values('Place Two',30) returning id")];
 const place=(p,user=boss)=>as(user,'select public.ct_customer_place($1)',[p]),state=async s=>(await db.query('select g.site_type,g.type_locked,c.client_id,c.free_hours::float hours from public.gps_geofences g left join public.client_geofences c on c.wialon_geofence_id=g.wialon_id where g.wialon_id=$1',[s])).rows;
 const none={kind:'customer',client:'',hours:null},first={site:901,kind:'customer',client:c1,hours:'5',seen:none};
 assert.match((await place(first,dispatcher)).error,/Administrator required/);assert.match((await place(first,id)).error,/Administrator required/);
 assert.match((await place({...first,client:''})).error,/Choose the customer/);assert.match((await place({...first,hours:'241'})).error,/0 to 240/);assert.match((await place({...first,kind:'yard'})).error,/Only a customer place/);assert.match((await place({...first,kind:'shop'})).error,/what kind/);assert.match((await place({...first,site:999})).error,/no longer in Wialon/);
 // A truck is already waiting there, with a delay case, when the answer is corrected.
 const v=await one("insert into app.ct_watch(truck,base,site,place,arrived,evidence) values($1,'mombasa',901,'CUST - Test place',now()-interval '12 hours','Wialon arrival') returning id",[trucks[0]]);
 const visit=async()=>(await db.query('select client,customer,free_hours::float hours,departed is null here from app.ct_watch where id=$1',[v])).rows[0];
 r=await place(first);assert.deepEqual(r,{ok:true,changed:true});assert.deepEqual(await state(901),[{site_type:'customer',type_locked:true,client_id:c1,hours:5}]);assert.deepEqual(await visit(),{client:c1,customer:'Place One',hours:5,here:true});
 await db.query("select app.ct_case($1,'mombasa','Customer delay',$2,'late',2,null,$3,now())",[trucks[0],'visit/'+v,v]);
 assert.match((await place(first)).error,/changed by someone else/);
 const seen={kind:'customer',client:c1,hours:5};r=await place({site:901,kind:'customer',client:c1,hours:'5.0',seen});assert.equal(r.changed,false);assert.equal(await one('select count(*)::int from app.ct_followup where visit_id=$1 and closed is null',[v]),1);
 // Wrong customer: replaced, never doubled; the old case is closed and a new one can still open.
 r=await place({site:901,kind:'customer',client:c2,hours:'',seen});assert.equal(r.ok,true,JSON.stringify(r));assert.deepEqual(await state(901),[{site_type:'customer',type_locked:true,client_id:c2,hours:null}]);assert.deepEqual(await visit(),{client:c2,customer:'Place Two',hours:30,here:true});
 assert.equal(await one('select count(*)::int from app.ct_followup where visit_id=$1 and closed is null',[v]),0);
 await db.query("select app.ct_case($1,'mombasa','Customer delay',$2,'late',2,null,$3,now())",[trucks[0],'visit/'+v,v]);assert.equal(await one('select count(*)::int from app.ct_followup where visit_id=$1 and closed is null',[v]),1);
 r=await place({site:901,kind:'customer',client:'',hours:'',seen:{kind:'customer',client:c2,hours:null}});assert.equal(r.ok,true);assert.deepEqual(await visit(),{client:null,customer:null,hours:null,here:true});
 // The minute check keeps the answer: no customer, no delay case.
 await db.query('select app.ct_monitor()');assert.equal((await visit()).customer,null);
 r=await place({site:901,kind:'yard',client:'',hours:'',seen:none});assert.equal(r.ok,true);assert.equal((await visit()).here,false);assert.deepEqual(await state(901),[{site_type:'yard',type_locked:true,client_id:null,hours:null}]);
 r=await place({site:902,kind:'customer',client:c1,hours:0,seen:{kind:'loading',client:'',hours:null}});assert.equal(r.ok,true);assert.deepEqual(await state(902),[{site_type:'customer',type_locked:true,client_id:c1,hours:0}]);
 assert.equal(await one("select count(*)::int from app.ct_journal where kind='customer place'"),5);
 assert.match((await db.query("select has_function_privilege('anon','public.ct_customer_place(jsonb)','execute') x")).rows[0].x+'',/false/);
 console.log('Customer places: match, correct, remove, retype and access passed.');
 }
 // Master data: one checked way to add and correct records; nothing is deleted.
 {
 const keeper=await staff(['master_data']),m=(p,user=keeper)=>as(user,'select public.ct_master_save($1)',[p]),all=u=>as(u,'select public.ct_master_data()');
 const find=async(kind,n)=>(await all(keeper))[kind].find(x=>x.name===n);
 assert.match((await m({kind:'driver',name:'X'},dispatcher)).error,/Only an administrator/);
 const look=await all(dispatcher);assert.equal(look.edit,false);assert.equal(look.ethos_names,null);assert.ok(look.drivers.every(d=>d.phone===null));
 r=await m({kind:'driver',name:'  Jane   Keeper ',phone:'0700 000 001',base_id:'mombasa'});assert.equal(r.ok,true,JSON.stringify(r));
 let jane=await find('drivers','Jane Keeper');assert.equal(jane.phone,'0700 000 001');
 assert.match((await m({kind:'driver',name:'JANE KEEPER'})).error,/already exists/);assert.match((await m({kind:'driver',name:'Z',phone:'call him'})).error,/phone number/);
 assert.match((await m({kind:'truck',name:'!!'})).error,/registration/);
 r=await m({kind:'truck',name:'mst 001 a',base_id:'mombasa',usual_driver_id:jane.id,wialon_unit_id:'555'});assert.equal(r.ok,true,JSON.stringify(r));
 const t1=await find('trucks','MST001A');assert.equal(t1.usual_driver_id,jane.id);
 assert.match((await m({kind:'truck',name:'MST-001A'})).error,/already exists/);assert.match((await m({kind:'truck',name:'MST002B',wialon_unit_id:'555'})).error,/already on MST001A/);assert.match((await m({kind:'truck',name:'MST002B',usual_driver_id:jane.id})).error,/usual driver of MST001A/);
 assert.equal((await m({...t1,kind:'truck',base_id:'nairobi'})).ok,true);assert.match((await m({...t1,kind:'truck'})).error,/changed by someone else/);
 // Leaving: marked not active, taken off the truck, still in the records.
 r=await m({...jane,kind:'driver',active:false});assert.equal(r.ok,true,JSON.stringify(r));assert.equal((await find('trucks','MST001A')).usual_driver_id,null);assert.equal((await find('drivers','Jane Keeper')).active,false);
 assert.match((await m({kind:'driver',name:'Jane Keeper'})).error,/not active/);
 // A client with its Ethos spellings.
 const e1=await one("insert into public.client_ethos_names(ethos_name) values('MASTER TEST LTD') returning id");
 r=await m({kind:'client',name:'Master Test',free_hours:5,ethos:[e1]});assert.equal(r.ok,true,JSON.stringify(r));let cl=await find('clients','Master Test');assert.deepEqual(cl.ethos.map(x=>x.id),[e1]);
 assert.match((await m({kind:'client',name:'Other Test',free_hours:5,ethos:[e1]})).error,/another client/);assert.equal((await m({...cl,kind:'client',ethos:[]})).ok,true);assert.deepEqual((await find('clients','Master Test')).ethos,[]);
 // Places and their GPS sites.
 await db.query("insert into public.gps_geofences(wialon_id,name,site_type) values(911,'Berth GPS','other'),(912,'Gate GPS','loading')");
 assert.match((await m({kind:'place',name:'Berth Test',sites:['911']})).error,/loading point or a customer/);
 r=await m({kind:'place',name:'Berth Test',sites:['911','912'],other_as:'loading'});assert.equal(r.ok,true,JSON.stringify(r));
 let pl=await find('places','Berth Test');assert.deepEqual(pl.sites,['911','912']);assert.equal(await one("select site_type||type_locked from public.gps_geofences where wialon_id=911"),'loadingtrue');
 assert.equal((await m({...pl,kind:'place',sites:['912']})).ok,true);assert.deepEqual((await find('places','Berth Test')).sites,['912']);assert.match((await m({kind:'place',name:'No such site',sites:['999999']})).error,/no longer in Wialon/);
 assert.match((await m({kind:'cargo',name:'Test cargo',unit:'boxes'})).error,/containers, coils or bags/);assert.equal((await m({kind:'cargo',name:'Test cargo',unit:'bags'})).ok,true);assert.equal((await m({kind:'type',name:'Test type'})).ok,true);
 assert.equal(await one("select has_function_privilege('anon','public.ct_master_save(jsonb)','execute') or has_function_privilege('anon','public.ct_master_data()','execute')"),false);
 console.log('Master data: add, correct, duplicates, not active, places and access passed.');
 }
 // Assign a job from an alert.
 {
 const tracker=await staff(['job_control','reports','dashboard','history']),chief=await staff(['job_control','shift.reopen','allocation.edit','any_date','dashboard']),other=await staff(['job_control','dashboard'],['nairobi']);
 const tk=[];for(const x of ['ASN001A','ASN002B','ASN003C','ASN004D'])tk.push(await add('trucks','plate',x));
 const [dv,dv2]=[await add('drivers','full_name','ASSIGN ONE'),await add('drivers','full_name','ASSIGN TWO')];
 await db.query("insert into public.ethos_customers(name,customer_name) values('CUST-A','Assign Customer') on conflict do nothing");
 await db.query("insert into public.ethos_sales_orders(name,company,docstatus,diesel_sale,description,customer,customer_name,consignee,created_at) select x,(select company from public.ct_erp_companies where enabled limit 1),1,false,'Transport','CUST-A','Assign Customer','ASSIGN CONSIGNEE',now()-interval '2 days' from unnest(array['SO-TST-2026-09001','SO-TST-2026-09002']) x");
 await db.query("insert into public.ethos_sync_log(at,mode,ok) values(now(),'headers:orders',true)");
 const now_=(await db.query("select d::text d,s from app.ct_running_shift('mombasa')")).rows[0],assign=(p,u=tracker)=>as(u,'select public.ct_assign_job($1)',[{truck:tk[0],file:'SO-TST-2026-09001',driver:dv,note:'Driver called',...p}]);
 assert.deepEqual((await db.query("select d::text d,s from app.ct_running_shift('mombasa','2026-12-10 05:59+03') union all select d::text,s from app.ct_running_shift('mombasa','2026-12-10 15:30+03') union all select d::text,s from app.ct_running_shift('nairobi','2026-12-10 05:59+03')")).rows.map(x=>x.d+x.s),['2026-12-093rd','2026-12-102nd','2026-12-10Day']);
 // One card per truck, one decision per journey.
 const move=(t,ago,stopped=true)=>one("insert into app.ct_movements(truck,base,started,stopped,km,location,finding,stage) values($1,'mombasa',now()-$2::interval,case when $3 then now()-$2::interval+interval '2 minutes' end,6,'Yard','No allocation at departure',0) returning id",[t,ago,stopped]);
 await move(tk[0],'20 minutes');await db.query('select app.ct_evaluate()');const target=await move(tk[0],'5 minutes');await move(tk[0],'40 minutes');await db.query('select app.ct_evaluate()');await db.query('select app.ct_evaluate()');
 const cases=t=>db.query('select id,move_id,closed is null as open,resolved_file from app.ct_followup where truck=$1 and move_id is not null',[t]).then(x=>x.rows);
 assert.equal((await cases(tk[0])).length,3);
 assert.match((await assign({},reader)).error,/cannot assign/);assert.match((await assign({},other)).error,/cannot work at that base/);assert.match((await assign({note:' '})).error,/driver said/);assert.match((await assign({file:'NOPE'})).error,/open Ethos job file/);
 const older=(await cases(tk[0])).find(x=>x.move_id!==target);
 assert.match((await assign({journey:older.move_id})).error,/Journey changed/);
 assert.equal((await cases(tk[0])).filter(x=>x.open).length,3);
 r=await assign({journey:target});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.cases,1);assert.equal(r.date,now_.d);
 const job=(await db.query('select j.tracking_by,j.ethos_customer,j.ethos_consignee,l.job_file,l.driver_id,l.slot from public.allocation_trucks l join public.allocation_jobs j on j.id=l.job_id where l.id=$1',[r.line])).rows[0];
 assert.deepEqual([job.tracking_by,job.ethos_customer,job.ethos_consignee,job.job_file,job.driver_id],['Test','CUST-A','ASSIGN CONSIGNEE','SO-TST-2026-09001',dv]);
 assert.deepEqual((await cases(tk[0])).filter(x=>x.move_id===target).map(x=>[x.open,x.resolved_file]),[[false,'SO-TST-2026-09001']]);
 assert.equal(await one('select issue from app.ct_coverage($1,now())',[tk[0]]),'Authorised');
 await db.query('select app.ct_evaluate()');assert.equal((await cases(tk[0])).filter(x=>x.open).length,2,'Keep the other two journeys open');
 assert.match((await assign({})).error,/already allocated/);
 // Added late to a whole-day plan: earlier shifts that had ended do not ask for it.
 {const d='2026-12-05',lt=await add('trucks','plate','ASN005E');const x=await save(chief,plan(d,'day',lt,{driver_id:null,trailer_id:null}));assert.equal(x.ok,true,JSON.stringify(x));const want=s=>one('select count(*)::int from app.ct_shift_expected($1,$2,$3) where truck_id=$4',[d,'mombasa',s,lt]);
 assert.equal(await want('1st'),1);await db.query("update public.allocation_jobs set tracking_by='Test',tracking_at='2026-12-05 17:58+03' where id=$1",[x.job_ids[0]]);assert.deepEqual([await want('1st'),await want('2nd'),await want('3rd')],[0,1,1])}
 // The same driver cannot be on two trucks, and tracking still cannot change the plan itself.
 r=await assign({truck:tk[1]});assert.equal(r.ok,false);assert.match(JSON.stringify(r),/on two trucks|already/);
 const mine={...plan(now_.d,r.slot||job.slot,tk[1],{driver_id:null,trailer_id:null})};
 assert.equal((await save(tracker,mine)).ok,false);assert.match((await as(tracker,'select public.ct_save_allocation($1)',[mine])).error||'refused',/./);
 await as(tracker,"update public.allocation_jobs set note='x' where date=$1 returning id",[now_.d]);assert.equal(await one("select count(*)::int from public.allocation_jobs where note='x'"),0);
 r=await assign({truck:tk[1],driver:dv2});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(await one("select count(*)::int from public.allocation_trucks where truck_id=any($1) and date=$2 and status='active'",[[tk[0],tk[1]],now_.d]),2);
 // Dispatch planned the truck without a file: only the file is added.
 const open={...plan(now_.d,job.slot,tk[2],{driver_id:null,trailer_id:null})};open.jobs[0].ethos_customer='CUST-A';r=await save(chief,open);assert.equal(r.ok,true,JSON.stringify(r));
 r=await assign({truck:tk[2],file:'SO-TST-2026-09002',driver:''});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(await one("select count(*)::int from public.allocation_trucks where truck_id=$1 and status='active' and job_file='SO-TST-2026-09002'",[tk[2]]),1);
 // Sending to the supervisor keeps the case open; the supervisor can approve a movement without a job.
 await move(tk[3],'10 minutes');await db.query('select app.ct_evaluate()');const [c4]=await cases(tk[3]);
 const act=(p,u=tracker)=>as(u,'select public.ct_truck_cases($1)',[{truck:tk[3],ids:[c4.id],note:'No answer',...p}]);
 assert.match((await act({op:'supervisor'},reader)).error,/permission/);assert.match((await act({op:'supervisor',ids:[]})).error,/Refresh/);assert.match((await act({op:'supervisor'},other)).error,/Refresh/);
 r=await act({op:'supervisor'});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(await one('select owner_name from app.ct_followup where id=$1',[c4.id]),'Supervisor');
 const ok=(u,due="now()+interval '2 hours'")=>one('select '+due).then(d=>as(u,'select public.ct_approve_movement($1)',[{truck:tk[3],journey:c4.move_id,purpose:'Fuelling',due:d.toISOString(),note:'Going for fuel'}]));
 assert.match((await ok(tracker)).error,/./);assert.equal((await cases(tk[3]))[0].open,true);
 r=await ok(chief);assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.cases,1);assert.equal((await cases(tk[3]))[0].open,false);
 assert.equal(await one("select has_function_privilege('anon','public.ct_assign_job(jsonb)','execute') or has_function_privilege('authenticated','app.ct_answer_journey(uuid,uuid,uuid,text,text)','execute')"),false);
 const duty=u=>as(u,"select public.ct_take_shift('mombasa')");
 assert.match((await duty(other)).error,/Tracking access/);
 assert.match((await duty(reader)).error,/Tracking access/);
 assert.ok(await duty(tracker)>=2);
 assert.match((await duty(chief)).error,/already taken/);
 assert.equal(await duty(tracker),0);
 const gap=await one("insert into app.ct_gaps(truck,base,starts) values($1,'mombasa',date_trunc('second',now())-interval '1 hour') returning starts",[tk[0]]);
 await db.query("select app.ct_case($1,'mombasa','GPS offline','gap/'||extract(epoch from $2::timestamptz-interval '15 min'),'Silent',2)",[tk[0],gap]);
 assert.equal(await one("select owner_name from app.ct_followup where truck=$1 and kind='GPS offline'",[tk[0]]),'Test');
 await db.query('update app.ct_gaps set ends=now() where truck=$1',[tk[0]]);
 await db.query('select app.ct_sync_recovery();select app.ct_sync_recovery()');
 assert.equal(await one("select count(*)::int from app.ct_journal where kind='Signal returned'"),1);
 assert.equal(await one("select closed is not null from app.ct_followup where truck=$1 and kind='GPS offline'",[tk[0]]),true);
 assert.equal((await cases(tk[0])).filter(x=>x.open).length,2);
 // A recovered signal must not close a case already under investigation.
 await db.query("insert into app.ct_gaps values($1,'mombasa',$2,now())",[tk[1],gap]);
 await db.query("select app.ct_case($1,'mombasa','GPS offline','gap/'||extract(epoch from $2::timestamptz-interval '15 min'),'Investigating',3)",[tk[1],gap]);
 await db.query('select app.ct_sync_recovery()');
 assert.equal(await one("select closed is null from app.ct_followup where truck=$1 and kind='GPS offline'",[tk[1]]),true);
 // Simulate the next shift. Duty carries over, personal acknowledgements do not happen automatically.
 await db.query("update app.ct_duty set boundary=boundary-interval '1 day' where base='mombasa'");
 await db.query("update app.ct_followup set opened=opened-interval '1 day' where duty_officer=$1",[tracker]);
 await db.query("update app.ct_journal set at=at-interval '1 day' where kind='Shift accepted'");
 assert.ok(await duty(chief)>=2);
 assert.equal(await one("select count(*)::int from app.ct_followup where truck=$1 and closed is null and duty_officer=$2 and acknowledged is null",[tk[0],chief]),2);
 assert.equal(await one("select owner_name from app.ct_followup where id=$1",[c4.id]),'Supervisor');
 console.log('Assign a job from an alert: one case per journey, today’s allocation, conflicts and access passed.');
 }
 // Page access: the database hides what the administrator hides, and both sides use the same rules.
 {
 const {PAGES,ROLES,levelsOf,permissionsFor}=await import('../public/access.mjs');
 // Case work can only be given by an administrator who holds it, as the Administrator role does.
 await db.query('update public.profiles set permissions=$2 where id=$1',[boss,permissionsFor(ROLES.admin.levels,true).permissions]);
 for(const [key,role] of Object.entries(ROLES)){
  const want=permissionsFor(role.levels,role.anyDate);r=await staffSave(boss,{...person,...want});assert.equal(r.ok,true,key+JSON.stringify(r));
  for(const pages of [want.pages,null]){await db.query('update public.profiles set pages=$2 where id=$1',[id,pages]);const l=levelsOf(want.permissions,pages);
   for(const p of ['map','delays','jobs','alerts','daily'])assert.equal(await as(id,'select app.ct_sees($1)',[p]),!!l[p],key+' '+p)}
 }
 for(const t of ['gps_last_position','gps_daily','gps_trips'])await db.query(`insert into public.${t} `+{gps_last_position:'(truck_id,at,lat,lon,place,speed) values($1,now(),0,0,$2,0)',gps_daily:'(truck_id,date,km) values($1,current_date,$2::text::numeric)',gps_trips:'(truck_id,started_at,ended_at,km) values($1,now(),now(),$2::text::numeric)'}[t],[trucks[0],t==='gps_last_position'?'Yard':'5']);
 const reads=t=>as(id,`select count(*)::int from public.${t}`);
 for(const [pages,n] of [[['today','map'],1],[['today','shift'],0]]){r=await staffSave(boss,{...person,pages});assert.equal(r.ok,true);for(const t of ['gps_last_position','gps_daily','gps_trips'])assert.equal(await reads(t),n,t+' '+pages)}
 assert.deepEqual((await as(boss,'select public.ct_staff_list()')).find(x=>x.id===id).pages.sort(),['shift','today']);
 assert.match((await staffSave(boss,{...person,permissions:['reports'],pages:['nonsense']})).error,/profiles_pages_known/);
 assert.match((await staffSave(boss,{...person,permissions:[],pages:['today']})).error,/at least one page/);
 r=await staffSave(boss,{...person,permissions:['reports'],pages:['today','reports']});assert.match((await as(id,'select public.ct_daily_report($1,$2)',['mombasa',day])).error,/Not authorized/);
 // Another base stays closed, whatever the pages.
 for(const t of ['allocation_jobs','allocation_trucks','allocation_saves']){await staffSave(boss,{...person,permissions:['allocation.view','any_date','reports','dashboard'],pages:null});assert.ok(await reads(t)>0,t);await staffSave(boss,{...person,permissions:['allocation.view','any_date','reports','dashboard'],bases:['naivasha'],pages:null});assert.equal(await reads(t),0,t)}
 // Nobody can widen their own access.
 r=await as(id,"update public.profiles set pages='{map}' where id=auth.uid() returning id");assert.ok(!r||r.ok===false);
 await staffSave(boss,person);console.log('Page access passed in the database.');
 }
 // The new tables are reachable only through these functions.
 for(const table of ['ct_side_work','ct_handover_receipt']){r=await as(boss,'select * from public.'+table);assert.match(r?.error||'',/permission denied/,table)}
 console.log('Handover receipt, container counting and staff accounts passed.');
 // ---- Daily management report ----
 {
 const d='2026-12-10',boss2=await staff(['shift.enter','shift.close','shift.reopen','allocation.edit','reports','any_date']);
 const daily=(user=boss2)=>as(user,'select public.ct_daily_report($1,$2)',['mombasa',d]);
 const sign=(extra={},user=boss2)=>as(user,'select public.ct_sign_daily_report($1)',[{base_id:'mombasa',date:d,...extra}]);
 const shift3=async s=>as(boss2,'select public.ct_close_shift_v3($1,$2,$3)',[d,'mombasa',s]);
 // Earlier parts of this test left open work. End it so this day holds only its own trucks.
 for(const {date} of (await db.query("select distinct date::text from public.ct_shift_handover order by 1")).rows)
  for(const shift of ['1st','2nd','3rd']) await db.query("update public.ct_shift_handover set state='available' where date=$1 and shift=$2",[date,shift]);await db.query("update public.allocation_trucks set finished_at=now(),finished_how='job_completed'");
 const two=plan(d,'day',trucks[0]);two.jobs[0].trucks.push({truck_id:trucks[1],driver_id:null,trailer_id:null,file_choice:'__NO_FILE__'});
 r=await save(dispatcher,two);assert.equal(r.ok,true,JSON.stringify(r));
 assert.match((await daily(reader)).error,/Not authorized/);
 for(const [s,start] of [['1st','06:30'],['2nd','16:00']])await db.query("insert into public.gps_trips(truck_id,started_at,ended_at,km) values($1,$2::timestamptz,$2::timestamptz+interval '1 hour',12)",[trucks[1],`${d}T${start}:00+03:00`]);
 r=await daily();
 assert.deepEqual([r.live.totals.expected,r.live.totals.missing,r.live.totals.missing_moved,r.live.totals.trips],[6,6,2,0]);
 assert.match((await sign({fingerprint:r.live.fingerprint,note:'x'})).error,/Close first: 1st shift, 2nd shift, 3rd shift/);
 // Trips and containers stay separate; a slip matches a note only for the same truck and a submitted note.
 assert.equal((await report(d,'1st',trucks[0],'waiting_job',[{trips:1,units:2,unit_type:'containers',dn_or_gate_pass:'GATE 4567'}])).ok,true);
 assert.equal((await report(d,'1st',trucks[1],'waiting_job',[{trips:0,nil_reason:'no_cargo'}])).ok,true);
 const note=(id,truck,status)=>db.query("insert into public.ethos_delivery_notes(name,docstatus,truck_id,slips,posting_date) values($1,$2,$3,array['4567'],$4)",[id,status,truck,d]);
 await note('DN-OTHER',trucks[1],1);await note('DN-DRAFT',trucks[0],0);assert.equal((await daily()).live.totals.matched_trips,0);
 await note('DN-RIGHT',trucks[0],1);r=await daily();
 assert.deepEqual([r.live.totals.trips,r.live.totals.containers,r.live.totals.matched_trips,r.live.totals.nil,r.live.totals.missing],[1,2,1,1,4]);assert.equal(r.live.work[0].delivery_note,'DN-RIGHT');
 assert.deepEqual(r.live.clients.map(c=>[c.customer,Number(c.trips)]),[['Test Customer',1]]);
 for(const s of ['2nd','3rd']){assert.ok((await receive(dispatcher,d,s)).ok);for(const t of trucks.slice(0,2))assert.equal((await report(d,s,t,'waiting_fuel')).ok,true);}
 for(const s of ['1st','2nd','3rd'])assert.equal((await shift3(s)).ok,true);
 r=await daily();assert.deepEqual([r.blockers,r.can_sign,r.live.totals.missing,Number(r.live.totals.closed_trips)],[[],true,0,1]);
 assert.match((await sign({fingerprint:'old'})).error,/figures changed/);assert.match((await sign({fingerprint:r.live.fingerprint},dispatcher)).error,/Only a supervisor/);
 assert.deepEqual(await sign({fingerprint:r.live.fingerprint}),{ok:true,version:1});assert.match((await sign({fingerprint:r.live.fingerprint})).error,/already signed/);
 // A later correction shows old and new figures, who reopened the shift and why, and needs its own signature.
 assert.equal((await as(boss2,'select public.reopen_shift($1,$2,$3,$4)',[d,'mombasa','1st','Missed one trip'])).ok,true);
 assert.equal((await report(d,'1st',trucks[0],'waiting_job',[{trips:3,units:2,unit_type:'containers'}])).ok,true);
 r=await daily();assert.equal(r.changes.length,1);assert.deepEqual([Number(r.changes[0].was.trips),Number(r.changes[0].now.trips),r.changes[0].reopen_reason],[1,3,'Missed one trip']);
 assert.equal(Number(r.versions[0].report.totals.trips),1);assert.match((await sign({fingerprint:r.live.fingerprint,reason:'x'})).error,/Close first: 1st shift/);
 assert.equal((await shift3('1st')).ok,true);r=await daily();assert.match((await sign({fingerprint:r.live.fingerprint})).error,/reason/);
 assert.deepEqual(await sign({fingerprint:r.live.fingerprint,reason:'One trip was missed'}),{ok:true,version:2});
 r=await daily();assert.deepEqual(r.versions.map(v=>[v.version,Number(v.report.totals.trips),v.changes.length]),[[2,3,1],[1,1,0]]);assert.equal(r.changes.length,0);
 // Work finished later, or a job file added later, does not disturb a signed day.
 await db.query("update public.allocation_trucks set finished_at=now(),finished_how='job_completed',job_file_state='not_sure',driver_id=null where date=$1",[d]);assert.equal((await daily()).changes.length,0);
 await assert.rejects(db.query('delete from public.ct_daily_report_version'),/cannot be changed/);await assert.rejects(db.query("update public.ct_daily_report_version set note='x'"),/cannot be changed/);
 r=await as(boss2,'select * from public.ct_daily_report_version');assert.match(r?.error||'',/permission denied/);
 r=await as(boss2,'select public.ct_daily_overview($1)',[d]);assert.deepEqual(r.map(x=>[x.base_id,x.signed.version,x.changed]),[['mombasa',2,false]]);
 // Bases without shifts sign one whole-day report, and gaps need an explanation.
 const n=await staff(['shift.enter','shift.close','shift.reopen','allocation.edit','reports','any_date'],['nairobi']),nt=[];
 for(const x of ['NBO001A','NBO002B'])nt.push(await one("insert into public.trucks(plate,base_id) values($1,'nairobi') returning id",[x]));
 const np=plan(d,'day',nt[0],{driver_id:null,trailer_id:null},'nairobi');np.jobs[0].trucks.push({truck_id:nt[1],driver_id:null,trailer_id:null,file_choice:'__NO_FILE__'});
 r=await save(n,np);assert.equal(r.ok,true,JSON.stringify(r));
 r=await saveReport(n,{date:d,base_id:'nairobi',shift:'Day',truck_id:nt[0],confirm_containers:[],lines:[{trips:2}]});assert.equal(r.ok,true,JSON.stringify(r));
 const nday=(t,lines)=>saveReport(n,{date:d,base_id:'nairobi',shift:'Day',truck_id:t,confirm_containers:[],lines}),nclose=()=>as(n,'select public.ct_close_shift_v3($1,$2,$3)',[d,'nairobi','Day']);
 assert.match((await nclose()).error,/NBO002B/);assert.equal((await nday(nt[1],[{trips:0,nil_reason:'no_cargo'}])).ok,true);r=await nclose();assert.equal(r.ok,true,JSON.stringify(r));
 // A truck added after closing is the only way a gap reaches the signature.
 nt.push(await one("insert into public.trucks(plate,base_id) values('NBO003C','nairobi') returning id"));r=await save(n,plan(d,'day',nt[2],{driver_id:null,trailer_id:null},'nairobi'));assert.equal(r.ok,true,JSON.stringify(r));
 r=await as(n,'select public.ct_daily_report($1,$2)',['nairobi',d]);assert.deepEqual([r.live.totals.expected,r.live.totals.missing,Number(r.live.totals.trips)],[3,1,2]);
 const ns=extra=>as(n,'select public.ct_sign_daily_report($1)',[{base_id:'nairobi',date:d,fingerprint:r.live.fingerprint,...extra}]);
 assert.match((await ns()).error,/Explain the trucks/);assert.equal((await ns({note:'Truck in workshop'})).ok,true);
 console.log('Daily report, signing, corrections and delivery-note matching passed.');
 }
 {
  // Storage: clean-up, warning, and a backup file that really can be put back.
  const {collect,pack}=await import('../public/backup.mjs'),{restore}=await import('../release/restore-backup.mjs'),{writeFileSync,mkdtempSync,rmSync}=await import('node:fs'),{join}=await import('node:path'),{tmpdir}=await import('node:os');
  await db.query("insert into cron.job_run_details(status,start_time) select 'succeeded',now()-n*interval '1 day' from generate_series(1,10) n");
  await db.query("insert into public.gps_sync_log(mode,ok,at) select 'today',true,now()-n*interval '1 day'-interval '1 hour' from generate_series(1,20) n");
  await db.query("insert into public.ethos_sync_log(mode,ok,at) select 'x',true,now()-n*interval '1 day'-interval '1 hour' from generate_series(1,20) n");
  const print=async()=>{const all=(await db.query("select sch||'.'||tab t from app.ct_backup_tables('live') order by 1")).rows,o={};for(const {t} of all)o[t]=await one("select count(*)||md5(coalesce(string_agg(to_jsonb(x)::text,'|' order by to_jsonb(x)::text),'')) from "+t+' x');return o};
  const was=await print(),clean=await one('select app.ct_cleanup()');
  assert.equal(clean.job_log,4);assert.equal(clean.gps_log,7);assert.equal(clean.ethos_log,7);
  assert.deepEqual(await print(),was,'the clean-up touches nothing but the logs');
  assert.equal(await one("select count(*)::int from cron.job where jobname='ct-cleanup'"),1);
  for(const sql of ["select public.ct_storage_status()","select public.ct_backup_start('live')","select public.ct_backup_part('live','public.audit_log')","select public.ct_backup_done('{}')"])assert.match((await as(dispatcher,sql)).error,/Administrator required/);
  let st=await as(boss,'select public.ct_storage_status()');assert.equal(st.due,true);assert.equal(st.warn,false);assert.deepEqual(st.old,[]);
  for(const t of ['auth.users','vault.secrets','public.trucks'])assert.match((await as(boss,"select public.ct_backup_part('live',$1)",[t])).error,/Unknown table/);
  assert.deepEqual((await as(boss,"select public.ct_backup_start('auth')")),{tables:[],big:[]});
  await db.query("insert into public.audit_log(table_name,row_id,action) select 'test',n::text,'INSERT' from generate_series(1,2500) n");
  let late=0;
  const call=async(name,a)=>{
   if(name==='ct_backup_start')return as(boss,'select public.ct_backup_start($1)',[a.p_source]);
   const r=await as(boss,'select public.ct_backup_part($1,$2,$3::jsonb)',[a.p_source,a.p_table,a.p_after===null?null:JSON.stringify(a.p_after)]);assert.equal(r.error,undefined,r.error);return r;
  };
  const before=await print(),made=await collect('live',call);
  assert.ok(made.rows>2500);assert.equal(made.tables,Object.keys(before).length);
  const dir=mkdtempSync(join(tmpdir(),'ct-')),file=join(dir,'b.json.gz');
  try{
   writeFileSync(file,Buffer.from(await (await pack(made.text)).arrayBuffer()));
   assert.match((await as(boss,'select public.ct_backup_done($1)',[{source:'live',tables:3,rows:1,bytes:1}])).error,/not complete/);
   await as(boss,'select public.ct_backup_done($1)',[{source:'live',tables:made.tables,rows:made.rows,bytes:1}]);
   st=await as(boss,'select public.ct_storage_status()');assert.equal(st.due,false);assert.ok(st.last_at);
   // Damage the records, then put the file back: every table must be exactly as it was.
   await db.query("set session_replication_role=replica");await db.query("delete from public.allocation_trucks");await db.query("update public.trucks set plate=plate||'X'");await db.query("set session_replication_role=origin");
   assert.equal((await restore(db,file)).rows,made.rows);assert.deepEqual(await print(),before);
   const cut=join(dir,'cut');writeFileSync(cut,made.text.slice(0,-200));await assert.rejects(restore(db,cut));assert.deepEqual(await print(),before);
  }finally{rmSync(dir,{recursive:true})}
  await db.query("create schema backup_20200101; create table backup_20200101.public__audit_log as select * from public.audit_log; create table backup_20200101.notes as select 1 a");
  const old=await collect('backup_20200101',call);assert.equal(old.tables,2);assert.equal(old.rows,1+await one('select count(*)::int from public.audit_log'));
  assert.equal((await as(boss,'select public.ct_storage_status()')).old[0].name,'backup_20200101');
  console.log('Clean-up, storage warning, backup and restore passed.');
 // Independent daily reasons, release protection and immutable history.
 {
  const k=await add('trucks','plate','TST037A');
  const reason=(u,day,why,seen=null,note=null)=>as(u,"select public.ct_fleet_save('mombasa',$1,$2,$3,$4,null,$5)",[day,k,why,note,seen]);
  const board=async day=>(await as(reader,"select public.ct_fleet_board('mombasa',$1)",[day])).find(x=>x.id===k);
  const d='2026-12-12',next='2026-12-13';
  assert.equal((await reason(reader,d,'yard')).ok,false);
  assert.equal((await reason(dispatcher,d,'other')).ok,false);
  assert.ok(Array.isArray(await reason(dispatcher,d,'accident',null,'Inspection required')));
  const x=await board(next);
  assert.equal(x.reason,'accident');
  assert.match(JSON.stringify(await save(dispatcher,plan(next,'day',k))),/unavailable/);
  assert.match((await reason(dispatcher,next,'yard')).error,/changed/);
  await reason(dispatcher,next,'yard',x.version);
  assert.equal((await board(next)).history.length,2);
  assert.equal((await board(d)).reason,'accident');
  assert.equal((await board('2026-12-14')).reason,null);
  assert.equal((await save(dispatcher,plan(next,'day',k))).ok,true);
  assert.match((await reason(dispatcher,next,'breakdown')).error,/assigned/);
  console.log('Fleet permissions, history, stale changes, allocation guard and release passed.');
 // Three shifts with an accepted handover. A released truck remains in the shift it left.
 {
  const k=await add('trucks','plate','TST038A'),t=await add('trucks','plate','TST038B'),date='2026-11-01';
  const user=await staff(['allocation.view','allocation.edit','shift.enter','shift.close','shift.reopen','any_date']);
  const initial=main(date,'day',k);
  initial.jobs[0].trucks.push({...initial.jobs[0].trucks[0],truck_id:t});
  assert.equal((await save(user,initial)).ok,true);
  const a=await one('select id from public.allocation_trucks where truck_id=$1',[k]);
  const close=s=>as(user,'select public.ct_close_shift_v3($1,$2,$3)',[date,'mombasa',s]);
  const check=async(s,n)=>assert.equal((await expected(date,s)).filter(x=>x.startsWith('TST038')).length,n);
  const free=await add('trucks','plate','TST040A');
  const unassigned=()=>as(user,"select public.ct_report_unassigned('mombasa',$1)",[date]);
  const saveReason=why=>as(user,"select public.ct_fleet_save('mombasa',$1,$2,$3,'Workshop',null,$4)",[date,free,why,undefined]);
  assert.ok(Array.isArray(await saveReason('service')));
  assert.equal((await as(user,"select public.ct_report_unassigned('nairobi',$1)",[date])).ok,false);
  for(const shift of ['1st','2nd','3rd']){
   const hand=await as(user,'select public.ct_confirm_handover($1,$2,$3)', ['mombasa',date,shift]);
   if(shift==='1st')assert.match(hand.error,/no handover/);else assert.ok(hand.ok,JSON.stringify(hand));
   if(shift!=='3rd')assert.equal((await report(date,shift,k,shift==='1st'?'gatepass':'offloading',shift==='1st'?[]:[{trips:1,units:2,unit_type:'containers'}])).ok,true);
   assert.equal((await report(date,shift,t,'waiting_load')).ok,true);
   if(shift==='2nd'){
    const stamp=await one("select reported_at::text from public.ct_shift_handover where truck_id=$1 and shift='2nd'",[k]);
    const payload={line_id:a,truck_id:k,date,shift,base_id:'mombasa',seen:stamp,outcome:'completed',location:'Nyali',actual:date+'T17:05:00+03:00',note:'Receipt 388',empty:'none',dispatch:'release'};
    const finish=p=>as(user,'select public.ct_resolve_shift_job($1)',[p]);
    assert.match((await finish({...payload,seen:null})).error,/reload/);
    assert.equal((await finish(payload)).ok,true);
    assert.equal((await as(user,"select public.ct_fleet_board('mombasa',$1)",[date])).find(x=>x.id===k).reason,'yard');
   }
   await check(shift,shift==='3rd'?1:2);
   const missing=await expected(date,shift);
   for(const name of missing.filter(x=>!x.startsWith('TST038'))){
    const tid=await one('select id from public.trucks where plate=$1',[name]);
    await report(date,shift,tid,'standby');
   }
   const result=await close(shift);assert.ok(result.ok,JSON.stringify(result));
  }
  const snapshot=await unassigned();
  assert.equal(snapshot.closed['1st'].find(x=>x.id===free).reason,'service');
  assert.ok(!snapshot.closed['2nd'].some(x=>x.id===k));
  assert.ok(snapshot.closed['3rd'].some(x=>x.id===k));
  const who=await staff(['allocation.edit','any_date'],['mombasa','nairobi']);
  assert.equal(await as(who,"select public.ct_transfer_base($1,$2,'mombasa','nairobi','Service')",[free,date]),true);
  assert.ok(!(await unassigned()).current.some(x=>x.id===free));
  assert.deepEqual((await unassigned()).closed,snapshot.closed);
  await check('1st',2);await check('2nd',2);await check('3rd',1);
  assert.equal((await as(user,"select public.reopen_shift($1,'mombasa','2nd','Review gate time')",[date])).ok,true);
  assert.ok((await close('2nd')).ok);await check('2nd',2);
  assert.equal(await one('select sum(trips)::int from public.trip_lines where truck_id=$1',[k]),1);
  assert.ok(!(await unassigned()).closed['2nd'].some(x=>x.id===free));
  console.log('Three shifts, release, frozen roster, stale save and reclose passed.');
 }
 }
 }
 {
  const u=await staff(['allocation.edit','allocation.view','any_date'],['mombasa','nairobi']);
  const transfer=(id,who=u)=>as(who,"select public.ct_transfer_base($1,'2026-11-02','mombasa','nairobi','Workshop move')",[id]);
  const id=await add('trucks','plate','TST039A');
  const own=(day)=>one('select base from app.ct_fleet_roster($1) where truck=$2',[day,id]);
  assert.equal((await transfer(id,dispatcher)).ok,false);
  await as(u,"select public.ct_fleet_save('mombasa','2026-11-01',$1,'service',null,null,null)",[id]);
  assert.equal(await transfer(id),true);
  assert.equal((await transfer(id)).ok,false);
  assert.equal(await own('2026-11-01'),'mombasa');
  assert.equal(await own('2026-11-03'),'nairobi');
  const alloc=(day,k,base)=>save(u,{...main(day,'day',k),base_id:base});
  assert.equal((await alloc('2026-11-03',id,'nairobi')).ok,false);
  const rows=await as(u,"select public.ct_base_summary('2026-11-03')");
  assert.equal(rows.find(r=>r.id===id).changes[0].reason,'Workshop move');
  assert.equal(rows.find(r=>r.id===id).reason,'service');
  const released=await one("select id from public.trucks where plate='TST038A'");
  const result=await alloc('2026-11-01',released,'nairobi');
  assert.ok(result.ok,JSON.stringify(result));
  assert.equal(await one("select app.ct_owner($1,'2026-11-02')",[released]),'nairobi');
  assert.equal(await one('select base_id from public.trucks where id=$1',[released]),'mombasa');
  assert.equal(await one('select sum(trips)::int from public.trip_lines where truck_id=$1',[released]),1);
  assert.equal((await alloc('2026-11-02',released,'mombasa')).ok,false);
  console.log('Base transfer, access, hold and released trip history passed.');
 }
 {
  const id=await add('trucks','plate','TST041A'),d='2026-09-01';
  const u=await staff(['allocation.view','allocation.edit','any_date']);
  const plan41=await save(u,main(d,'day',id));assert.ok(plan41.ok,JSON.stringify(plan41));
  const line=await one('select id from public.allocation_trucks where truck_id=$1',[id]);
  await db.query("insert into public.ct_shift_handover(date,base_id,shift,truck_id,allocation_truck_id,state) values ($1,'mombasa','3rd',$2,$3 ,'standby')",[d,id,line]);
  assert.ok((await receive(dispatcher,'2026-09-02','1st')).ok);
  await db.query("insert into public.ct_shift_handover(date,base_id,shift,truck_id,allocation_truck_id,state) values ('2026-09-02','mombasa','1st',$1,$2,'gatepass')",[id,line]);
  assert.equal(await one("select state from app.ct_unfinished_lines('mombasa','2026-09-02') where truck_id=$1",[id]),'standby');
  assert.equal(await one("select issue from app.ct_coverage($1,now())",[id]),'Movement pending dispatch review');
  const rep=await one("insert into public.shift_reports(date,base_id,shift) values ($1,'mombasa','1st') on conflict(date,base_id,shift) do update set shift=excluded.shift returning id",[d]);
  await db.query("insert into public.trip_lines(shift_report_id,truck_id,allocation_truck_id,trips,on_road,road_trips,started_date,started_shift) values($1,$2,$3,0,true,1,$4,'1st')",[rep,id,line,d]);
  const daily41=await one("select app.ct_daily_build('mombasa',$1)",[d]);
  const road=daily41.rows.filter(x=>x.answer==='road');
  assert.equal(road.filter(x=>x.truck_id===id).length,3);
  assert.equal(daily41.totals.road,new Set(road.map(x=>x.truck_id)).size);
  assert.equal(daily41.totals.road_shifts,road.length);
  console.log('Historical handovers, dispatch review and unique road totals passed.');
 }
}finally{await db.end()}
