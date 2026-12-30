import assert from 'node:assert/strict';
import {rankedFiles,suggestions,useInDraft as applyDraft,movement,waiting,centre,reportData} from '../public/control.mjs';
const files=[{name:'wrong',customerId:'x',description:'Bitumen'},{name:'target',customerId:'y',description:'Transport of BITUMEN'},{name:'historic',customerId:'y'},{name:'other',customerId:'y',description:'Steel'}];
const data={files,cargo:[{id:'b',name:'Bitumen'}],signals:{target:{text:'Naivasha ICD',invoices:['INV1'],trucks:['T']},historic:{cargo:['BITUMEN']},other:{trucks:['T']}},places:[{id:'p',name:'Naivasha'}]};
const j={trucks:[{truck_id:'T',file:''},{truck_id:'T2',file:'keep'}],cargo_type_id:'b',ethos_customer:'y',from_place_id:'p'};
assert.deepEqual(rankedFiles(j,data).map(x=>x.file.name),['target','historic']);
assert.match(suggestions(j,data),/INV1/);
assert.equal(j.trucks[0].file,'');
applyDraft(j,files[1]);
assert.deepEqual(j.trucks.map(t=>t.file),['target','keep']);
for(const [sla,warning] of [[24,20],[48,40],[12,10],[8,6]]){
 const t={sla,visit:{warning}};
 assert.equal(waiting({...t,dwell:warning-1}),'Within time');
 assert.equal(waiting({...t,dwell:warning}),'Approaching');
 assert.equal(waiting({...t,dwell:sla}),'Exceeded');
}
const t={id:'T',registration:'TEST',status:'Moving'},s={trucks:[t],jobs:[],desk:{policy:{},moves:[{truck:'T',finding:'Unauthorised movement'}]},generatedAt:new Date().toISOString()};
assert.equal(movement(t,s),'Unauthorised movement');
assert.match(centre(s),/Moving without file<b>1/);
assert.equal(movement({...t,status:'Stationary'},s),'Available / idle');
assert.deepEqual(reportData('control',{daily:{Trucks:1}}).rows,[['Trucks',1]]);
console.log('Cargo ranking, confirmation, SLA boundaries, dashboard and report checks passed');

import {behind,summaryText} from '../public/daily-report.mjs';
{
 const shifts=['1st','2nd','3rd'].map(shift=>({shift,ended:true,trips:0}));
 const rows=shifts.flatMap(s=>Array.from({length:7},(_,i)=>({...s,plate:'TEST'+i,truck_id:String(i),answer:'road'})));
 const report={date:'2026-12-28',totals:{road:21,trips:0},rows,shifts,clients:[]};
 const d={live:report,changes:[],versions:[{version:1,report}]};
 assert.equal(behind(report,'road').rows.length,7);
 const text=summaryText({d,baseName:'Mombasa'});
 assert.match(text,/Trucks with open journeys: 7 \(21 shift entries\)/);
 assert.match(text,/Truck handovers outstanding: 21/);
 assert.equal(report.totals.road,21);
 assert.equal(movement({continuing:true,status:'Parked'},{jobs:[]}),'Continuing work');
 assert.equal(movement({continuing:true,status:'Moving'},{jobs:[]}),'Movement pending dispatch review');
}
