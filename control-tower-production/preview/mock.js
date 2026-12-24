// Preview only: answers every request in the browser with invented records. Nothing leaves the page.
'use strict';
(()=>{
const EAT=10800000,DAYMS=86400000,H=3600000;
const eat=t=>new Date(t+EAT),day=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAYMS).toISOString().slice(0,10);
const now0=Date.now(),m=eat(now0).getUTCHours()*60+eat(now0).getUTCMinutes();
const today=eat(now0).toISOString().slice(0,10),opDate=m<360?day(today,-1):today,shiftNow=m<360||m>=1380?'3rd':m<930?'1st':'2nd';
const K=(d,s)=>Math.round(Date.parse(d+'T00:00:00Z')/DAYMS)*10+({'1st':1,Day:1,'2nd':2,'3rd':3}[s]||0);
const ROLE=(window.name.match(/^role:(\w+)$/)||[])[1]||'supervisor';
const PERMS={dispatcher:['allocation.view','allocation.edit','shift.enter','shift.close','reports'],
 supervisor:['allocation.view','allocation.edit','shift.enter','shift.close','shift.reopen','reports','dashboard','history','any_date'],
 management:['allocation.view','reports','dashboard','history'],
 admin:['allocation.view','allocation.edit','shift.enter','shift.close','shift.reopen','reports','dashboard','history','master_data','users','any_date']};
const perms=PERMS[ROLE]||PERMS.supervisor,p=x=>perms.includes(x),me={dispatcher:'Amina (sample)',supervisor:'Joseph (sample)',management:'Management (sample)',admin:'Administrator (sample)'}[ROLE]||'Sample';
const uid=()=>crypto.randomUUID(),iso=t=>new Date(t).toISOString();
const N=(prefix,names,label='name')=>names.map((n,i)=>({id:prefix+(i+1),[label]:n}));
function seed(){
 const drivers=N('d',['Ali Mwangome','Brian Otieno','Charles Kiprono','David Mutua','Elias Baraka','Francis Njoroge','George Wekesa','Hamisi Juma','Isaac Mwangi','James Kilonzo','Kassim Omar','Leonard Ouma','Moses Kariuki','Noor Abdi'],'full_name').map(d=>({...d,base_id:'mombasa'}));
 const trailers=Array.from({length:14},(_,i)=>({id:'z'+(i+1),plate:'ZX '+(3001+i)}));
 const trucks=Array.from({length:18},(_,i)=>({id:'t'+(i+1),plate:'KZ'+'ABC'[Math.floor(i/6)]+' '+(101+i)+'ABCDEF'[i%6],base_id:i<15?'mombasa':'nairobi',usual_driver_id:i<14?'d'+(i+1):null,usual_trailer_id:i<14?'z'+(i+1):null,wialon_unit_id:i===13?null:'w'+i,ownership:'Own',type:'Prime mover'}));
 const customers=N('C',['Coastline Traders','Highland Steel','Savanna Millers','Lakeside Cement','Baobab Fertilizers']).map(c=>({...c,label:c.name}));
 const consignees=['UPLAND STORES','RIFT AGRO','CITY BUILDERS'].map(n=>({id:n,name:n}));
 const files=[['SO-MSA-2026-01201','C1','RIFT AGRO'],['SO-MSA-2026-01202','C2','CITY BUILDERS'],['SO-MSA-2026-01203','C3','UPLAND STORES'],['SO-MSA-2026-01204','C5','RIFT AGRO'],['SO-MSA-2026-01205','C2','UPLAND STORES']].map(([name,c,con])=>({name,customerId:c,customerName:customers.find(x=>x.id===c).name,consigneeId:con,consignee:con,location:'Mombasa',bl:''}));
 const db={v:3,made:opDate,trucks,drivers,trailers,customers,consignees,files,jobs:[],lines:[],trips:[],handovers:[],shifts:[],saves:[],side:[],receipts:[],
  staff:[['u1','Joseph (sample)','supervisor@example.com','supervisor',['mombasa']],['u2','Amina (sample)','dispatch@example.com','dispatcher',['mombasa']],['u3','Management (sample)','management@example.com','management',['mombasa','nairobi','naivasha']]].map(([id,full_name,email,r,bases])=>({id,full_name,email,permissions:PERMS[r],bases,all_bases:r==='management',active:true,must_change_password:false,ready:true}))};
 const job=(date,slot,type,cust,con,from,to,cargo,ts,file,status='s1')=>{const id=uid();db.jobs.push({id,date,base_id:'mombasa',slot,job_type_id:type,client_id:null,ethos_customer:cust,ethos_customer_name:customers.find(c=>c.id===cust)?.name||null,ethos_consignee:con,vessel:'',cargo_type_id:cargo,from_place_id:from,to_place_id:to,status_id:status,note:'',created_at:iso(now0)});
  return ts.map(n=>{const t=trucks[n-1],l={id:uid(),job_id:id,date,base_id:'mombasa',slot,truck_id:t.id,driver_id:n===12?null:t.usual_driver_id,trailer_id:t.usual_trailer_id,remarks:'',status:'active',truck_status_id:null,job_file:file,job_file_state:file?null:'none_yet',finished_at:null};db.lines.push(l);return l})};
 const plan=d=>{job(d,'day','j2','C5','RIFT AGRO','p1','p3','g1',[1,2,3,4,5],'SO-MSA-2026-01204');job(d,'day','j1','C1',null,'p2','p3','g2',[6,7,8],'SO-MSA-2026-01201');if(d===opDate)job(d,'day','j3','C2','CITY BUILDERS','p1','p4','g3',[9,10,11,12],null);db.saves.push({date:d,base_id:'mombasa',slot:'day',saved_at:iso(Date.parse(d+'T05:40:00+03:00')),saved_by_name:'Amina (sample)'})};
 const prev=day(opDate,-1);plan(prev);plan(opDate);
 const at=(d,s,t,state,remarks='')=>{const l=[...db.lines].reverse().find(x=>x.truck_id===t&&x.date<=d);db.handovers.push({date:d,base_id:'mombasa',shift:s,truck_id:t,allocation_truck_id:l?.id||null,state,remarks,reported_at:iso(Math.min(now0-600000,Date.parse(d+'T'+{'1st':'14:50','2nd':'22:50','3rd':'05:20'}[s]+':00+03:00')+(s==='3rd'?DAYMS:0)))})};
 const trip=(d,s,t,n,unit='',units=null)=>db.trips.push({id:uid(),date:d,base_id:'mombasa',shift:s,truck_id:t,allocation_truck_id:db.lines.find(l=>l.date===d&&l.truck_id===t)?.id||null,trips:n,units,unit_type:unit||null,container_no:'',dn_or_gate_pass:'',weight_t:null,remarks:'',nil_reason:n?null:'waiting',on_road:false,started_date:null,arrived_at:null,activity_kind:'primary'});
 const old=job(day(opDate,-16),'day','j3','C4','CITY BUILDERS','p1','p5','g3',[13],null)[0];
 const old2=job(day(opDate,-3),'day','j3','C2','UPLAND STORES','p1','p4','g3',[14],'SO-MSA-2026-01205')[0];
 at(old.date,'1st','t13','breakdown','Waiting for gearbox at roadside');at(old2.date,'1st','t14','waiting_fuel','Fuel request sent');
 const shifts=['1st','2nd','3rd'],done=[[prev,'3rd'],...shifts.slice(0,shifts.indexOf(shiftNow)).map(s=>[opDate,s])];
 done.forEach(([d,s],i)=>{
  for(let n=1;n<=12;n++){if(d===prev&&n>8||i===done.length-1&&n>9)continue;const st={3:'loading',7:'waiting_fuel',9:'on_road'}[n]||'waiting_job';at(d,s,'t'+n,st,n===7?'Tank below quarter':'');if(n<9)trip(d,s,'t'+n,n%4===0?0:1+n%3,n>5?'containers':n===2?'bags':'',n>5?(n%4===0?null:(1+n%3)*2):n===2?1200:null)}
  if(i<done.length-1)db.shifts.push({date:d,base_id:'mombasa',shift:s,closed_at:iso(now0-H*8),closed_by_name:'Joseph (sample)'});
 });
 const from=done.at(-1);
 db.side.push({id:uid(),base_id:'mombasa',truck_id:'t4',allocation_truck_id:db.lines.find(l=>l.truck_id==='t4'&&l.date===from[0])?.id,started_date:from[0],started_shift:from[1],ethos_customer:'C3',customer_name:'Savanna Millers',ethos_consignee:null,job_file:null,file_state:'none_yet',route:'Shed to wagon',remarks:'About half finished',state:'open'});
 return db;
}
let db;try{db=JSON.parse(sessionStorage.getItem('ct-preview-db')||'null')}catch{db=null}
if(!db||db.v!==3||db.made!==opDate)db=seed();
const store=()=>{try{sessionStorage.setItem('ct-preview-db',JSON.stringify(db))}catch{/* kept in memory */}};
const plate=id=>db.trucks.find(t=>t.id===id)?.plate;
const latest=(id,before)=>db.handovers.filter(h=>h.truck_id===id&&K(h.date,h.shift)<before).sort((a,b)=>K(b.date,b.shift)-K(a.date,a.shift))[0];
const line=id=>db.lines.find(l=>l.id===id);
const carry=(b,d,s)=>db.trucks.map(t=>latest(t.id,K(d,s))).filter(h=>h&&h.base_id===b&&h.state!=='available'&&!line(h.allocation_truck_id)?.finished_at);
const slotFor=(b,d,s)=>{const have=new Set(db.jobs.filter(j=>j.date===d&&j.base_id===b).map(j=>j.slot));return have.has(s)?s:'day'};
function expected(b,d,s){
 const out=new Map(),add=(t,a)=>{if(!out.has(t))out.set(t,a)},slot=slotFor(b,d,s);
 for(const l of db.lines)if(l.date===d&&l.base_id===b&&l.status==='active'&&l.slot===slot){const h=latest(l.truck_id,K(d,s));if(slot===s||!(h?.date===d&&h.state==='available'))add(l.truck_id,l.id)}
 for(const h of carry(b,d,s))add(h.truck_id,h.allocation_truck_id);
 for(const w of db.side)if(w.base_id===b&&w.state==='open'&&K(w.started_date,w.started_shift)<=K(d,s))add(w.truck_id,w.allocation_truck_id);
 for(const x of [...db.trips,...db.handovers])if(x.date===d&&x.base_id===b&&x.shift===s)add(x.truck_id,x.allocation_truck_id);
 return [...out].map(([truck_id,a])=>({shift:s,truck_id,allocation_truck_id:a,allocation:line(a)||null,job:db.jobs.find(j=>j.id===line(a)?.job_id)||null}));
}
function unfinished(b,before){
 const by=new Map();
 for(const l of db.lines){
  if(l.base_id!==b||l.date>=before||l.finished_at||l.status!=='active')continue;
  const h=latest(l.truck_id,Infinity),state=h&&h.date>=l.date?h.state:null;
  const shunting=['j1','j2'].includes(db.jobs.find(j=>j.id===l.job_id).job_type_id);
  if(state==='available'||shunting&&(!state||db.lines.some(n=>n.truck_id===l.truck_id&&n.date>l.date&&n.date<=before)))continue;
  if(!by.has(l.truck_id))by.set(l.truck_id,[]);by.get(l.truck_id).push({l,state,h});
 }
 return [...by.values()].map(rs=>{rs.sort((a,b)=>b.l.date.localeCompare(a.l.date));const {l,state,h}=rs[0],j=db.jobs.find(x=>x.id===l.job_id);
  return {line_id:l.id,truck_id:l.truck_id,plate:plate(l.truck_id),date:l.date,since:rs.at(-1).l.date,lines:rs.length,state,state_at:h?.reported_at,remarks:h?.remarks||'',on_road:false,customer:j.ethos_customer_name,consignee:j.ethos_consignee,from_place:PLACES.find(x=>x.id===j.from_place_id)?.name,to_place:PLACES.find(x=>x.id===j.to_place_id)?.name,job_file:l.job_file,driver:db.drivers.find(x=>x.id===l.driver_id)?.full_name,planned:db.lines.some(x=>x.truck_id===l.truck_id&&x.date===before)}}).sort((a,b)=>a.since.localeCompare(b.since));
}
const PLACES=N('p',['Berth 7/8','Berth 13','Main yard','Nairobi depot','Kampala']),BASES=[{id:'mombasa',name:'Mombasa',has_shifts:true},{id:'nairobi',name:'Nairobi',has_shifts:false},{id:'naivasha',name:'Naivasha',has_shifts:false}];
const STATUSES=['Allocated','Loading','On Way','Arrived','Offloaded','On Way Back','Waiting Fuel','Breakdown','Standby','Completed','Cancelled'].map((name,i)=>({id:'s'+(i+1),name,is_final:i>8,system_only:false}));
function summary(b,d){
 const start=day(d,-((new Date(d+'T00:00:00Z').getUTCDay()+6)%7)),rows=[];
 for(const period of ['day','week']){const g=new Map();
  for(const t of db.trips.filter(t=>t.base_id===b&&t.trips>0&&(period==='day'?t.date===d:t.date>=start&&t.date<=d))){
   const l=line(t.allocation_truck_id),j=db.jobs.find(x=>x.id===l?.job_id),sec=t.activity_kind==='secondary',r={period,kind:t.activity_kind,customer:sec?t.activity_customer_name:j?.ethos_customer_name||'Unassigned',consignee:(sec?t.activity_ethos_consignee:j?.ethos_consignee)||'—',job_file:(sec?t.activity_job_file:l?.job_file)||'No job file created'},k=JSON.stringify(r);
   if(!g.has(k))g.set(k,{...r,trips:0,set:new Set()});g.get(k).trips+=t.trips;g.get(k).set.add(t.truck_id)}
  for(const {set,...r} of g.values())rows.push({...r,trips:r.trips,trucks:set.size})}
 const sum=x=>rows.filter(r=>r.period===x).reduce((s,r)=>s+r.trips,0),n=f=>new Set(db.trips.filter(t=>t.trips>0&&f(t)).map(t=>t.truck_id)).size;
 return {rows,week_start:start,week_complete:true,daily_trips:sum('day'),weekly_trips:sum('week'),daily_trucks:n(t=>t.date===d),weekly_trucks:n(t=>t.date>=start&&t.date<=d)};
}
function workspace(q){
 const date=q.get('date')||today,base=q.get('base')||'mombasa',prev=day(date,-1),own=x=>x.date===date&&x.base_id===base,shifts=base==='mombasa'?['1st','2nd','3rd']:[];
 return {trucks:db.trucks,drivers:db.drivers,trailers:db.trailers,customers:db.customers,consignees:db.consignees,files:db.files,clients:[],places:PLACES,types:[{id:'j1',name:'Container shunting',is_shunting:true},{id:'j2',name:'Bulk shunting',is_shunting:true},{id:'j3',name:'Long distance',is_shunting:false}],
  cargo:[{id:'g1',name:'Fertilizer',default_unit_type:'bags'},{id:'g2',name:'Containers',default_unit_type:'containers'},{id:'g3',name:'Steel coils',default_unit_type:'coils'}],statuses:STATUSES,
  jobs:db.jobs.filter(j=>[date,prev].includes(j.date)),lines:db.lines.filter(l=>[date,prev].includes(l.date)&&l.status==='active'),shifts:db.shifts.filter(own),trips:db.trips.filter(own),road:[],arrived:[],daily:db.trucks.slice(0,12).map((t,i)=>({truck_id:t.id,km:18+i*7})),
  locations:date===today?positions().map(x=>({...x,place:x.speed?'Port Reitz Road':'Main yard'})):[],saves:db.saves.filter(own),workSummary:summary(base,date),
  handover:{current:db.handovers.filter(own),carry:shifts.flatMap(s=>carry(base,date,s).map(h=>({...h,target_shift:s}))),expected:shifts.flatMap(s=>expected(base,date,s))},
  continuity:{open_work:unfinished(base,date),side_work:db.side.filter(w=>w.base_id===base&&(w.state==='open'||w.finished_date>=date)).map(w=>({...w,plate:plate(w.truck_id)})),receipts:db.receipts.filter(own)},
  base,bases:BASES,allBases:BASES,date,prev,today,jobFilesAuthorized:true,viewer:me,mustChangePassword:false,
  capabilities:{allocate:p('allocation.edit'),enter:p('shift.enter')&&date<=today,close:p('shift.close')&&date<=today,reopen:p('shift.reopen')&&date<=today,finish:p('shift.enter')||p('allocation.edit'),staff:p('users'),dashboard:p('dashboard'),view:true,anyDate:true}};
}
const positions=()=>db.trucks.map((t,i)=>({truck_id:t.id,at:iso(now0-(i%7===6?3*H:120000)),lat:i<12?-4.04+i*.006:-1.3-i*.02,lon:i<12?39.62+(i%4)*.012:36.86+i*.012,speed:[38,0,0,52,0,24,0,0,61,0,0,45][i%12],place:'Mombasa Road'}));
async function snapshot(){
 const {liveNormalize}=await import('./engine.mjs'),start=day(today,-6);
 const live=db.lines.filter(l=>l.status==='active'),visits=[[2,3.5],[5,7.2],[7,1.1]].map(([i,h],n)=>({id:'v'+n,truck_id:db.trucks[i].id,geofence_id:n===1?'2':'1',geofence_name:n===1?'Highland Steel yard':'Coastline Traders warehouse',site_type:'customer',arrived_at:iso(now0-h*H),left_at:null,hours:h,ongoing:true}));
 const at=positions();for(const v of visits){const x=at.find(q=>q.truck_id===v.truck_id);x.speed=0;x.at=iso(now0-60000);x.lat=v.geofence_id==='1'?-4.05:-4.02;x.lon=v.geofence_id==='1'?39.66:39.6}
 const raw={trucks:db.trucks,drivers:db.drivers,clients:[{id:'C1',name:'Coastline Traders',free_hours:3,active:true},{id:'C2',name:'Highland Steel',free_hours:4,active:true}],places:PLACES,statuses:STATUSES,
  geofences:[{wialon_id:'1',name:'Coastline Traders warehouse',site_type:'customer',shape:'circle',lat:-4.05,lon:39.66,radius_m:300},{wialon_id:'2',name:'Highland Steel yard',site_type:'customer',shape:'circle',lat:-4.02,lon:39.6,radius_m:300},{wialon_id:'3',name:'Lakeside Cement store',site_type:'customer',shape:'circle',lat:-1.3,lon:36.8,radius_m:300}],
  clientGeofences:[{client_id:'C1',wialon_geofence_id:'1'},{client_id:'C2',wialon_geofence_id:'2'}],positions:at,jobs:db.jobs.map(j=>({...j,client_id:j.ethos_customer})),allocations:live,visits,stops:[],
  gpsTrips:db.trucks.slice(0,12).flatMap((t,i)=>[1,2,3].map(n=>({truck_id:t.id,started_at:iso(now0-n*5*H-i*600000),ended_at:iso(now0-n*5*H-i*600000+H),km:n===3?1.2:9+i}))),
  gpsSync:{at:iso(now0-90000),ok:true,mode:'positions'},ethosSync:{at:iso(now0-600000),ok:true},steps:[],shiftLines:db.trips,notes:[],erpTrips:[],links:[],orders:[],handovers:carry('mombasa',opDate,shiftNow).map(h=>({line:h.allocation_truck_id,truck:h.truck_id,base:h.base_id,state:h.state,label:{on_road:'On the way',loading:'Loading',waiting_fuel:'Waiting for fuel',waiting_job:'Waiting for main job',breakdown:'Breakdown / workshop'}[h.state]||h.state,reportedAt:h.reported_at})),
  openWork:unfinished('mombasa',opDate).map(w=>({line:w.line_id,since:w.since})),ethosAllowed:true,startDay:start};
 return {...liveNormalize(raw,Date.now()),access:{dispatch:true,staff:p('users'),mustChangePassword:false}};
}
const fail=message=>{throw Error(message)};
const rpcs={
 ct_save_allocation_plan_v2({p:x}){
  for(const j of x.jobs){
   const old=db.jobs.find(q=>q.id===j.id);
   if(j.removed){db.jobs=db.jobs.filter(q=>q!==old);db.lines=db.lines.filter(l=>l.job_id!==j.id);continue}
   const {trucks,...f}=j,job=old||{id:uid(),created_at:iso(Date.now())};Object.assign(job,{...f,id:job.id,date:x.date,base_id:x.base_id,slot:x.slot,ethos_customer_name:db.customers.find(c=>c.id===f.ethos_customer)?.name||null});if(!old)db.jobs.push(job);
   const keepIds=trucks.map(t=>t.id).filter(Boolean);db.lines=db.lines.filter(l=>l.job_id!==job.id||keepIds.includes(l.id));
   for(const {file_choice:c,status_id,...t} of trucks){const l=db.lines.find(q=>q.id===t.id)||{id:uid(),finished_at:null},isNew=!t.id;Object.assign(l,{...t,id:l.id,truck_status_id:status_id,job_id:job.id,date:x.date,base_id:x.base_id,slot:x.slot,status:'active',job_file:c.startsWith('__')?null:c,job_file_state:c==='__NO_FILE__'?'none_yet':c==='__NOT_SURE__'?'not_sure':null});if(isNew)db.lines.push(l)}
  }
  db.saves=db.saves.filter(s=>!(s.date===x.date&&s.base_id===x.base_id&&s.slot===x.slot));db.saves.push({date:x.date,base_id:x.base_id,slot:x.slot,saved_at:iso(Date.now()),saved_by_name:me});return {ok:true};
 },
 ct_save_trip_lines_v3({p:x}){
  const same=t=>t.date===x.date&&t.base_id===x.base_id&&t.shift===x.shift&&t.truck_id===x.truck_id;
  if(x.handover_state==='available'&&db.side.some(w=>w.truck_id===x.truck_id&&w.state==='open'))fail('Secondary work is still open. Finish or cancel it before making the truck available');
  const a=expected(x.base_id,x.date,x.shift).find(e=>e.truck_id===x.truck_id)?.allocation_truck_id||null;
  db.trips=db.trips.filter(t=>!same(t));
  for(const l of x.lines)db.trips.push({...l,id:l.id||uid(),date:x.date,base_id:x.base_id,shift:x.shift,truck_id:x.truck_id,allocation_truck_id:a,activity_customer_name:db.customers.find(c=>c.id===l.activity_ethos_customer)?.name||null,activity_job_file:l.activity_job_file?.startsWith('__')?null:l.activity_job_file,activity_file_state:l.activity_job_file==='__NO_FILE__'?'none_yet':'not_sure',road_trips:l.trips,...(l.on_road?{trips:0,started_date:x.date,started_shift:x.shift}:{})});
  if(x.handover_state){db.handovers=db.handovers.filter(h=>!same(h));db.handovers.push({date:x.date,base_id:x.base_id,shift:x.shift,truck_id:x.truck_id,allocation_truck_id:a,state:x.handover_state,remarks:x.handover_remarks||'',reported_at:iso(Date.now())})}
  return {ok:true};
 },
 ct_close_shift_v3({p_date:d,p_base:b,p_shift:s}){const miss=expected(b,d,s).filter(e=>!db.handovers.some(h=>h.date===d&&h.shift===s&&h.truck_id===e.truck_id));if(miss.length)fail('Save handover status for: '+miss.map(e=>plate(e.truck_id)).join(', '));db.shifts=db.shifts.filter(x=>!(x.date===d&&x.shift===s));db.shifts.push({date:d,base_id:b,shift:s,closed_at:iso(Date.now()),closed_by_name:me});return {ok:true}},
 reopen_shift({p_date:d,p_shift:s}){db.shifts=db.shifts.filter(x=>!(x.date===d&&x.shift===s));return {ok:true}},
 ct_confirm_handover({p_base:b,p_date:d,p_shift:s,p_note:n}){db.receipts.push({date:d,base_id:b,shift:s,items:carry(b,d,s).map(h=>({truck_id:h.truck_id,plate:plate(h.truck_id),state:h.state})),note:n,confirmed_at:iso(Date.now()),confirmed_by_name:me});return {ok:true}},
 ct_finish_work({p:x}){if(db.side.some(w=>w.truck_id===x.truck_id&&w.state==='open'))fail('Finish or cancel the open secondary work first');for(const l of db.lines)if(l.truck_id===x.truck_id&&l.date<x.before&&!l.finished_at)l.finished_at=iso(Date.now());return {ok:true}},
 ct_side_work_start({p:x}){const {job_file:f,date,shift,...r}=x;db.side.push({...r,id:uid(),allocation_truck_id:expected(x.base_id,date,shift).find(e=>e.truck_id===x.truck_id)?.allocation_truck_id||null,started_date:date,started_shift:shift,customer_name:db.customers.find(c=>c.id===x.ethos_customer)?.name||null,job_file:f.startsWith('__')?null:f,file_state:f==='__NO_FILE__'?'none_yet':'linked',state:'open'});return {ok:true}},
 ct_side_work_finish({p:x}){const w=db.side.find(q=>q.id===x.id);Object.assign(w,{state:x.outcome,finished_date:x.date,finished_shift:x.shift});if(x.outcome==='done')db.trips.push({id:uid(),date:x.date,base_id:w.base_id,shift:x.shift,truck_id:w.truck_id,allocation_truck_id:w.allocation_truck_id,trips:Number(x.trips),units:null,unit_type:null,container_no:'',dn_or_gate_pass:'',weight_t:null,remarks:x.note||w.remarks||'',nil_reason:null,on_road:false,arrived_at:null,activity_kind:'secondary',activity_ethos_customer:w.ethos_customer,activity_customer_name:w.customer_name,activity_ethos_consignee:w.ethos_consignee,activity_job_file:w.job_file,activity_file_state:w.file_state,activity_route:w.route});return {ok:true}},
 ct_staff_list:()=>db.staff,
 ct_staff_save({p:{temporary_password:t,...x}}){const u=db.staff.find(q=>q.id===x.id);Object.assign(u,x,{ready:true,must_change_password:u.must_change_password||!!t});return {ok:true}},
 ct_password_changed:()=>null,
};
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
window.previewCalls=[];
window.fetch=async(url,options={})=>{
 const u=new URL(url,location.href),name=u.pathname.split('/').at(-1);
 if(u.pathname.endsWith('/api/dispatch'))return reply(structuredClone(workspace(u.searchParams)));
 if(u.pathname.endsWith('/api/snapshot'))return reply(await snapshot());
 const body=options.body?JSON.parse(options.body):{};window.previewCalls.push([name,body]);
 if(name==='staff-accounts'){
  if(body.action==='create'){const email=body.email.trim().toLowerCase();if(db.staff.some(s=>s.email===email))return reply({error:'This email already has an account.'},409);const id=uid();db.staff.push({id,email,full_name:'',permissions:[],bases:[],all_bases:false,active:false,must_change_password:false,ready:false});store();return reply({id,password:'Sample-Only-0000'})}
  db.staff.find(s=>s.id===body.id).must_change_password=true;store();return reply({id:body.id,password:'Sample-Only-0000'});
 }
 if(rpcs[name])try{const out=rpcs[name](body);store();return reply(structuredClone(out))}catch(e){return reply({message:e.message},400)}
 return reply({message:'Not part of this preview.'},404);
};
liveSession={token:'preview',refresh:'preview',userId:'preview-'+ROLE,expiresAt:Date.now()+DAYMS,since:Date.now()};
document.addEventListener('DOMContentLoaded',()=>{
 // No sign-in form in the preview: nobody should type a real password here.
 for(const id of ['loginForm','gateSignIn'])document.getElementById(id)?.style.setProperty('display','none','important');
 document.querySelectorAll('#loginForm input,#liveForm input').forEach(x=>{x.disabled=true});
 (document.getElementById('gateSignIn')||document.getElementById('loginForm'))?.insertAdjacentHTML('afterend','<button class="btn primary" type="button" data-restart>Open the preview again</button>');
});
document.addEventListener('click',e=>{
 if(e.target.closest('[data-restart]')){location.reload();return}
 const off=e.target.closest('[data-action="export"],[data-action="print"],[data-action^="export"],#changePassword');
 if(off){e.preventDefault();e.stopImmediatePropagation();const text='This button works on the real site. It is switched off in the preview.',n=document.getElementById('notice');if(n)n.textContent=text;else showToast(text);return}
 const a=e.target.closest('a[href]');
 if(a&&parent!==window){const [file,hash]=a.getAttribute('href').split('#');if(/^(dispatch|tracking)\.html$/.test(file)){e.preventDefault();parent.postMessage({ctPreview:file,hash:hash||''},'*')}}
},true);
})();
