import {readFileSync} from 'node:fs';
import {whole} from './kit.mjs';
import {stillOut} from '../../public/still-out.mjs';
import {reconcile} from '../../public/fleet.mjs';
await whole('fleet',async ({check,open,nav,scope,id,assert,day,says,sys})=>{
 await check('Loading shunts remain visible and current jobs do not double count',()=>{
  const roster=Array.from({length:19},(_,id)=>({id:String(id+1)}));
  const open_work=roster.map(t=>({plate:t.id,truck_id:t.id,state:'loading',plan:{job_type_id:'s'}}));
  const earlier=stillOut({date:'2026-12-28',today:'2026-12-29',types:[{id:'s',is_shunting:true}],continuity:{open_work}},'day');
  assert.equal(earlier.length,19);
  assert.equal(reconcile(roster,[{trucks:open_work.slice(0,8)}],earlier,[]).counts.Allocated,19);
 });
 await check('Save a reason, carry to tomorrow, release and assign to draft',async()=>{
  const p=await open('admin');await nav(p,'allocation');await scope(p,'mombasa',day(0));
  const row=p.locator('[data-fleet="'+id.trucks[1]+'"]'),reason=row.locator('[data-fld="why"]');
  const save=async()=>{await row.locator('[data-action="fleet-save"]').click();await says(p,/Reason saved/)};
  await reason.selectOption('breakdown');await row.locator('[data-fld="memo"]').fill('Gearbox');await save();
  await scope(p,'mombasa',day(1));assert.equal(await reason.inputValue(),'breakdown');
  assert.equal(await row.locator('[data-action="fleet-assign"]').count(),0);
  await reason.selectOption('yard');await save();
  await row.locator('[data-action="fleet-assign"]').click();
  assert.equal(await row.count(),0);
  assert.equal(await p.locator('.job [data-rfield="truck_id"]').first().inputValue(),id.trucks[1]);
  await p.context().close();
 });
 await check('Both reports and CSV include unassigned reasons without work or NIL entries',async()=>{
  const p=await open('admin');await nav(p,'allocation');await scope(p,'mombasa',day(0));
  const row=p.locator('[data-fleet="'+id.trucks[1]+'"]');
  await row.locator('[data-fld="why"]').selectOption('breakdown');
  await row.locator('[data-fld="memo"]').fill('Gearbox');
  await row.locator('[data-action="fleet-save"]').click();await says(p,/Reason saved/);
  for(const kind of ['allocation','shift']){
   if(kind==='shift')await nav(p,'shift');
   await p.click('[data-action="report-'+kind+'"]');
   const section=p.locator('.unassignedReport');
   assert.match(await section.textContent(),/BreakdownGearbox/);
   assert.match(await section.textContent(),/Reason pending/);
   await p.emulateMedia({media:"print"});assert.ok(await section.isVisible());
   await p.emulateMedia({media:"screen"});
   const [file]=await Promise.all([p.waitForEvent('download'),p.click('[data-action="export"]')]);
   const csv=readFileSync(await file.path(),'utf8');
   assert.match(csv,/Unassigned · Unavailable/);
   assert.match(csv,/Gearbox.*Breakdown/);
  }
  await p.context().close();
 });
 await check('Transfer a parked truck and check the receiving board and history',async()=>{
  const p=await open('admin');await nav(p,'allocation');await scope(p,'mombasa',day(0));
  const row=p.locator('[data-fleet="'+id.trucks[1]+'"]');
  await row.locator('[data-action="fleet-transfer"]').click();
  await p.locator('dialog input[data-f="dest"][value="nairobi"]').check();
  await p.fill('dialog textarea','Received at Nairobi yard');
  await p.click('dialog button[type="submit"]');await says(p,/transferred to Nairobi/);
  assert.equal(await row.count(),0);
  await scope(p,'nairobi',day(0));
  assert.match(await row.textContent(),/Received at Nairobi yard/);
  assert.match(await row.textContent(),/Operating · Nairobi · Home · Mombasa/);
  await p.context().close();
 });
 await check('A backdated plan and its report show standby without creating an allocation',async()=>{
  const type=(await sys.db.query("select id from public.job_types where not is_shunting and active limit 1")).rows[0].id;
  const payload={date:day(-2),slot:'day',base_id:'mombasa',jobs:[{job_type_id:type,ethos_customer:'C-ALPHA',trucks:[{truck_id:id.trucks[3],file_choice:'__NO_FILE__'}]}],confirm_moves:[],reasons:{},still_out:{}};
  const result=await sys.asPerson(id.staff.admin,c=>c.query('select public.ct_save_allocation_plan_v2($1) as saved',[payload]));
  assert.ok(result.rows[0].saved.ok,JSON.stringify(result.rows));
  await sys.db.query("insert into public.ct_shift_handover(date,base_id,shift,truck_id,allocation_truck_id,state) select date,base_id,'3rd',truck_id,id,'standby' from public.allocation_trucks where date=$1 and truck_id=$2",[day(-2),id.trucks[3]]);
  const p=await open('admin');await nav(p,'allocation');await scope(p,'mombasa',day(-1));
  assert.match(await p.innerText('.stillout'),/KZA103C[\s\S]*Standby/);
  await p.click('[data-action="report-allocation"]');
  const rows=p.locator('.tablewrap tbody tr',{hasText:'KZA103C'});
  assert.equal(await rows.count(),1);
  assert.match(await rows.innerText(),/Carried forward/);
  assert.equal((await sys.db.query('select count(*)::int n from public.allocation_trucks where date=$1',[day(-1)])).rows[0].n,0);
  await p.context().close();
 });
});
