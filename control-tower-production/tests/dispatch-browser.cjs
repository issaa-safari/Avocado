/* eslint-disable @typescript-eslint/no-require-imports */
// Offline browser regression. All requests, including login and saves, are intercepted.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
const origin = 'https://control-tower.test';
const project = 'https://fsdecqszibvqgmkvwgai.supabase.co';
const trucks = ['A', 'B'].map(id => ({id, plate:'TEST-'+id}));
const shift = '3rd';
const workspace = {
  base:'mombasa', bases:[{id:'mombasa', name:'Mombasa', has_shifts:true}],
  allBases:[{id:'mombasa', name:'Mombasa'}],
  pages:{today:'see',allocation:'work',shift:'work',unfinished:'see',daily:'see',reports:'see',registers:'see'},
  date:'2026-12-22', today:'2026-12-23', trucks,
  capabilities:{allocate:true, enter:true, close:true},
  handover:{
    current:[], expected:trucks.map(t => ({shift,truck_id:t.id})),
    carry:[{target_shift:shift, shift:'2nd', truck_id:'A', date:'2026-12-22', state:'loading'}]
  },
  continuity:{open_work:[],side_work:[],receipts:[]},
  workSummary:{rows:[{period:'week',kind:'secondary',customer:'Weekly sample',trips:3,trucks:2}]},
  shifts:[],trips:[],jobs:[],lines:[],statuses:[],saves:[],road:[],arrived:[],
  clients:[],cargo:[],places:[],drivers:[],trailers:[],types:[],files:[],customers:[],consignees:[]
};

async function run(){
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {});
  try {
    const page = await browser.newPage({serviceWorkers:'block'});
    page.setDefaultTimeout(3500);
    await page.clock.setFixedTime(new Date('2026-12-23T02:00:00+03:00'));
    const errors = [], saves = [], dates = [];
    page.on('pageerror',e=>{console.error(e.message);errors.push(e.message)});
    await page.route('**/*',route=>{
      const request=route.request(), url=new URL(request.url());
      if(url.origin===origin && url.pathname==='/api/dispatch'){
        const date=url.searchParams.get('date')||workspace.today;
        dates.push(date);
        return route.fulfill({json:{...workspace,date}});
      }
      if(url.origin===origin && /^\/[\w.-]+\.(html|js|mjs|css)$/.test(url.pathname)){
        return route.fulfill({path:path.join(__dirname,'../public',url.pathname)});
      }
      if(url.origin===project && url.pathname==='/auth/v1/token'){
        return route.fulfill({json:{access_token:'test',refresh_token:'test',expires_in:3600,user:{id:'test'}}});
      }
      if(url.origin===project && url.pathname==='/rest/v1/rpc/ct_save_trip_lines_v3'){
        const {p}=request.postDataJSON();
        saves.push(p);
        workspace.handover.current.push({truck_id:p.truck_id,shift:p.shift,state:p.handover_state});
        return route.fulfill({json:{ok:true}});
      }
      errors.push('Unexpected request '+url.pathname);
      return route.abort();
    });
    await page.goto(origin+'/index.html');
    await page.fill('#identity','operator@example.test');
    await page.fill('#password','synthetic');
    await page.click('#signIn');
    await page.waitForSelector('#workspace');
    assert.deepEqual(dates,['2026-12-23','2026-12-22']);
    await page.click('[data-page="allocation"]');
    await page.click('[data-action="edit-allocation"]');
    await page.click('[data-page="shift"]');
    // 02:00: the third shift is running, so it cannot be closed until 05:30.
    assert.ok(await page.isDisabled('[data-action="close-shift"]'));
    assert.match(await page.innerText('#content'),/You can close this shift after 05:30/);
    const card=id=>page.locator('details[data-truck="'+id+'"]');
    for(const id of ['A','B'])await card(id).locator('summary').click();
    assert.equal(await card('A').locator('select[data-hfield]').inputValue(),'loading');
    await card('B').locator('select[data-hfield]').selectOption('waiting_fuel');
    await card('A').locator('select[data-hfield]').selectOption('on_road');
    await card('A').locator('[data-action="save-trip"]').click();
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('Other edits'));
    assert.equal(saves.length,1);
    assert.equal(saves[0].date,workspace.date);
    assert.equal(saves[0].shift,shift);
    assert.equal(saves[0].handover_state,'on_road');
    assert.deepEqual(saves[0].lines,[]);
    assert.equal(await card('B').locator('select[data-hfield]').inputValue(),'waiting_fuel');
    await page.click('[data-page="allocation"]');
    assert.ok(await page.isVisible('[data-action="save-allocation"]'));
    await page.click('#reload');
    await page.click('dialog.ask [value="cancel"], dialog.ask button[type="button"]:has-text("Cancel")');
    assert.equal(dates.length,3);
    await page.click('[data-page="reports"]');
    await page.click('[data-action="report-week"]');
    assert.match(await page.innerText('#content'),/Weekly sample/);
    assert.deepEqual(errors,[]);
    console.log('Offline browser passed: overnight login, handover, draft retention, cancelled reload and weekly summary.');
  } finally {
    await browser.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
