/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS browser test runner */
// All endpoints intercepted. The test never signs into a real account.
const assert=require('node:assert/strict'),{chromium}=require('playwright'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  page.setDefaultTimeout(4000);
  const errors=[],updates=[];
  page.on('pageerror',e=>errors.push(e.message));
  const {liveNormalize}=await import('../engine.mjs');
  const truck={id:'t',plate:'AAA123A',active:true,wialon_unit_id:1};
  const snapshot=liveNormalize({drivers:[],clients:[],places:[],statuses:[],jobs:[],allocations:[],gpsTrips:[],positions:[],geofences:[],clientGeofences:[],visits:[],orders:[],erpTrips:[],trucks:[truck],notes:[],links:[],stops:[],
   desk:{policy:{detect:0.5},admin:true,work:true,approve:true,cases:[{truck:'t',id:'case1',priority:4,handed:true,management_at:new Date().toISOString(),opened:new Date().toISOString(),kind:'File pending',updated:'2026-12-26T08:00:00Z'}],visits:[{truck:'t',id:'v',place:'Demo gate',arrived:new Date(Date.now()-26*3600e3).toISOString(),free_hours:24,stop_rule:'exit'}]}});
  const ws={base:'mombasa',bases:[{id:'mombasa',name:'Mombasa',has_shifts:true}],date:'2026-12-26',today:'2026-12-26',pages:{reports:'see',today:'see',alerts:'work',delays:'see'},capabilities:{},trucks:[truck],drivers:[],shifts:[],jobs:[],lines:[],saves:[],types:[],road:[],arrived:[],statuses:[],trips:[],handover:{current:[],expected:[],carry:[]},continuity:{open_work:[],receipts:[],side_work:[]}};
  await page.route('**/*',r=>{
   const url=new URL(r.request().url()),p=url.pathname;
   if(url.hostname==='control-tower.test'&&/^\/[\w.-]+\.(html|m?js|css)$/.test(p))return r.fulfill({path:path.join(__dirname,'../public',p)});
   if(p==='/auth/v1/token')return r.fulfill({json:{access_token:'test',refresh_token:'test',expires_in:3600,user:{id:'test'}}});
   if(p==='/api/dispatch')return r.fulfill({json:{...ws,date:url.searchParams.get('date')||ws.date}});
   if(p==='/api/snapshot')return r.fulfill({json:snapshot});
   if(p.endsWith('ct_tracking_report'))return r.fulfill({json:{daily:{Departures:3},customers:[['Example',1,24,4,0.17,0]]}});
   if(p.endsWith('ct_track_action')){updates.push(r.request().postDataJSON().p);return r.fulfill({status:204})}
   if(p.endsWith('ct_daily_overview'))return r.fulfill({json:[]});
   errors.push(p);return r.abort();
  });
  await page.goto('https://control-tower.test/index.html#alerts');
  await page.fill('#identity','example@test.local');await page.fill('#password','synthetic');await page.click('#signIn');
  await page.waitForSelector('#workspace');
  async function nav(id){if(!await page.isVisible('#nav [data-page="'+id+'"]'))await page.tap('#menu');await page.tap('#nav [data-page="'+id+'"]')}
  await nav('today');
  await page.tap('[data-action="ct-group"][data-id="Handover"]');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await page.tap('[data-action="ct-case"]');
  await page.waitForSelector('#case-case1.ct-focus');
  await page.tap('[data-action="desk-policy"]');
  assert.equal(await page.inputValue('dialog [data-f="detect"]'),'0.5');
  await page.keyboard.press('Escape');
  await page.tap('#case-case1 details summary');
  await page.tap('[data-action="desk-take"]');
  await page.fill('dialog [data-f="due"]','2027-01-01T10:30');
  await page.fill('dialog [data-f="note"]','Confirmed');
  await page.click('dialog button[type="submit"]');
  await page.waitForSelector('#notice:not([hidden])');
  assert.equal(updates[0].due,'2027-01-01T10:30:00+03:00');
  assert.equal(updates[0].seen,snapshot.desk.cases[0].updated);
  await nav('delays');
  await page.tap('[data-value="statement"]');
  assert.match(await page.innerText('#content'),/Demo gate/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await nav('reports');
  await page.tap('[data-action="report-control"]');
  await page.waitForSelector('text=Departures');
  await page.tap('[data-action="report-detention"]');
  await page.waitForSelector('text=Example');
  assert.deepEqual(errors,[]);
  console.log('390px mobile tracking actions, EAT, evidence and visit statement passed');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
