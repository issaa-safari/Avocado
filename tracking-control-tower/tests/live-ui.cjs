const fs=require('fs'),vm=require('vm');
const elements=new Map();
const classList={add(){},remove(){},toggle(){},contains(){return false}};
const el=id=>{if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',value:'',style:{},dataset:{},classList,addEventListener(){},setAttribute(){},focus(){},setSelectionRange(){},showModal(){},close(){},querySelector(){return null},querySelectorAll(){return []}});return elements.get(id)};
const doc={getElementById:el,addEventListener(){},visibilityState:'visible',activeElement:el('active')};
const ctx=vm.createContext({document:doc,window:{addEventListener(){},scrollTo(){}},console,setTimeout(){},clearTimeout(){},setInterval(){},clearInterval(){},URL,URLSearchParams,Blob,AbortSignal,Date,Intl});
for(const f of ['data.js','live-config.js','live-data.js','app.js','live-ui.js']) vm.runInContext(fs.readFileSync('public/'+f,'utf8'),ctx,{filename:f});
if(!el('appShell').hidden||el('productionGate').hidden)throw Error('Production should be locked before login');
let engine=fs.readFileSync('engine.mjs','utf8'); engine=engine.slice(engine.indexOf('function geoDistance')).replace('export function liveNormalize','function liveNormalize');vm.runInContext(engine,ctx);vm.runInContext(fs.readFileSync('tests/normalize-check.txt','utf8'),ctx);
vm.runInContext("mode='live'; data=snapshot;",ctx);
const pages=['overview','fleet','jobs','trips','evidence','customers','events','exceptions','drivers','reports','dataquality','integrations'];
for(const page of pages){
 vm.runInContext('go('+JSON.stringify(page)+');',ctx);
 const content=el('content').innerHTML;
 if(!content.includes('LIVE DATA')||!content.includes('read-only')&&!content.includes('READ ONLY'))throw Error(page+' missing live status');
 if(content.includes('Demonstration data'))throw Error(page+' mislabels live data');
}
vm.runInContext("go('trips',{period:'weekly'});",ctx);
if(!el('content').innerHTML.includes('Ethos delivery trips'))throw Error('ERP trip view missing');
vm.runInContext("go('fleet',{filter:'Offline'});",ctx);
if(!el('content').innerHTML.includes('TEST-03')||el('content').innerHTML.includes('TEST-04'))throw Error('Fleet filtering failed');
console.log('Rendered 12 live views, period/report controls, GPS cluster map and offline filtering with synthetic schema-shaped data.');
