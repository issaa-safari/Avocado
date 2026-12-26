// Page access rules, alerts, waiting times and map arithmetic, without a browser.
import assert from 'node:assert/strict';
import {PAGES,ROLES,levelsOf,permissionsFor,roleFor} from '../public/access.mjs';
import {alerts,late,trackingRows,trackingHtml,truckHtml,freshLine,freshState,state} from '../public/tracking.mjs';
import {fit,groups,project} from '../public/map.mjs';
for(const [key,r] of Object.entries(ROLES)){
 const {permissions,pages}=permissionsFor(r.levels,r.anyDate);
 for(const p of PAGES)assert.ok(p.levels.includes(r.levels[p.id]),key+' '+p.id);
 assert.deepEqual(levelsOf(permissions,pages),r.levels,key);
 assert.deepEqual(levelsOf(permissions,null),r.levels,key+': an account saved before page access sees the same pages');
 assert.equal(roleFor(r.levels,r.anyDate),key);
}
assert.equal(levelsOf(['allocation.view'],['today']).allocation,'','A page that was not chosen stays hidden');
assert.equal(levelsOf([],['allocation','daily','staff']).allocation+levelsOf([],['daily','staff']).daily+levelsOf([],['staff']).staff,'','A page never gives a permission');
assert.equal(levelsOf(['users'],['map']).staff,'work','An administrator never loses the staff page');
// Case work follows the Alerts choice.
assert.deepEqual(permissionsFor({today:'see',map:'see'}),{permissions:[],pages:['today','map']});
assert.ok(permissionsFor({alerts:'work'}).permissions.includes('job_control'));
const now='2026-12-23T12:00:00.000Z',T=(id,status,x={})=>({id,registration:'KZA '+id,status,location:'Place <b>',driver:'D',customer:status==='At customer'?'Client':'',jobId:'',dwell:null,sla:null,speed:0,updatedAt:now,...x});
const s={generatedAt:now,gpsSync:{at:now,ok:true},ethosAllowed:true,ethosFresh:true,erpTrips:[],events:[],qualityGeofences:[{name:'Gate',customer:'Unverified',mapping:'Unmapped',sla:null}],
 trucks:[T('1','At customer',{dwell:5,sla:3}),T('2','At customer',{dwell:2,sla:3}),T('3','At customer',{dwell:9}),T('4','Moving',{speed:40}),T('5','Offline',{lastMoving:true}),T('6','Offline'),T('7','No tracker link'),T('8','Idle',{dwell:20}),T('9','GPS stale')],
 jobs:[{id:'j',truck:'1',truckPlate:'KZA 1',date:'2026-12-23',customer:'=Client',consignee:'',origin:'A',destination:'B',driver:'D',reference:'SO-1',status:'Offloaded',handover:'',reportedTrips:2,recordedOffloaded:true}],
 evidence:[{id:'j',truck:'1',truckPlate:'KZA 1',customer:'=Client',reference:'SO-1',date:'2026-12-23',status:'Operational progress · review ERP'}],
 trips:[{truck:'1',truckPlate:'KZA 1',start:now,end:now,distance:12.4,movementClass:'GPS movement',customer:'Unassigned',jobReference:''},{truck:'1',truckPlate:'KZA 1',start:now,end:now,distance:1,movementClass:'Short GPS movement',customer:'',jobReference:''}]};
assert.deepEqual(s.trucks.filter(late).map(t=>t.id),['1'],'Late only when both the arrival and the free time are known');
assert.deepEqual(alerts(s).map(a=>[a.kind,a.rows.map(r=>r.truck).join()]),[['act','1'],['act','5'],['act','4'],['act','1'],['info','6'],['info','7'],['info','3']]);
for(const p of ['map','delays','jobs','alerts','trackers','places','km'])for(const tab of ['','visits','customers','gps','ethos']){const st={...freshState(),tab},r=trackingRows(p,s,st);assert.ok(r.rows.every(x=>x.length===r.headers.length),p);const h=trackingHtml(p,s,st);assert.ok(!h.includes('Place <b>'),p+' escapes text');assert.ok(!/undefined|null|NaN|SLA|geofence|Wialon|ERP/.test(h.replace(/<[^>]+>/g,' ')),p+tab+' has a technical word')}
assert.equal(trackingRows('km',s,freshState()).rows[0][1],1,'Short movements are not trips');
assert.equal(trackingRows('map',s,{...freshState(),q:'kza4'}).rows.length,1,'Spaces in a registration do not matter');
assert.deepEqual([state(T('a','GPS stale'))[2],state(T('b','GPS stale',{lastMoving:true}))[2],state(T('c','Offline'))[2]],['parked','silent','silent'],'A resting tracker on a standing truck is not a lost signal');
assert.match(freshLine(s,'',Date.parse(now)+60000),/Positions updated/);assert.match(freshLine(s,'',Date.parse(now)+30*60000),/stopped updating/);
assert.match(truckHtml({truck:{id:'1',plate:'KZA 1'},driver:'D',trailer:'—',base:'M',today:[],open:'',snap:s,tracking:true,buttons:''}),/Late by 2 h/);
const pts=[{lat:-4.05,lon:39.66},{lat:-1.29,lon:36.82}],f=fit(pts,600,400);
for(const p of pts){const [x,y]=project(p.lat,p.lon,f.z);assert.ok(Math.abs(x-f.x)<=300&&Math.abs(y-f.y)<=200,'Every truck fits on the map')}
{const [a,b]=project(-1.2921,36.8219,10);assert.deepEqual([Math.floor(a/256),Math.floor(b/256)],[616,515],'Nairobi is on its own map picture')}
assert.equal(groups([pts[0],pts[0],pts[1]],8).length,2);assert.equal(fit([],600,400).z,6);
const [x,y]=project(0,0,0);assert.ok(Math.abs(x-128)<1e-6&&Math.abs(y-128)<1e-6);
console.log('Page access, alerts, waiting times and map passed.');
