import assert from 'node:assert/strict';
import {liveNormalize} from '../engine.mjs';
import {currentShift,shiftEnd,normalizeTrip} from '../public/dispatch-model.mjs';
import {phase} from '../public/daily-report.mjs';
import {readReports} from '../public/whatsapp-report.mjs';
import {deskHtml,visitHours} from '../public/desk.mjs';
import {alerts,trackingHtml,trackingRows,freshState,late} from '../public/tracking.mjs';
import {permissionsFor,ROLES} from '../public/access.mjs';
const now=Date.parse('2026-12-26T10:00:00+03:00'),ago=h=>new Date(now-h*3600000).toISOString();
const raw={drivers:[],clients:[{id:'c',name:'Example',active:true,free_hours:24}],places:[],statuses:[],jobs:[],
 trucks:[{id:'t',plate:'AAA123A',active:true,wialon_unit_id:1}],positions:[{truck_id:'t',speed:19,at:ago(0),lat:-4,lon:39}],
 allocations:[],orders:[],notes:[],links:[],stops:[],erpTrips:[],gpsTrips:[],visits:[],geofences:[],clientGeofences:[],startDay:'2026-12-20'};
const sim=v=>liveNormalize({...raw,...v},now);
const titles=s=>alerts(s).map(a=>a.title);
const assignment={jobs:[{id:'abcde123-00',date:'2026-12-26',slot:'1st'}],allocations:[{id:'a',status:'active',job_id:'abcde123-00',truck_id:'t'}]};
assert(titles(sim({})).includes('Moving without a job'));
assert(titles(sim(assignment)).includes('Moving without a job file'));
assert(titles(sim({...assignment,jobs:[{...assignment.jobs[0],slot:'3rd'}]})).includes('Moving without a job'));
assert(titles(sim({...assignment,desk:{cases:[{kind:'Temporary job',allocation:'a',file_due:ago(-1)}]}})).includes('Approved pending file'));
const visit={truck:'t',arrived:ago(26),free_hours:24,stop_rule:'exit',place:'Example'};
for(const [speed,age] of [[0,0],[0,16/60],[4,0],[0,27]]){
 const s=sim({visits:[{truck_id:'t',ongoing:true,geofence_id:1,arrived_at:ago(26)}],positions:[{...raw.positions[0],speed,at:ago(age)}],
 clientGeofences:[{client_id:'c',wialon_geofence_id:1}],geofences:[{wialon_id:1,site_type:'customer',shape:'circle',lat:-4,lon:39,radius_m:100}],
 desk:age===27?{visits:[visit]}:{}});
 assert(late(s.trucks[0]));assert.equal(s.trucks[0].dwell,26);
 assert(titles(s).includes('Waiting too long at a customer'));
}
assert.equal(visitHours(visit,now).excess,2);
assert.equal(visitHours({...visit,stop_rule:'paperwork',paperwork:ago(2)},now).excess,0);
assert.equal(visitHours({...visit,free_hours:null},now).excess,null);
for(const h of [20,23])assert(titles(sim({desk:{visits:[{...visit,arrived:ago(h)}]}})).includes('Free time nearly used'));
for(const [k,t] of [['1st','15:30'],['3rd','06:00']]){
 const end=shiftEnd('2026-12-25',k);
 assert.equal(currentShift(end-1).shift,k);assert.notEqual(currentShift(end).shift,k);
 assert.equal(new Date(end+10800000).toISOString().slice(11,16),t);
}
assert.deepEqual(currentShift(Date.parse('2026-12-22T02:00:00+03:00')),{date:'2026-12-21',shift:'3rd'});
assert.equal(normalizeTrip({unit_type:'containers',units:2,trips:''}).trips,null);
for(const [text,n] of [['2 containers',null],['2 containers 1 trip',1],['2 x 20ft',null]]){
 assert.equal(readReports('3rd shift report\nAAA 123A '+text,raw.trucks)[0].rows[0].trips,n);
}
for(const [h,id] of [[6,'open'],[7,'provisional'],[9,'late']])assert.equal(phase({versions:[],live:{date:'2026-12-25',shifts:[]}},now-(10-h)*3600000).id,id);
for(const role of ['tracking','management'])assert.equal(permissionsFor(ROLES[role].levels).permissions.includes('job_control'),role==='tracking');
const s=sim({...assignment,desk:{work:true,cases:[{truck:'t',kind:'Test',detail:'<img>'}],visits:[visit],moves:[]}});
for(const [page,tabs] of [['alerts',['','moves','cases']],['delays',['','statement','customers','visits']]]){
 for(const tab of tabs){
  const st={...freshState(),tab},html=deskHtml(page,s)+trackingHtml(page,s,st);
  assert(!html.includes('<img>'));assert(trackingRows(page,s,st).headers.length);
 }
}
{ // Several old journeys of one truck: one card about the latest, and it stays under the ended ones.
 const {truckCards,cardsHtml,caseIds}=await import('../public/alert-cards.mjs'),old=n=>({truck:'t',id:'c'+n,move_id:'m'+n,kind:n?'No allocation at departure':'Unauthorised movement',opened:ago(n*10+1),due:ago(0),detail:'d'+n});
 const x=sim({positions:[{...raw.positions[0],speed:0}],desk:{work:true,cases:[old(2),old(0),old(1)],moves:[{id:'m0',started:ago(1),location:'Latest yard',km:3}]}}),[card]=truckCards(x);
 assert.equal(truckCards(x).length,1);assert.equal(card.journey.id,'c0');assert.equal(card.ended,true);assert.equal(caseIds(card).length,3);
 const h=cardsHtml(x);assert.match(h,/Latest yard/);assert.match(h,/2 earlier, under Details/);assert.match(h,/Already stopped, still without an answer · 1 truck/);
}
console.log('Tracking, EAT cutoffs, delay continuity, approvals, report import and exports passed.');
