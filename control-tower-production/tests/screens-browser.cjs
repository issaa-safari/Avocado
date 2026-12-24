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
 const open=async(role,file='dispatch.html',options={viewport:{width:1280,height:900}},at='2026-12-23T18:00:00+03:00')=>{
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
  let page=await open('supervisor');await page.waitForSelector('.tasks');
  assert.match(await text(page),/2nd shift: 14 of 14 trucks have no report/);assert.match(await text(page),/KZC 113A\s+2026-12-07 16 day\(s\)/);
  assert.equal(await page.locator('[data-action="finish-work"]').count(),2);assert.ok(await page.isHidden('#staffNav'));await snap(page,'today');
  await page.click('[data-action="finish-work"] >> nth=0');await submit(page);assert.match(await dialog(page).innerText(),/Complete: What happened/);
  await page.check('dialog.ask input[value=transferred]');await page.fill('dialog.ask input[type=text]','Moved to KZA 101A');await submit(page);await says(page,/is finished/);
  assert.equal(await page.locator('[data-action="finish-work"]').count(),1);assert.equal((await calls(page,'ct_finish_work'))[0].outcome,'transferred');
  // Handover receipt.
  await page.click('[data-to="shift"][data-shift="2nd"] >> nth=0');await page.click('[data-action="receive"]');await submit(page);await says(page,/Handover confirmed/);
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
  await page.reload();await says(page,/recovered/);assert.ok(await page.isVisible('.shifttruck >> nth=0'),'A reload stays on the same page');await page.click('[data-page="today"]');assert.match(await text(page),/2 unsaved truck report/);
  await page.click('[data-action="open-draft"]');await card('t2').locator('summary').click();assert.equal(await card('t2').locator('select[data-hfield]').inputValue(),'waiting_fuel');
  await page.click('#reload');await submit(page);await page.waitForFunction(()=>document.querySelector('#notice').hidden);
  await page.click('[data-page="today"]');assert.doesNotMatch(await text(page),/unsaved/);
  // WhatsApp report: review, fix, save.
  await page.click('[data-page="shift"]');await page.click('[data-action="paste-open"]');
  await page.fill('#pasteText','DATE 23/12/2026 REPORT\nSAMPLE LOADS\n2nd shift\nKZA 101A = 2 trips\nKZB 107A = 2c\nKZB 108D = 1 trip\nKZA 105E = nil\nTotal trips = 5');
  await page.click('[data-action="paste-read"]');await snap(page,'paste');assert.match(await text(page),/Total matches: 5/);
  assert.equal(await page.locator('[data-pfield="use"]:checked').count(),3,'An unknown truck is never ticked by itself');
  await page.click('[data-action="paste-save"]');await says(page,/need attention/);assert.match(await text(page),/Choose the status at handover/);assert.equal((await calls(page,'ct_save_trip_lines_v3')).length,0);
  await page.selectOption('[data-pall]','waiting_job');await page.selectOption('[data-pfield="nil_reason"]','no_cargo');await page.check('[data-prow="2"][data-pfield="use"]');
  await page.click('[data-action="paste-save"]');await says(page,/4 line\(s\) saved/);
  let sent=await calls(page,'ct_save_trip_lines_v3');assert.deepEqual(sent.map(p=>[p.truck_id,p.handover_state,p.lines.at(-1).trips]).sort(),[['t1','waiting_job',2],['t5','waiting_job',0],['t7','waiting_job',2],['t8','waiting_job',1]].sort());
  // A report for another day offers to open that day.
  await page.click('[data-action="paste-open"]');await page.fill('#pasteText','22/12/2026 3rd shift\nKZA 101A 1 trip');await page.click('[data-action="paste-read"]');await page.click('[data-action="paste-scope"]');await page.waitForSelector('[data-action="paste-save"]');
  assert.equal(await page.inputValue('#date'),'2026-12-22');assert.equal(await page.locator('[data-pfield="use"]:checked').count(),0,'Already reported trucks start unticked');
  await page.click('[data-action="paste-close"]');await page.click('[data-page="today"]');await page.click('[data-action="goto-now"]');await page.waitForFunction(()=>document.querySelector('#date').value==='2026-12-23');
  // Allocation: bulk trucks and searchable lists.
  await page.click('[data-page="allocation"]');await page.click('[data-action="edit-allocation"]');await page.click('[data-action="add-many"] >> nth=0');
  await page.fill('dialog.ask textarea','KZC 115C kzc116d KZX 999X');await submit(page);await says(page,/2 truck\(s\) added. Not found: KZX999X/);
  await page.locator('select[data-search="Driver"] + .picker').last().click();await page.fill('dialog.ask input[type=search]','noor');
  assert.equal(await page.locator('dialog.ask option').count(),1);await page.click('dialog.ask [data-cancel]');assert.equal(await dialog(page).count(),0);
  await snap(page,'allocation');await page.click('[data-page="drivers"]');assert.match(await text(page),/ALLOCATED ON 2026-12-23/i);
  await page.click('[data-page="reports"]');assert.ok((await text(page)).length>100);
  await page.context().close();
  // Leaving with unsaved work asks what to do with it.
  page=await open('dispatcher');await page.waitForSelector('.tasks');assert.ok(await page.isHidden('[data-tracking]:has-text("Fleet overview")'));
  await page.click('[data-page="allocation"]');await page.click('[data-action="edit-allocation"]');await page.click('#signOut');assert.match(await dialog(page).innerText(),/Keep it for my next sign-in/);await submit(page);
  assert.ok(await page.isHidden('#workspace'));assert.ok(await page.isVisible('#gate'));await page.context().close();
  // Management can look but not change.
  page=await open('management');await page.waitForSelector('.tasks');
  for(const p of ['allocation','shift']){await page.click('[data-page="'+p+'"]');assert.equal(await page.locator('[data-action="edit-allocation"],[data-action="paste-open"],[data-action="receive"],[data-action="save-trip"]').count(),0)}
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
   await page.click('[data-page="daily"]');await page.click('[data-action="goto"][data-truck="'+id+'"]');const c=page.locator('details[data-truck="'+id+'"]');await c.locator('select[data-hfield]').selectOption('waiting_job');
   await c.locator('[data-action="save-trip"]').first().click();await page.waitForFunction(()=>/saved/i.test(document.querySelector('#notice').textContent));
  }
  await page.click('[data-action="close-shift"]');await submit(page);await page.waitForTimeout(200);await page.click('[data-page="daily"]');await page.waitForSelector('[data-action="daily-sign"]:not([disabled])');
  await page.click('[data-action="daily-sign"]');await submit(page);await says(page,/version 1/);await page.waitForSelector('.signline');assert.match(await text(page),/Signed · version 1/i);assert.equal(await page.locator('[data-action="daily-sign"]').count(),0);
  // A signed report with a correction shows the old and new figure, the reason and who made it.
  await page.click('[data-action="daily-day"][data-step="-1"]');await page.waitForFunction(()=>/Signed · version 2/i.test(document.querySelector('#content').innerText));t=await text(page);
  assert.match(t,/One trip was missed on the first count/);assert.match(t,/Weighbridge slip found/);const now2=Number(await page.innerText('[data-metric="trips"] strong'));await snap(page,'daily-signed');
  await page.selectOption('[data-daily-view]','1');assert.equal(Number(await page.innerText('[data-metric="trips"] strong')),now2-1);assert.match(await text(page),/Viewing signed version 1 of 2/i);
  assert.match(await page.innerText('.signline'),/Signed trips \(version 1\)/i);await page.selectOption('[data-daily-view]','live');await page.click('[data-metric="trips"]');
  if(shots)await page.pdf({path:path.join(shots,'daily.pdf'),format:'A4',margin:{top:'10mm',bottom:'10mm',left:'8mm',right:'8mm'}});await page.context().close();
  page=await open('management');await page.click('[data-page="daily"]');await page.waitForSelector('.signline');assert.equal(await page.locator('[data-action="daily-sign"],[data-action="goto"]').count(),0);assert.match(await text(page),/ALL BASES/i);await page.context().close();
  // Staff accounts.
  page=await open('admin');await page.waitForSelector('.tasks');await page.click('#staffNav');await page.waitForSelector('[data-action="staff-add"]');await page.click('[data-action="staff-add"]');
  await page.fill('dialog.ask [data-f=full_name]','New Clerk');await page.fill('dialog.ask [data-f=email]','clerk@example.com');await page.check('dialog.ask input[value=clerk]');await page.check('dialog.ask input[value=mombasa]');await snap(page,'staff');await submit(page);
  await page.waitForFunction(()=>/Temporary password for New Clerk/.test(document.querySelector('dialog.ask')?.textContent));await submit(page);await page.waitForSelector('td:has-text("New Clerk")');
  assert.match(await text(page),/clerk@example.com\s+Shift clerk\s+Mombasa\s+Temporary password/);
  sent=await calls(page,'ct_staff_save');assert.ok(!sent[0].permissions.includes('job_control'));await page.context().close();
  // Phone: nothing wider than the screen.
  page=await open('supervisor','dispatch.html',{viewport:{width:390,height:844},isMobile:true,hasTouch:true});await page.waitForSelector('.tasks');
  for(const p of ['today','allocation','shift','daily','reports','drivers']){await page.click('[data-page="'+p+'"]');if(p==='daily')await page.waitForSelector('.signline');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),p+' overflows on a phone');await snap(page,'phone-'+p)}
  await page.context().close();
  // Tracking pages.
  page=await open('supervisor','tracking.html');await page.waitForSelector('.live-banner');await page.waitForTimeout(200);await snap(page,'tracking');
  for(const h of ['fleet','jobs','trips','customers','exceptions','drivers','reports']){await page.evaluate(x=>{location.hash=x},h);await page.waitForTimeout(80);assert.ok((await page.innerText('body')).length>300,h)}
  assert.equal(await page.locator('a[href="./"],a[href^="./#"]').count(),0,'Preview links stay in the preview');
  await page.context().close();
  // The same data holds just after midnight and at the start of a day.
  for(const at of ['2026-12-23T02:00:00+03:00','2026-12-23T07:00:00+03:00']){page=await open('supervisor','dispatch.html',{},at);await page.waitForSelector('.tasks');await page.click('[data-page="shift"]');assert.ok(await page.locator('.shifttruck').count()>5,at);await page.context().close()}
  // The preview frame itself: role and page switches.
  page=await open('x','index.html');const frame=()=>page.frameLocator('iframe');await frame().locator('.tasks').waitFor();
  await page.selectOption('#role','admin');await frame().locator('#staffNav').waitFor();await page.click('#toTracking');await frame().locator('.live-banner').waitFor();await page.click('#reset');await frame().locator('.tasks').waitFor();
  assert.deepEqual(errors,[]);console.log('Screens passed: today, handover, secondary work, recovery, WhatsApp report, allocation, roles, staff, daily report, phone and tracking.');
 }catch(e){const p=browser.contexts().at(-1)?.pages()[0];console.error(errors,await p?.innerText('body').then(t=>t.slice(0,1800)).catch(()=>''));throw e}finally{await browser.close();fs.rmSync(dir,{recursive:true,force:true})}
}
run().catch(e=>{console.error(e);process.exitCode=1});
