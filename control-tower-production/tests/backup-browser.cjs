/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS browser test runner */
// The administrator's backup button in a real browser. All endpoints intercepted; no real account.
const assert=require('node:assert/strict'),{chromium}=require('playwright'),path=require('node:path'),{readFileSync}=require('node:fs'),{gunzipSync}=require('node:zlib');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:900}});page.setDefaultTimeout(5000);
  const errors=[],done=[],asked=[];page.on('pageerror',e=>errors.push(e.message));
  let status={bytes:60817408,limit:524288000,percent:72,warn:true,last_at:null,last_by:null,due:true,old:[{name:'backup_20261224_evening',bytes:9420800,saved:null}]},broken=true;
  const ws={base:'mombasa',bases:[{id:'mombasa',name:'Mombasa',has_shifts:true}],date:'2026-12-26',today:'2026-12-26',pages:{today:'see',staff:'work'},capabilities:{staff:true},trucks:[],drivers:[],shifts:[],jobs:[],lines:[],saves:[],types:[],road:[],arrived:[],statuses:[],trips:[],handover:{current:[],expected:[],carry:[]},continuity:{open_work:[],receipts:[],side_work:[]}};
  await page.route('**/*',r=>{
   const url=new URL(r.request().url()),p=url.pathname,body=()=>r.request().postDataJSON();
   if(url.hostname==='control-tower.test'&&/^\/[\w.-]+\.(html|m?js|css)$/.test(p))return r.fulfill({path:path.join(__dirname,'../public',p)});
   if(p==='/auth/v1/token')return r.fulfill({json:{access_token:'t',refresh_token:'t',expires_in:3600,user:{id:'t'}}});
   if(p==='/api/dispatch')return r.fulfill({json:ws});
   if(p==='/api/snapshot')return r.fulfill({status:503,json:{error:'off'}});
   if(p.endsWith('ct_storage_status'))return r.fulfill({json:status});
   if(p.endsWith('ct_staff_list')||p.endsWith('ct_daily_overview'))return r.fulfill({json:[]});
   if(p.endsWith('ct_backup_start'))return r.fulfill({json:{tables:[{table:'public.trucks',n:1,rows:'[{"id": 12345678901234567890, "plate": "KAA 1"}]'}],big:['public.audit_log']}});
   if(p.endsWith('ct_backup_part')){asked.push(body().p_after);if(body().p_after&&broken)return r.fulfill({status:500,json:{message:'Connection lost'}});return r.fulfill({json:body().p_after?{n:1,rows:'[{"id":1001}]',next:[1001]}:{n:1000,rows:JSON.stringify(Array.from({length:1000},(_,i)=>({id:i+1}))),next:[1000]}})}
   if(p.endsWith('ct_backup_done')){done.push(body().p);status={...status,due:false,warn:false,percent:12,last_at:'2026-12-26T09:00:00Z',last_by:'Boss'};return r.fulfill({status:204})}
   errors.push(p);return r.abort();
  });
  await page.goto('https://control-tower.test/index.html#today');
  await page.fill('#identity','example@test.local');await page.fill('#password','synthetic');await page.click('#signIn');
  await page.waitForSelector('.backupnote');
  assert.match(await page.locator('.backupnote').innerText(),/72% full[\s\S]*No backup file/);
  await page.click('[data-action="open-storage"]');await page.waitForSelector('.storage');
  // A failed part never produces a file or a record.
  let downloads=0;page.on('download',()=>downloads++);
  await page.click('[data-action="backup"][data-id="live"]');await page.waitForFunction(()=>/Connection lost/.test(document.querySelector('#notice').textContent));assert.deepEqual([downloads,done.length],[0,0]);
  broken=false;asked.length=0;
  const [file]=await Promise.all([page.waitForEvent('download'),page.click('[data-action="backup"][data-id="live"]')]);
  assert.match(file.suggestedFilename(),/^auto-trucks-backup-\d{4}-\d\d-\d\d\.json\.gz$/);
  const lines=gunzipSync(readFileSync(await file.path())).toString().trim().split('\n');
  assert.equal(lines.length,5);assert.match(lines[1],/12345678901234567890/);assert.deepEqual(JSON.parse(lines[4]),{end:true,tables:2,rows:1002});assert.deepEqual(asked,[null,[1000]]);
  assert.equal(done.length,0,'recorded only after the person says the file is there');
  await page.click('dialog.ask button[type="submit"], dialog.ask button.primary');await page.waitForFunction(()=>/Last backup/.test(document.querySelector('.storage').textContent));
  assert.deepEqual([done[0].source,done[0].tables,done[0].rows],['live',2,1002]);
  await page.click('#nav [data-page="today"]');assert.equal(await page.locator('.backupnote').count(),0);
  assert.deepEqual(errors,[]);console.log('Backup button, failed download, record and reminder passed.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
