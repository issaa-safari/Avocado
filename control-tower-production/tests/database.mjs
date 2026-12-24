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
}finally{await db.end()}
