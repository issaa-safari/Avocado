import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {startSystem,ORIGIN} from './server.mjs';
import {loadSample} from './sample.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
/** Runs named checks one after another. A failed check is reported and the next one still runs. */
export async function whole(name,story){
 const sys=await startSystem('control_tower_whole_'+name),results=[],used=new Set(),errors=[],outside=[];let browser,page,done=0;
 try{
  const sample=await loadSample(sys);browser=await chromium.launch({args:['--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  const kit={sys,...sample,assert,used,
   async open(role,{phone=false,hash='',password='Sample-pass-1'}={}){
    const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true,...(phone?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{viewport:{width:1280,height:900}})});
    await sys.attach(context,outside);const p=await context.newPage();p.setDefaultTimeout(4000);page=p;
    p.on('pageerror',e=>errors.push(role+': '+e.message));p.on('console',m=>{if(/Content Security Policy/.test(m.text()))errors.push(role+': '+m.text().slice(0,200))});p.on('dialog',d=>{if(d.type()!=='beforeunload')errors.push('browser dialog '+d.message());d.accept()});
    await p.exposeFunction('__used',a=>used.add(a));
    await p.addInitScript(()=>{window.print=()=>window.__used('print-dialog');document.addEventListener('click',e=>{const a=e.target.closest?.('[data-action]');if(a)window.__used(a.dataset.action)},true)});
    await p.goto(ORIGIN+'/'+(hash?'#'+hash:''));
    if(role){await p.fill('#identity',role+'@example.test');await p.fill('#password',password);await p.click('#signIn');await p.waitForSelector('#workspace:not([hidden])')}
    return p},
   use:p=>{page=p},
   nav:async(p,x)=>{if(!await p.isVisible('#nav [data-page="'+x+'"]'))await p.click('#menu');await p.click('#nav [data-page="'+x+'"]');await p.waitForFunction(x=>location.hash==='#'+x,x)},
   async scope(p,base,date){if(base&&await p.inputValue('#base')!==base){await p.selectOption('#base',base);await p.waitForFunction(b=>!document.querySelector('#content').inert&&document.querySelector('#base').value===b,base);await p.waitForTimeout(150)}if(date&&await p.inputValue('#date')!==date){const r=p.waitForResponse(x=>x.url().includes('/api/dispatch'));await p.fill('#date',date);await p.dispatchEvent('#date','change');await r;await p.waitForTimeout(120)}},
   text:p=>p.innerText('#content'),dialog:p=>p.locator('dialog.ask'),submit:p=>p.click('dialog.ask button[type=submit]'),
   says:async(p,re)=>{try{await p.waitForFunction(([s,f])=>new RegExp(s,f).test(document.querySelector('#notice').textContent),[re.source,re.flags])}catch{throw Error('Expected '+re+' but the page says: '+await p.innerText('#notice').catch(()=>'')+(await p.locator('dialog.ask').count()?' | dialog: '+(await p.innerText('dialog.ask')).slice(0,400):''))}},
   pick:async(p,sel,label)=>{const v=await p.locator(sel).evaluate((s,l)=>[...s.options].find(o=>o.textContent.includes(l))?.value,label);if(v===undefined)throw Error('No choice "'+label+'" in '+sel);await p.locator(sel).evaluate((s,v)=>{s.value=v;s.dispatchEvent(new Event('change',{bubbles:true}))},v)},
   async check(title,work){
    if(process.env.ONLY&&!new RegExp(process.env.ONLY).test(title)&&!/^setup/.test(title))return;
    const e0=errors.length,f0=sys.failures.length;kit.allowed=[];
    try{await work();const bad=errors.slice(e0);if(bad.length)throw Error('Page error: '+bad.join(' | '));const f=sys.failures.slice(f0).filter(f=>!kit.allowed.some(r=>r.test(f.path+' '+f.message)));if(f.length)throw Error('Server refused: '+f.map(x=>x.path+' '+x.status+' '+x.message.slice(0,200)).join(' | '));results.push([true,title]);console.log('ok   '+title)}
    catch(e){results.push([false,title]);console.log('FAIL '+title+'\n     '+String(e.message).split('\n').slice(0,6).join('\n     ').slice(0,1200));if(process.env.SHOTS){mkdirSync(process.env.SHOTS,{recursive:true});await page?.screenshot({path:process.env.SHOTS+'/fail-'+name+'-'+results.length+'.png',fullPage:true}).catch(()=>{})}
     await page?.keyboard.press('Escape').catch(()=>{});await page?.evaluate(()=>document.querySelectorAll('dialog.ask').forEach(d=>d.close())).catch(()=>{})}
   },
   allow:(...r)=>{kit.allowed=r},
   shot:async(p,n)=>{if(process.env.SHOTS){mkdirSync(process.env.SHOTS,{recursive:true});await p.screenshot({path:process.env.SHOTS+'/'+n+'.png',fullPage:true})}}
  };
  await story(kit);done=1;
 }catch(e){console.log('STOPPED '+e.stack)}finally{await browser?.close();await sys.stop()}
 const failed=results.filter(r=>!r[0]).length,away=[...new Set(outside)].filter(o=>o!=='https://tile.openstreetmap.org');
 console.log(name+': '+(results.length-failed)+' of '+results.length+' checks passed'+(away.length?' · outside addresses asked for: '+away:''));console.log('USED '+[...used].sort().join(' '));
 if(failed||!done||away.length)process.exitCode=1;
}
