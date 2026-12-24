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
 const handover=(state,shift='1st')=>as(dispatcher,'select public.ct_save_trip_lines_v3($1)',[{date:day,base_id:'mombasa',shift,truck_id:trucks[0],handover_state:state,confirm_containers:[],lines:[]}]);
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
 const report=(date,shift,truck,state,lines=[])=>as(dispatcher,'select public.ct_save_trip_lines_v3($1)',[{date,base_id:'mombasa',shift,truck_id:truck,handover_state:state,confirm_containers:[],lines}]);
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
 assert.match((await finish(reader)).error,/Not authorized/);
 assert.match((await finish(dispatcher,{note:' '})).error,/note/);
 assert.match((await finish(dispatcher,{line_id:trucks[0]})).error,/changed/);

 // Secondary work spans shifts, keeps the main job reserved and is counted once.
 const side=(action,p,user=dispatcher)=>as(user,`select public.ct_side_work_${action}($1)`,[p]);
 const start={base_id:'mombasa',date:'2026-12-05',shift:'1st',truck_id:trucks[2],ethos_customer:'CUST-1',job_file:'__NO_FILE__',route:'Yard to wagon'};
 assert.match((await side('start',{...start,ethos_customer:''})).error,/client or consignee/);
 assert.match((await side('start',start,reader)).error,/not authorized/);
 r=await side('start',start);assert.equal(r.ok,true,JSON.stringify(r));const sideId=r.id;
 assert.match((await side('start',start)).error,/already has open/);
 assert.equal(await one('select allocation_truck_id from public.ct_side_work where id=$1',[sideId]),work.line_id);
 assert.match((await report('2026-12-05','1st',trucks[2],'available')).error,/Secondary work is still open/);
 assert.match((await finish(dispatcher)).error,/secondary work/);
 r=await report('2026-12-05','1st',trucks[2],'waiting_job');assert.equal(r.ok,true,JSON.stringify(r));
 assert.ok((await expected('2026-12-05','2nd')).includes('TST003C'));
 const done={id:sideId,date:'2026-12-05',shift:'2nd',outcome:'done',trips:2};
 assert.match((await side('finish',{...done,trips:0})).error,/completed trips/);
 r=await side('finish',done);assert.equal(r.ok,true,JSON.stringify(r));
 assert.match((await side('finish',done)).error,/already closed/);
 r=(await db.query("select shift,trips,activity_kind,activity_customer_name from public.trip_lines where truck_id=$1",[trucks[2]])).rows;
 assert.deepEqual(r,[{shift:'2nd',trips:2,activity_kind:'secondary',activity_customer_name:'Test Customer'}]);
 // The main job is still open, then ends with a record and stops carrying.
 assert.equal((await openFor('2026-12-05')).length,1);
 r=await finish(dispatcher);assert.deepEqual(r,{ok:true,lines:1});
 assert.equal((await openFor('2026-12-05')).length,0);
 assert.ok(!(await expected('2026-12-06','1st')).includes('TST003C'));
 assert.equal(await one("select count(*)::int from public.allocation_changes where note='Delivered'"),1);
 // Nairobi and other day bases have no handover: a main job without a completed trip stays open.
 r=await save(dispatcher,main('2026-11-10','day',trucks[1]));assert.equal(r.ok,true,JSON.stringify(r));
 r=await openFor('2026-12-05','TST002B');assert.equal(r.length,1);assert.equal(r[0].state,null);
 // Shunting planned again on a later day continues there; without a new plan the open line stays listed.
 const shunt=await one("select id from public.job_types where is_shunting order by sort_order limit 1");
 const daily=date=>{const p=plan(date,'day',trucks[0],{driver_id:null,trailer_id:null});p.jobs[0].job_type_id=shunt;return p};
 r=await save(dispatcher,daily('2026-12-08'));assert.equal(r.ok,true,JSON.stringify(r));
 r=await report('2026-12-08','1st',trucks[0],'waiting_job');assert.equal(r.ok,true,JSON.stringify(r));
 assert.equal((await openFor('2026-12-09','TST001A')).filter(x=>x.date==='2026-12-08').length,1);
 r=await save(dispatcher,daily('2026-12-09'));assert.equal(r.ok,true,JSON.stringify(r));
 assert.equal((await openFor('2026-12-09','TST001A')).filter(x=>x.date==='2026-12-08').length,0);
 console.log('Work of any age, fuel waiting and secondary work across shifts passed.');

 // The incoming shift confirms once what it received.
 r=await report('2026-12-05','2nd',trucks[2],'loading');assert.equal(r.ok,true,JSON.stringify(r));
 const confirm=(user,note)=>as(user,'select public.ct_confirm_handover($1,$2,$3,$4)',['mombasa','2026-12-05','3rd',note]);
 assert.match((await confirm(reader)).error,/not authorized/);
 r=await confirm(dispatcher,'One seal missing');assert.equal(r.ok,true,JSON.stringify(r));
 assert.match((await confirm(dispatcher)).error,/already confirmed/);
 r=(await context('2026-12-05')).receipts[0];
 assert.equal(r.note,'One seal missing');assert.equal(r.items.find(x=>x.plate==='TST003C').state,'loading');

 // Two containers on one truck are one trip; a single number still fills both.
 r=await report('2026-12-05','3rd',trucks[2],'loading',[{trips:1,units:2,unit_type:'containers'},{units:3,unit_type:'containers'}]);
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
 // The new tables are reachable only through these functions.
 for(const table of ['ct_side_work','ct_handover_receipt']){r=await as(boss,'select * from public.'+table);assert.match(r?.error||'',/permission denied/,table)}
 console.log('Handover receipt, container counting and staff accounts passed.');
}finally{await db.end()}
