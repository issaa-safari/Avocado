/* eslint-disable @typescript-eslint/no-require-imports */
// Clicks through the real screens in the sample-data preview, with every outside request refused.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const origin='https://preview.test',shots=process.env.SHOTS;
async function run(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-preview-'));
 execFileSync(process.execPath,[path.join(__dirname,'../preview/build.mjs'),dir]);
 for(const f of fs.readdirSync(dir))assert.ok(!/supabase\.co|sb_publishable|autotrucks\.co\.ke/.test(fs.readFileSync(path.join(dir,f),'utf8')),f+' names a live address');
 const browser=await chromium.launch(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),errors=[];
 const T={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css'};
 const open=async(role,file='app.html',options={viewport:{width:1280,height:900}},at='2026-12-23T18:00:00+03:00')=>{
  const context=await browser.newContext({serviceWorkers:'block',...options}),page=await context.newPage();page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date(at));
  page.on('pageerror',e=>errors.push(role+': '+e.message));page.on('dialog',d=>{errors.push('Browser dialog: '+d.message());d.dismiss()});
  await page.route('**/*',route=>{const u=new URL(route.request().url()),f=path.join(dir,u.pathname);
   if(u.origin!==origin||!fs.existsSync(f)){if(!u.pathname.endsWith('favicon.ico'))errors.push('Outside request '+u.href);return route.abort()}
   return route.fulfill({contentType:T[path.extname(f)],body:fs.readFileSync(f)})});
  await page.addInitScript(r=>{if(r!=='x')window.name='role:'+r},role);await page.goto(origin+'/'+file);
  return page;
 };
 const text=page=>page.innerText('#content'),dialog=page=>page.locator('dialog.ask'),submit=page=>page.click('dialog.ask button[type=submit]');
 const calls=(page,name)=>page.evaluate(n=>window.previewCalls.filter(c=>c[0]===n).map(c=>c[1].p||c[1]),name);
 const says=(page,re)=>page.waitForFunction(s=>new RegExp(s).test(document.querySelector('#notice').textContent),re.source);
 const snap=async(page,name)=>{if(shots)await page.screenshot({path:path.join(shots,name+'.png')})};
 try{
  // Today: unfinished work of any age, and what the shift still owes.
  let page=await open('supervisor');await page.waitForSelector('.metric[data-page="map"]');
  assert.match(await text(page),/2nd shift: handover pending/);assert.match(await text(page),/2 unfinished job|3 unfinished job/);await page.click('[data-action="goto"][data-to="unfinished"]');assert.match(await text(page),/KZC 113A[\s\S]*2026-12-07 16 day\(s\)/);
  assert.equal(await page.locator('[data-action="finish-work"]').count(),0);assert.equal(await page.locator('#nav [data-page="staff"]').count(),0);await snap(page,"unfinished");
  await page.click('#content [data-to="shift"] >> nth=0');assert.equal((await calls(page,"ct_finish_work")).length,0);
  // Handover receipt.
  await page.click('#nav [data-page="today"]');await snap(page,'today');
  await page.click('[data-to="shift"][data-shift="2nd"] >> nth=0');
  assert.equal(await page.locator('[data-action="save-trip"],[data-action="paste-open"],[data-action="side-start"]').count(),0);
  assert.ok(await page.isDisabled('[data-action="close-shift"]'));
  assert.equal(await page.locator('[data-action="override-receipt"]').count(),1);
  await page.click('[data-action="receive"]');await submit(page);await says(page,/Handover confirmed/);
  assert.match(await text(page),/Handover confirmed by Joseph/);
  // Secondary work: finish the open one, start another.
  const card=id=>page.locator('details[data-truck="'+id+'"]');
  await card('t4').locator('summary').click();await snap(page,'shift');await card('t4').locator('[data-action="side-finish"]').click();await submit(page);await says(page,/Secondary work saved/);
  assert.match(await page.innerText('.metrics'),/Completed trips\s+1/);
  await card('t1').locator('summary').click();await card('t1').locator('[data-action="side-start"]').click();
  await submit(page);assert.match(await dialog(page).innerText(),/Choose a client or consignee/);
  await page.fill('dialog.ask [data-filter=ethos_customer]','highland');await page.selectOption('dialog.ask [data-f=ethos_customer]','C2');
  assert.match(await page.innerText('dialog.ask [data-f=job_file]'),/01202/);assert.doesNotMatch(await page.innerText('dialog.ask [data-f=job_file]'),/01201/);
  await page.selectOption('dialog.ask [data-f=job_file]','SO-MSA-2026-01202');await submit(page);await says(page,/Secondary work started/);
  // A truck report: main job stays reserved, handover state is needed.
  await card('t1').locator('[data-action="add-trip"]').click();
  // Unsaved work survives a reload, is listed on Today and can be reopened.
  await card('t2').locator('summary').click();await card('t2').locator('select[data-hfield]').selectOption('waiting_fuel');
  await page.reload();await says(page,/recovered/);assert.ok(await page.isVisible('.shifttruck >> nth=0'),'A reload stays on the same page');await page.click('#nav [data-page="today"]');assert.match(await text(page),/2 unsaved truck report/);
  await page.click('[data-action="open-draft"]');await card('t2').locator('summary').click();assert.equal(await card('t2').locator('select[data-hfield]').inputValue(),'waiting_fuel');
  await page.click('#reload');await submit(page);await page.waitForFunction(()=>document.querySelector('#notice').hidden);
  await page.click('#nav [data-page="today"]');assert.doesNotMatch(await text(page),/unsaved/);
  // WhatsApp report: review, fix, save.
  await page.click('#nav [data-page="shift"]');await page.click('[data-action="paste-open"]');
  await page.fill('#pasteText','DATE 23/12/2026 REPORT\nSAMPLE LOADS\n2nd shift\nKZA 101A = 2 trips\nKZB 107A = 2 trips\nKZB 108D = 1 trip\nKZA 105E = nil\nTotal trips = 5');
  await page.click('[data-action="paste-read"]');await snap(page,'paste');assert.match(await text(page),/Total matches: 5/);
  assert.equal(await page.locator('[data-pfield="use"]:checked').count(),3,'An unknown truck is never ticked by itself');
  await page.click('[data-action="paste-save"]');await submit(page);await says(page,/need attention/);assert.match(await text(page),/Choose the status at handover/);assert.equal((await calls(page,'ct_save_truck_report')).length,0);
  await page.selectOption('[data-pall]','waiting_job');await page.selectOption('[data-pfield="nil_reason"]','no_cargo');await page.check('[data-prow="2"][data-pfield="use"]');
  await page.click('[data-action="paste-save"]');await submit(page);await says(page,/4 line\(s\) saved/);
  let sent=await calls(page,'ct_save_truck_report');assert.deepEqual(sent.map(p=>[p.truck_id,p.handover_state,p.lines.at(-1).trips]).sort(),[['t1','waiting_job',2],['t5','waiting_job',0],['t7','waiting_job',2],['t8','waiting_job',1]].sort());
  // Two people report the same truck: the second is asked, and nothing is lost in silence.
  const other=(state,trips)=>page.evaluate(async([state,trips])=>{const rpc=(n,b)=>fetch('/rpc/'+n,{method:'POST',body:JSON.stringify(b)}).then(r=>r.json());const p={date:'2026-12-23',base_id:'mombasa',shift:'2nd',truck_id:'t2',handover_state:state,lines:[{trips}],seen:{at:null,lines:{}}};const r=await rpc('ct_save_truck_report',{p});if(r.changed)return rpc('ct_save_truck_report',{p:{...p,seen:r.seen}});return r},[state,trips]);
  const t2=()=>card('t2').locator('select[data-hfield]'),openT2=async()=>{if(!await card('t2').evaluate(e=>e.open))await card('t2').locator('summary').click()};
  await openT2();await t2().selectOption('loading');assert.equal((await other('at_customer',1)).ok,true);await card('t2').locator('[data-action="save-trip"]').click();
  await page.waitForSelector('dialog.ask');assert.match(await dialog(page).innerText(),/Sample colleague saved .*1 trip/);await page.click('dialog.ask [data-cancel]');await says(page,/still here/);assert.equal(await t2().inputValue(),'loading');
  await card('t2').locator('[data-action="save-trip"]').click();await page.check('dialog.ask input[value="theirs"]');await submit(page);await says(page,/Their report was kept/);await openT2();assert.equal(await t2().inputValue(),'at_customer');
  await t2().selectOption('standby');await other('waiting_fuel',1);await card('t2').locator('[data-action="save-trip"]').click();assert.match(await dialog(page).innerText(),/Confirm offloads/);await submit(page);await page.check('dialog.ask input[value="mine"]');await submit(page);await says(page,/saved successfully/);await openT2();assert.equal(await t2().inputValue(),'standby');
  // A report for another day offers to open that day.
  await page.click('[data-action="paste-open"]');await page.fill('#pasteText','22/12/2026 3rd shift\nKZA 101A 1 trip');await page.click('[data-action="paste-read"]');await page.click('[data-action="paste-scope"]');
  await page.click('[data-action="override-receipt"]');
  await dialog(page).locator('textarea').fill('Officer unavailable');
  await submit(page);await says(page,/Supervisor override recorded/);
  await page.waitForSelector('[data-action="paste-save"]');
  assert.equal(await page.inputValue('#date'),'2026-12-22');assert.equal(await page.locator('[data-pfield="use"]:checked').count(),0,'Already reported trucks start unticked');
  await page.click('[data-action="paste-close"]');await page.click('#nav [data-page="today"]');await page.click('[data-action="goto-now"]');await page.waitForFunction(()=>document.querySelector('#date').value==='2026-12-23');
  // Allocation: bulk trucks and searchable lists.
  await page.click('#nav [data-page="allocation"]');await page.click('[data-action="edit-allocation"]');await page.click('[data-action="add-many"] >> nth=0');
  await page.fill('dialog.ask textarea','KZC 115C kzc116d KZX 999X');await submit(page);await says(page,/2 truck\(s\) added. Not found: KZX999X/);
  await page.locator('select[data-search="Driver"] + .picker').last().click();await page.fill('dialog.ask input[type=search]','noor');
  assert.equal(await page.locator('dialog.ask option').count(),1);await page.click('dialog.ask [data-cancel]');assert.equal(await dialog(page).count(),0);
  // Someone else saves the plan meanwhile: the person chooses.
  await page.click('[data-action="discard-allocation"]');if(await dialog(page).count())await submit(page);await page.click('[data-action="edit-allocation"]');await page.fill('[data-jfield="note"] >> nth=0','Mine');await page.locator('[data-jfield="note"]').first().blur();
  const slot=await page.locator('[data-action="slot"].primary').getAttribute('data-value');await page.clock.setFixedTime(new Date('2026-12-23T18:05:00+03:00'));
  await page.evaluate(async slot=>{const go=p=>fetch('/rpc/ct_save_allocation',{method:'POST',body:JSON.stringify({p})}).then(r=>r.json()),p={date:'2026-12-23',base_id:'mombasa',slot,jobs:[],seen:null},r=await go(p);if(r.changed)await go({...p,seen:r.seen})},slot);
  await page.click('[data-action="save-allocation"] >> nth=0');await submit(page);await page.waitForSelector('dialog.ask input[value="theirs"]');assert.match(await dialog(page).innerText(),/Sample colleague saved it/);
  await page.click('dialog.ask [data-cancel]');await says(page,/still here/);await page.click('[data-action="save-allocation"] >> nth=0');await submit(page);await page.check('dialog.ask input[value="mine"]');await submit(page);await says(page,/Allocation saved/);
  await snap(page,'allocation');await page.click('#nav [data-page="registers"]');await page.click('[data-action="register-tab"][data-value="drivers"]');assert.match(await text(page),/ALLOCATED ON 2026-12-23/i);
  await page.click('#nav [data-page="reports"]');assert.ok((await text(page)).length>100);
  await page.context().close();
  // Leaving with unsaved work asks what to do with it.
  page=await open('dispatcher');await page.waitForSelector('.tasks');assert.equal(await page.locator('#nav [data-page="delays"],#nav [data-page="staff"]').count(),0);
  await page.click('#nav [data-page="allocation"]');await page.click('[data-action="edit-allocation"]');await page.click('#signOut');assert.match(await dialog(page).innerText(),/Keep it for my next sign-in/);await submit(page);
  assert.ok(await page.isHidden('#workspace'));assert.ok(await page.isVisible('#gate'));await page.context().close();
  // Management can look but not change.
  page=await open('management');await page.waitForSelector('.tasks');
  for(const p of ['allocation','shift']){await page.click('#nav [data-page="'+p+'"]');assert.equal(await page.locator('[data-action="edit-allocation"],[data-action="paste-open"],[data-action="receive"],[data-action="save-trip"]').count(),0)}
  await page.context().close();
  // Daily report: gaps first, numbers open their trucks, then close, sign and correct.
  page=await open('supervisor');await page.waitForSelector('[data-action="daily-go"]');assert.match(await text(page),/Sign yesterday’s report/);await page.click('[data-action="daily-go"]');await page.waitForSelector('.signline');
  assert.equal(await page.inputValue('#date'),'2026-12-22');let t=await text(page);assert.match(t,/signature overdue/i);assert.match(t,/2 truck shifts with no report/i);assert.match(t,/1 of them moved 2 km or more by GPS/);assert.match(t,/Close first: 3rd shift/);
  assert.ok(await page.isDisabled('[data-action="daily-sign"]'));assert.match(await page.innerText('#content table >> nth=0'),/KZA 103C[\s\S]*KZB 108B|KZA 103C/);await snap(page,'daily');
  await page.click('[data-metric="matched"]');assert.match(await text(page),/SAMPLE-DN-1206/);await page.click('[data-metric="trips"]');const listed=await page.locator('#dailyBehind + .tablewrap tbody tr td:nth-child(6)').allInnerTexts();
  assert.equal(listed.reduce((n,x)=>n+Number(x),0),Number(await page.innerText('[data-metric="trips"] strong')),'A number equals the rows behind it');
  await page.click('[data-action="daily-copy"]');const wa=await page.inputValue('dialog.ask textarea');assert.match(wa,/PROVISIONAL/);assert.match(wa,/No report: 2 truck shifts/);assert.ok(wa.length<1500);await page.click('dialog.ask [data-cancel]');
  // Fill the two gaps, close the shift and sign.
  for(const id of ['t3','t8']){
   await page.click('#nav [data-page="daily"]');await page.click('[data-action="goto"][data-truck="'+id+'"]');
   if(await page.locator('[data-action="receive"]').count()){await page.click('[data-action="receive"]');await submit(page);await says(page,/Handover confirmed/)}
   const c=page.locator('details[data-truck="'+id+'"]');await c.locator('select[data-hfield]').selectOption('waiting_job');
   await c.locator('[data-action="save-trip"]').first().click();await page.waitForFunction(()=>/saved/i.test(document.querySelector('#notice').textContent));
  }
  await page.click('[data-action="close-shift"]');await submit(page);await page.waitForTimeout(200);await page.click('#nav [data-page="daily"]');await page.waitForSelector('[data-action="daily-sign"]:not([disabled])');
  await page.click('[data-action="daily-sign"]');await submit(page);await says(page,/version 1/);await page.waitForSelector('.signline');assert.match(await text(page),/Signed · version 1/i);assert.equal(await page.locator('[data-action="daily-sign"]').count(),0);
  // A signed report with a correction shows the old and new figure, the reason and who made it.
  await page.click('[data-action="daily-day"][data-step="-1"]');await page.waitForFunction(()=>/Signed · version 2/i.test(document.querySelector('#content').innerText));t=await text(page);
  assert.match(t,/One trip was missed on the first count/);assert.match(t,/Weighbridge slip found/);const now2=Number(await page.innerText('[data-metric="trips"] strong'));await snap(page,'daily-signed');
  await page.selectOption('[data-daily-view]','1');assert.equal(Number(await page.innerText('[data-metric="trips"] strong')),now2-1);assert.match(await text(page),/Viewing signed version 1 of 2/i);
  assert.match(await page.innerText('.signline'),/Signed trips \(version 1\)/i);await page.selectOption('[data-daily-view]','live');await page.click('[data-metric="trips"]');
  if(shots)await page.pdf({path:path.join(shots,'daily.pdf'),format:'A4',margin:{top:'10mm',bottom:'10mm',left:'8mm',right:'8mm'}});await page.context().close();
  page=await open('management');await page.click('#nav [data-page="daily"]');await page.waitForSelector('.signline');assert.equal(await page.locator('[data-action="daily-sign"],[data-action="goto"]').count(),0);assert.match(await text(page),/ALL BASES/i);await page.context().close();
  // Staff and access: start from a role, change single pages, see the menu that person gets.
  // Planning tomorrow in Nairobi: the truck on the road is shown, the unfinished job continues once.
  page=await open('admin');await page.waitForSelector('.tasks');await page.click('#nav [data-page="allocation"]');
  await page.selectOption('#base','nairobi');await page.waitForSelector('[data-action="report-allocation"]');await page.fill('#date','2026-12-24');await page.dispatchEvent('#date','change');await page.waitForSelector('.stillout');
  assert.match(await page.innerText('.stillout'),/2 trucks[\s\S]*KZC 116D[\s\S]*On the road[\s\S]*KZC 117E[\s\S]*Not finished/);assert.doesNotMatch(await page.innerText('.stillout'),/KZC 118F/);
  await page.click('[data-action="edit-allocation"]');await page.click('[data-action="copy-previous"]');await says(page,/still on the road: KZC 116D/);
  assert.match(await page.innerText('.job'),/Continues the job from 2026-12-23/);await page.click('[data-action="remove-job"]');
  await page.click('[data-action="continue-job"]');await says(page,/KZC 117E continues its job/);assert.match(await page.innerText('.stillout'),/In this plan/);assert.equal(await page.locator('.job').count(),1);await snap(page,'still-out');
  await page.click('[data-action="save-allocation"]');await submit(page);await says(page,/saved/);
  sent=(await calls(page,'ct_save_allocation')).at(-1);assert.deepEqual(Object.keys(sent.continues),['t17']);assert.equal(sent.jobs[0].trucks[0].file_choice,'SO-MSA-2026-01203');assert.equal(sent.jobs[0].ethos_consignee.toUpperCase(),'UPLAND STORES');
  assert.match(await page.innerText('.job'),/Continues the job from 2026-12-23/);await page.click('[data-action="report-allocation"]');assert.match(await page.innerText('.tablewrap'),/KZC 116D[\s\S]*On the road/);
  await page.context().close();
  page=await open('admin');await page.waitForSelector('.tasks');await page.click('#nav [data-page="staff"]');await page.waitForSelector('[data-action="staff-add"]');await page.click('[data-action="staff-add"]');
  const pick=(p,l)=>page.locator('.pagerow input[data-key="'+p+'"][value="'+l+'"]').check({force:true}),seen=()=>page.innerText('.seen');
  await page.click('[data-action="staff-save"]');await says(page,/Enter the full name/);
  await page.fill('[data-acc="full_name"]','New Clerk');await page.fill('[data-acc="email"]','clerk@example.com');await page.check('[data-acc="base"][value="mombasa"]',{force:true});
  await page.click('[data-action="staff-save"]');await says(page,/Choose a role/);await page.check('[data-acc="role"][value="clerk"]',{force:true});assert.doesNotMatch(await seen(),/Live map\n/);
  await pick('map','see');await pick('reports','');assert.match(await seen(),/Shift closing can work[\s\S]*Live map[\s\S]*Hidden:[^\n]*Other reports/);assert.equal(await page.locator('[data-acc="role"]:checked').count(),0);await snap(page,'staff');
  await page.click('[data-action="staff-save"]');await page.waitForFunction(()=>/Temporary password for New Clerk/.test(document.querySelector('dialog.ask')?.textContent));await submit(page);await page.waitForSelector('td:has-text("New Clerk")');
  assert.match(await text(page),/clerk@example.com[\s\S]*Custom[\s\S]*Mombasa[\s\S]*Temporary password/);
  sent=(await calls(page,'ct_staff_save'))[0];assert.deepEqual(sent.permissions,['reports','shift.close','shift.enter']);assert.deepEqual(sent.pages,['today','shift','unfinished','map','daily','registers']);assert.equal(sent.temporary_password,true);
  await page.click('tr:has-text("Amina") [data-action="staff-edit"]');assert.ok(await page.isChecked('[data-acc="role"][value="dispatcher"]'));await page.click('[data-action="staff-back"]');await page.waitForSelector('[data-action="staff-add"]');await page.context().close();
  // Each role gets only its pages; a typed address cannot open a hidden one.
  const {PAGES,ROLES}=await import('../public/access.mjs');
  for(const [role,r] of Object.entries(ROLES)){
   page=await open(role);await page.waitForSelector('.tasks');assert.deepEqual(await page.locator('#nav [data-page]').evaluateAll(x=>x.map(b=>b.dataset.page)),PAGES.filter(p=>r.levels[p.id]).map(p=>p.id),role);
   for(const p of PAGES){await page.evaluate(x=>{location.hash=x},p.id);await page.waitForFunction(x=>document.querySelector('#title').textContent===x,r.levels[p.id]?p.label:'Today').catch(()=>assert.fail(role+' '+p.id));if(!r.levels[p.id])await page.evaluate(()=>{location.hash='registers'})}
   await page.context().close();
  }
  // Trucks now: map, one truck, delays, jobs, alerts. Old links and the date survive.
  page=await open('supervisor','app.html#fleet');await page.waitForSelector('.pin');assert.equal(await page.innerText('#title'),'Live map');await snap(page,'map');
  assert.ok(await page.isHidden('#scope'));assert.equal(await page.locator('.tile').count(),0);
  const chips=await page.locator('.chips b').allInnerTexts();assert.equal(chips.slice(1).reduce((n,x)=>n+Number(x),0),Number(chips[0]),'Every truck is in one group');
  await page.click('.mapzoom [data-zoom="1"]');await page.fill('#trackSearch','kza101');assert.equal(await page.locator('#content tbody tr').count(),1);assert.equal(await page.evaluate(()=>document.activeElement.id),'trackSearch');
  await page.click('.pin');await page.waitForSelector('#truckPanel');assert.match(await page.innerText('#truckPanel'),/KZA 101A[\s\S]*Driver[\s\S]*Ali Mwangome[\s\S]*Jobs, last 7 days/);await snap(page,'truck');
  await page.click('#truckPanel [data-action="goto"]');assert.equal(await page.innerText('#title'),'Shift closing');assert.equal(await page.locator('#truckPanel').count(),0);
  await page.fill('#find','highland');await page.waitForSelector('#found button');await page.click('#found button >> nth=0');await page.waitForSelector('#truckPanel');await page.click('[data-action="truck-close"]');
  await page.click('#nav [data-page="delays"]');assert.match(await text(page),/Late\n1|Late\n2/i);await snap(page,'delays');for(const v of ['visits','customers']){await page.click('[data-action="track-tab"][data-value="'+v+'"]');assert.ok(await page.locator('tbody tr').count()>1,v)}
  await page.click('#nav [data-page="jobs"]');assert.match(await text(page),/Highland Steel/);assert.doesNotMatch(await text(page),/Unassigned|\b[0-9a-f]{8}\b/);await snap(page,'jobs');
  await page.click('#nav [data-page="alerts"]');assert.match(await text(page),/Waiting too long at a customer|Waiting at a customer/);await snap(page,'alerts');assert.equal(await page.locator('[data-card]').count(),new Set(await page.locator('[data-card]').evaluateAll(x=>x.map(e=>e.dataset.card))).size,'One card per truck');
  await page.click('#nav [data-page="registers"]');for(const v of ['drivers','trackers','places','trucks'])await page.click('[data-action="register-tab"][data-value="'+v+'"]');
  await page.click('#nav [data-page="reports"]');await page.click('[data-action="report-gps"]');assert.match(await text(page),/GPS DISTANCE/);
  for(const [was,is] of [['integrations','Today'],['exceptions','Alerts'],['customers','Customer delays'],['drivers','Master data']]){await page.evaluate(x=>{location.hash=x},was);await page.waitForFunction(x=>document.querySelector('#title').textContent===x,is)}
  assert.doesNotMatch(await page.innerText('body'),/Integration|Wialon|authorized|ERP|geofence/i);await page.context().close();
  // Alerts: the tracking team puts a moving truck on the allocation; dispatch completes it.
  page=await open('tracking');await page.waitForSelector('.tasks');await page.click('#nav [data-page="alerts"]');await page.waitForSelector('[data-card="t15"]');await snap(page,'alerts-tracking');
  assert.equal(await page.locator('[data-action="approve-move"]').count(),0,'Only a supervisor approves a movement');assert.equal(await page.locator('[data-card]').first().getAttribute('data-card'),'t15');
  await page.click('[data-card="t15"] [data-action="assign-job"]');await snap(page,'assign');assert.match(await dialog(page).innerText(),/Latest Ethos trip of this truck/);
  await submit(page);assert.match(await dialog(page).innerText(),/Complete: What did the driver say/);
  await page.selectOption('dialog.ask select[data-f=driver]','d15');await page.selectOption('dialog.ask select[data-f=from]','p1');await page.fill('dialog.ask textarea','Loaded at the port');await submit(page);await says(page,/KZC 115C is on the Mombasa allocation/);
  sent=(await calls(page,'ct_assign_job'))[0];assert.deepEqual([sent.truck,sent.file,sent.driver,sent.from,sent.to],['t15','SO-MSA-2026-01203','d15','p1','']);assert.equal(await page.locator('[data-card="t15"] [data-action="assign-job"]').count(),0);
  await page.click('details.ended > summary');await page.click('[data-card="t17"] [data-action="to-supervisor"]');await page.fill('dialog.ask textarea','Driver does not answer');await submit(page);await says(page,/with the supervisor/);
  await page.click('[data-action="track-group"][data-value="sent"]');assert.equal(await page.locator('[data-card]').count(),1);
  await page.click('#nav [data-page="jobs"]');await page.click('[data-action="track-tab"][data-value="ethos"]');await snap(page,'ethos');assert.equal(await page.locator('[data-action="assign-job"]').count(),0,'Linked or old trips are not offered');
  const db=await page.evaluate(()=>sessionStorage.getItem('ct-preview-db'));await page.context().close();
  page=await open('dispatcher');await page.evaluate(x=>sessionStorage.setItem('ct-preview-db',x),db);await page.reload();await page.waitForSelector('text=added by tracking');await snap(page,'today-tracking');
  assert.match(await text(page),/KZC 115C needs To, cargo, trailer/);assert.doesNotMatch(await text(page),/1st shift: [^\n]*\n[^\n]*KZC 115C/);await page.click('[data-action="added-open"]');assert.match(await text(page),/ADDED BY TRACKING[\s\S]*STILL TO COMPLETE: TO, CARGO, TRAILER|Added by tracking[\s\S]*Still to complete: To, cargo, trailer/i);assert.match(await text(page),/On GPS/);assert.equal(await page.locator('[data-action="place-link"]').count(),0);await page.context().close();
  page=await open('supervisor');await page.waitForSelector('.tasks');await page.click('#nav [data-page="alerts"]');await page.click('[data-card="t16"] [data-action="approve-move"]');await page.check('dialog.ask input[value=Fuelling]');await page.fill('dialog.ask textarea','Going for fuel');await submit(page);await says(page,/is approved/);assert.equal(await page.locator('[data-card="t16"] [data-action="approve-move"]').count(),0);
  await page.click('#nav [data-page="jobs"]');await page.click('[data-action="track-tab"][data-value="ethos"]');assert.equal(await page.locator('[data-action="assign-job"][data-truck="t15"]').count(),1);await page.context().close();
  page=await open('tracking','app.html',{viewport:{width:390,height:844},isMobile:true,hasTouch:true});await page.waitForSelector('.tasks');await page.evaluate(()=>{location.hash='alerts'});await page.waitForSelector('[data-card="t15"]');await snap(page,'alerts-phone');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await page.click('[data-card="t15"] [data-action="assign-job"]');await snap(page,'assign-phone');await page.context().close();
  page=await open('admin','app.html',{viewport:{width:390,height:844},isMobile:true,hasTouch:true});await page.waitForSelector('.tasks');await page.evaluate(()=>{location.hash='registers'});await page.waitForSelector('[data-action="master-edit"][data-id]');await snap(page,'master-phone');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);await page.context().close();
  // Master data: everyone looks, the administrator corrects, and a place is linked to GPS.
  page=await open('dispatcher');await page.waitForSelector('.tasks');await page.click('#nav [data-page="registers"]');await page.waitForSelector('text=View only');assert.equal(await page.locator('[data-action="master-edit"],[data-action="master-gap"]').count(),0);await page.context().close();
  page=await open('admin');await page.waitForSelector('.tasks');await page.click('#nav [data-page="registers"]');await page.click('.todo-list summary');await snap(page,'master');await page.click('[data-action="master-gap"][data-id="driver"]');assert.equal(await page.locator('[data-action="master-edit"][data-id]').count(),4);
  await page.click('[data-action="master-edit"][data-id="t15"]');await snap(page,'master-truck');await page.selectOption('dialog.ask select[data-f=usual_driver_id]','d1');await submit(page);await says(page,/already the usual driver of KZA 101A/);
  await page.click('[data-action="master-edit"][data-id="t15"]');await page.selectOption('dialog.ask select[data-f=usual_driver_id]','d15');await submit(page);await says(page,/KZC 115C is saved/);await page.waitForSelector('[data-action="master-gap"][data-id="driver"]:has-text("3")');
  await page.click('[data-action="register-tab"][data-value="routes"]');await page.click('[aria-label="Edit Berth 13"]');await snap(page,'master-place');await page.check('dialog.ask input[value="6"]');await submit(page);await page.check('dialog.ask input[value=loading]');await submit(page);await says(page,/Berth 13 is saved/);
  sent=(await calls(page,'ct_master_save')).at(-1);assert.deepEqual([sent.kind,sent.sites,sent.other_as,sent.active],['place',['6'],'loading',true]);assert.match(await page.locator('tr',{hasText:'Berth 13'}).first().innerText(),/On GPS/);
  await page.click('#nav [data-page="allocation"]');await snap(page,'allocation-gps');assert.ok(await page.locator('[data-action="place-link"]').count()>0);await page.context().close();
  // Customer places: supervisors look, administrators correct.
  page=await open('supervisor');await page.waitForSelector('.tasks');await page.click('#nav [data-page="registers"]');await page.click('[data-action="register-tab"][data-value="places"]');await page.waitForSelector('text=Lakeside Cement store');assert.equal(await page.locator('[data-action="place-edit"],[data-action="place-add"]').count(),0);await page.context().close();
  page=await open('admin');await page.waitForSelector('.tasks');await page.click('#nav [data-page="registers"]');await page.click('[data-action="register-tab"][data-value="places"]');await page.waitForSelector('[data-action="place-edit"]');await snap(page,'places');
  const row=t=>page.locator('tr:has-text("'+t+'")'),choose=(f,label)=>page.selectOption('dialog.ask select[data-f="'+f+'"]',{label});
  assert.match(await row('Lakeside Cement store').innerText(),/Link to a customer/);await row('Lakeside Cement store').locator('[data-action="place-edit"]').click();
  await page.fill('dialog.ask input[data-f="hours"]','8');await submit(page);assert.match(await dialog(page).innerText(),/Choose the customer before/);await page.fill('dialog.ask [data-filter="client"]','lake');await choose('client','Lakeside Cement');await snap(page,'place-edit');await submit(page);await says(page,/Lakeside Cement store is saved/);
  assert.match(await row('Lakeside Cement store').innerText(),/Lakeside Cement[\s\S]*8 h[\s\S]*Complete/);
  await row('Highland Steel yard').locator('[data-action="place-edit"]').click();await page.check('dialog.ask input[value=yard]');await submit(page);await says(page,/Highland Steel yard is saved/);assert.equal(await row('Highland Steel yard').count(),0);
  await page.click('[data-action="place-add"]');await choose('place','Sample port gate');await submit(page);await choose('client','Highland Steel');await submit(page);await says(page,/Sample port gate is saved/);assert.match(await row('Sample port gate').innerText(),/Highland Steel[\s\S]*4 h/);
  assert.deepEqual((await calls(page,'ct_customer_place')).map(p=>[p.site,p.kind,p.client,p.hours,p.seen.kind]),[['3','customer','C3','8','customer'],['2','yard','','','customer'],['4','customer','C2','','loading']]);await page.context().close();
  // Phone: one menu, cards instead of wide tables, nothing wider than the screen, nothing too small to press.
  page=await open('admin','app.html',{viewport:{width:390,height:844},isMobile:true,hasTouch:true});await page.waitForSelector('.tasks');await snap(page,'phone-today');
  for(const p of PAGES.map(p=>p.id)){
   await page.click('#menu');if(p==='shift')await snap(page,'phone-menu');await page.click('#nav [data-page="'+p+'"]');assert.ok(await page.isHidden('#nav'));assert.equal(await page.innerText('#menu'),'Menu');if(p==='daily')await page.waitForSelector('.signline');if(p==='staff')await page.click('[data-action="staff-edit"] >> nth=0');await page.waitForTimeout(80);await snap(page,'phone-'+p);
   const bad=await page.evaluate(()=>({wide:document.documentElement.scrollWidth-innerWidth,tables:[...document.querySelectorAll('.tablewrap')].filter(t=>t.scrollWidth>t.clientWidth+2).length,small:[...document.querySelectorAll('button:not(.plate):not(.link):not(.pin),select,input:not([type=radio]):not([type=checkbox])')].filter(b=>b.offsetParent&&b.getBoundingClientRect().height<43).map(b=>b.outerHTML.slice(0,90))}));
   assert.ok(bad.wide<=1,p+' is wider than the phone');assert.equal(bad.tables,0,p+' has a table that must be dragged sideways');assert.deepEqual(bad.small,[],p);
  }
  await page.context().close();
  // The same data holds just after midnight and at the start of a day.
  for(const at of ['2026-12-23T02:00:00+03:00','2026-12-23T07:00:00+03:00']){page=await open('supervisor','app.html',{},at);await page.waitForSelector('.tasks');await page.click('#nav [data-page="shift"]');assert.ok(await page.locator('.shifttruck').count()>5,at);await page.context().close()}
  // The preview frame itself: role and page switches.
  page=await open('x','index.html');const frame=()=>page.frameLocator('iframe');await frame().locator('.tasks').waitFor();
  await page.selectOption('#role','clerk');await frame().locator('#nav [data-page="shift"]').waitFor();assert.equal(await frame().locator('#nav [data-page="map"]').count(),0);await page.click('#reset');await frame().locator('.tasks').waitFor();
  assert.deepEqual(errors,[]);console.log('Screens passed: today, handover, secondary work, recovery, WhatsApp report, allocation, roles, staff access, daily report, one menu for every role, live map, truck panel, alerts and phone.');
 }catch(e){const p=browser.contexts().at(-1)?.pages()[0];console.error(errors,await p?.innerText('body').then(t=>t.slice(0,1800)).catch(()=>''));throw e}finally{await browser.close();fs.rmSync(dir,{recursive:true,force:true})}
}
run().catch(e=>{console.error(e);process.exitCode=1});
