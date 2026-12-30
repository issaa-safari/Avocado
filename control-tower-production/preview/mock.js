// Preview only: answers every request in the browser with invented records. Nothing leaves the page.
'use strict';
(()=>{
const EAT=10800000,DAYMS=86400000,H=3600000;
const eat=t=>new Date(t+EAT),day=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAYMS).toISOString().slice(0,10);
const now0=Date.now(),m=eat(now0).getUTCHours()*60+eat(now0).getUTCMinutes();
const today=eat(now0).toISOString().slice(0,10),opDate=m<360?day(today,-1):today,shiftNow=m<360||m>=1380?'3rd':m<930?'1st':'2nd';
const K=(d,s)=>Math.round(Date.parse(d+'T00:00:00Z')/DAYMS)*10+({'1st':1,Day:1,'2nd':2,'3rd':3}[s]||0);
const ROLE=(window.name.match(/^role:(\w+)$/)||[])[1]||'supervisor';
const PERMS={clerk:['shift.enter','shift.close','reports'],tracking:['job_control','reports','dashboard','history'],
 dispatcher:['allocation.view','allocation.edit','shift.enter','shift.close','reports'],
 supervisor:['allocation.view','allocation.edit','shift.enter','shift.close','shift.reopen','job_control','reports','dashboard','history','any_date'],
 management:['allocation.view','reports','dashboard','history'],
 admin:['allocation.view','allocation.edit','shift.enter','shift.close','shift.reopen','job_control','reports','dashboard','history','master_data','users','any_date']};
const perms=PERMS[ROLE]||PERMS.supervisor,p=x=>perms.includes(x),me={dispatcher:'Amina (sample)',supervisor:'Joseph (sample)',management:'Management (sample)',admin:'Administrator (sample)',clerk:'Shift clerk (sample)',tracking:'Tracking team (sample)'}[ROLE]||'Sample';
const uid=()=>crypto.randomUUID(),iso=t=>new Date(t).toISOString();
const N=(prefix,names,label='name')=>names.map((n,i)=>({id:prefix+(i+1),[label]:n}));
function seed(){
 const drivers=N('d',['Ali Mwangome','Brian Otieno','Charles Kiprono','David Mutua','Elias Baraka','Francis Njoroge','George Wekesa','Hamisi Juma','Isaac Mwangi','James Kilonzo','Kassim Omar','Leonard Ouma','Moses Kariuki','Noor Abdi','Omar Said','Peter Musyoka','Rashid Ali'],'full_name').map((d,i)=>({...d,base_id:'mombasa',phone:i%5===4?'':'0700 000 '+String(101+i),active:true}));
 const trailers=Array.from({length:14},(_,i)=>({id:'z'+(i+1),plate:'ZX '+(3001+i),active:true}));
 const trucks=Array.from({length:18},(_,i)=>({id:'t'+(i+1),plate:'KZ'+'ABC'[Math.floor(i/6)]+' '+(101+i)+'ABCDEF'[i%6],base_id:i<15?'mombasa':'nairobi',usual_driver_id:i<14?'d'+(i+1):null,usual_trailer_id:i<14?'z'+(i+1):null,wialon_unit_id:i===13?null:'w'+i,ownership:'own',type:'flatbed',active:true}));
 const customers=N('C',['Coastline Traders','Highland Steel','Savanna Millers','Lakeside Cement','Baobab Fertilizers']).map(c=>({...c,label:c.name}));
 const consignees=['UPLAND STORES','RIFT AGRO','CITY BUILDERS'].map(n=>({id:n,name:n}));
 const files=[['SO-MSA-2026-01201','C1','RIFT AGRO'],['SO-MSA-2026-01202','C2','CITY BUILDERS'],['SO-MSA-2026-01203','C3','UPLAND STORES'],['SO-MSA-2026-01204','C5','RIFT AGRO'],['SO-MSA-2026-01205','C2','UPLAND STORES']].map(([name,c,con])=>({name,customerId:c,customerName:customers.find(x=>x.id===c).name,consigneeId:con,consignee:con,location:'Mombasa',bl:''}));
 const db={v:7,reports:[],made:opDate,trucks,drivers,trailers,customers,consignees,files,jobs:[],lines:[],trips:[],handovers:[],shifts:[],saves:[],side:[],receipts:[],
  staff:[['u1','Joseph (sample)','supervisor@example.com','supervisor',['mombasa']],['u2','Amina (sample)','dispatch@example.com','dispatcher',['mombasa']],['u3','Management (sample)','management@example.com','management',['mombasa','nairobi','naivasha']]].map(([id,full_name,email,r,bases])=>({id,full_name,email,permissions:PERMS[r],pages:null,bases,all_bases:r==='management',active:true,must_change_password:false,ready:true}))};
 const job=(date,slot,type,cust,con,from,to,cargo,ts,file,status='s1')=>{const id=uid();db.jobs.push({id,date,base_id:'mombasa',slot,job_type_id:type,client_id:null,ethos_customer:cust,ethos_customer_name:customers.find(c=>c.id===cust)?.name||null,ethos_consignee:con,vessel:'',cargo_type_id:cargo,from_place_id:from,to_place_id:to,status_id:status,note:'',created_at:iso(now0)});
  return ts.map(n=>{const t=trucks[n-1],l={id:uid(),job_id:id,date,base_id:'mombasa',slot,truck_id:t.id,driver_id:n===12?null:t.usual_driver_id,trailer_id:t.usual_trailer_id,remarks:'',status:'active',truck_status_id:null,job_file:file,job_file_state:file?null:'none_yet',finished_at:null};db.lines.push(l);return l})};
 const plan=d=>{job(d,'day','j2','C5','RIFT AGRO','p1','p3','g1',[1,2,3,4,5],'SO-MSA-2026-01204');job(d,'day','j1','C1',null,'p2','p3','g2',[6,7,8],'SO-MSA-2026-01201');if(d===opDate)job(d,'day','j3','C2','CITY BUILDERS','p1','p4','g3',[9,10,11,12],null);db.saves.push({date:d,base_id:'mombasa',slot:'day',saved_at:iso(Date.parse(d+'T05:40:00+03:00')),saved_by_name:'Amina (sample)'})};
 const prev=day(opDate,-1);plan(day(prev,-1));plan(prev);plan(opDate);
 const at=(d,s,t,state,remarks='')=>{const l=[...db.lines].reverse().find(x=>x.truck_id===t&&x.date<=d);db.handovers.push({date:d,base_id:'mombasa',shift:s,truck_id:t,allocation_truck_id:l?.id||null,state,remarks,reported_at:iso(Math.min(now0-600000,Date.parse(d+'T'+{'1st':'14:50','2nd':'22:50','3rd':'05:20'}[s]+':00+03:00')+(s==='3rd'?DAYMS:0)))})};
 const trip=(d,s,t,n,unit='',units=null)=>db.trips.push({id:uid(),date:d,base_id:'mombasa',shift:s,truck_id:t,allocation_truck_id:db.lines.find(l=>l.date===d&&l.truck_id===t)?.id||null,trips:n,units,unit_type:unit||null,container_no:'',dn_or_gate_pass:'',weight_t:null,remarks:'',nil_reason:n?null:'waiting',on_road:false,started_date:null,arrived_at:null,activity_kind:'primary'});
 // Nairobi, whole day: one truck still on the road, one job not finished, one done.
 const nb=job(opDate,'day','j3','C3','UPLAND STORES','p4','p5','g2',[16,17,18],'SO-MSA-2026-01203');nb.forEach(l=>{l.base_id='nairobi'});db.jobs.at(-1).base_id='nairobi';db.saves.push({date:opDate,base_id:'nairobi',slot:'day',saved_at:iso(now0-H*3),saved_by_name:'Amina (sample)'});
 for(const [n,x] of [[16,{trips:0,on_road:true,road_trips:1,started_date:opDate,started_shift:'Day'}],[17,{trips:0,nil_reason:'waiting'}],[18,{trips:1}]])db.trips.push({id:uid(),date:opDate,base_id:'nairobi',shift:'Day',truck_id:'t'+n,allocation_truck_id:nb[n-16].id,units:null,unit_type:null,container_no:'',dn_or_gate_pass:'',weight_t:null,remarks:'',nil_reason:null,on_road:false,started_date:null,arrived_at:null,activity_kind:'primary',...x});
 const old=job(day(opDate,-16),'day','j3','C4','CITY BUILDERS','p1','p5','g3',[13],null)[0];
 const old2=job(day(opDate,-3),'day','j3','C2','UPLAND STORES','p1','p4','g3',[14],'SO-MSA-2026-01205')[0];
 at(old.date,'1st','t13','breakdown','Waiting for gearbox at roadside');at(old2.date,'1st','t14','waiting_fuel','Fuel request sent');
 const shifts=['1st','2nd','3rd'],done=[...shifts.map(s=>[day(prev,-1),s]),...shifts.map(s=>[prev,s]),...shifts.slice(0,shifts.indexOf(shiftNow)).map(s=>[opDate,s])];
 done.forEach(([d,s],i)=>{
  for(let n=1;n<=12;n++){if(d<opDate&&n>8||d===prev&&s==='3rd'&&(n===3||n===8)||i===done.length-1&&n>9)continue;const st={3:'loading',7:'waiting_fuel',9:'on_road'}[n]||'waiting_job';at(d,s,'t'+n,st,n===7?'Tank below quarter':'');if(n<9)trip(d,s,'t'+n,n%4===0?0:1+n%3,n>5?'containers':n===2?'bags':'',n>5?(n%4===0?null:(1+n%3)*2):n===2?1200:null)}
  if(d<opDate){at(d,s,'t13','breakdown','Waiting for gearbox at roadside');at(d,s,'t14','waiting_fuel','Fuel request sent')}
  if(i<done.length-1&&!(d===prev&&s==='3rd'))db.shifts.push({date:d,base_id:'mombasa',shift:s,closed_at:iso(now0-H*8),closed_by_name:'Joseph (sample)'});
 });
 const from=done.at(-1);
 db.side.push({id:uid(),base_id:'mombasa',truck_id:'t4',allocation_truck_id:db.lines.find(l=>l.truck_id==='t4'&&l.date===from[0])?.id,started_date:from[0],started_shift:from[1],ethos_customer:'C3',customer_name:'Savanna Millers',ethos_consignee:null,job_file:null,file_state:'none_yet',route:'Shed to wagon',remarks:'About half finished',state:'open'});
 return db;
}
let db;try{db=JSON.parse(sessionStorage.getItem('ct-preview-db')||'null')}catch{db=null}
const fresh=!db||db.v!==7||db.made!==opDate;if(fresh)db=seed();
const store=()=>{try{sessionStorage.setItem('ct-preview-db',JSON.stringify(db))}catch{/* kept in memory */}};
const plate=id=>db.trucks.find(t=>t.id===id)?.plate;
const latest=(id,before)=>db.handovers.filter(h=>h.truck_id===id&&K(h.date,h.shift)<before).sort((a,b)=>K(b.date,b.shift)-K(a.date,a.shift))[0];
const line=id=>db.lines.find(l=>l.id===id);
const carry=(b,d,s)=>db.trucks.map(t=>latest(t.id,K(d,s))).filter(h=>h&&h.base_id===b&&h.state!=='available'&&!line(h.allocation_truck_id)?.finished_at);
const slotFor=(b,d,s)=>{const have=new Set(db.jobs.filter(j=>j.date===d&&j.base_id===b).map(j=>j.slot));return have.has(s)?s:'day'};
function expected(b,d,s){
 const out=new Map(),add=(t,a)=>{if(!out.has(t))out.set(t,a)},slot=slotFor(b,d,s);
 for(const l of db.lines)if(l.date===d&&l.base_id===b&&l.status==='active'&&l.slot===slot){const by=db.jobs.find(j=>j.id===l.job_id)?.tracking_at;if(by&&b==='mombasa'&&Date.parse(by)>=Date.parse((s==='3rd'?day(d,1):d)+'T'+{'1st':'15:30','2nd':'23:00','3rd':'06:00'}[s]+':00+03:00'))continue;const h=latest(l.truck_id,K(d,s));if(slot===s||!(h?.date===d&&h.state==='available'))add(l.truck_id,l.id)}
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
  const road=db.trips.some(t=>t.allocation_truck_id===l.id&&t.on_road),next=db.lines.find(n=>n.id===l.moved_to_line&&n.status==='active'&&n.date<before);
  if(!road&&next||!road&&!state&&db.trips.some(t=>t.allocation_truck_id===l.id&&t.trips>0))continue;
  if(!road&&(state==='available')||!road&&shunting&&(!state||db.lines.some(n=>n.truck_id===l.truck_id&&n.date>l.date&&n.date<=before)))continue;
  if(!by.has(l.truck_id))by.set(l.truck_id,[]);by.get(l.truck_id).push({l,state,h,road});
 }
 return [...by.values()].map(rs=>{rs.sort((a,b)=>b.l.date.localeCompare(a.l.date));const {l,state,h}=rs[0],j=db.jobs.find(x=>x.id===l.job_id);
  return {line_id:l.id,truck_id:l.truck_id,plate:plate(l.truck_id),date:l.date,since:rs.at(-1).l.date,lines:rs.length,state,state_at:h?.reported_at,remarks:h?.remarks||'',on_road:rs.some(r=>r.road),continues_on:l.moved_to_line||null,plan:{...j,driver_id:l.driver_id,trailer_id:l.trailer_id,file_state:l.job_file_state},customer:j.ethos_customer_name,consignee:j.ethos_consignee,from_place:PLACES.find(x=>x.id===j.from_place_id)?.name,to_place:PLACES.find(x=>x.id===j.to_place_id)?.name,job_file:l.job_file,driver:db.drivers.find(x=>x.id===l.driver_id)?.full_name,planned:db.lines.some(x=>x.truck_id===l.truck_id&&x.date===before)}}).sort((a,b)=>a.since.localeCompare(b.since));
}
db.places||=N('p',['Berth 7/8','Berth 13','Main yard','Nairobi depot','Kampala']).map((x,i)=>({...x,active:true,sites:[['4'],[],['5'],[],[]][i]}));
db.cargo||=[['g1','Fertilizer','bags'],['g2','Containers','containers'],['g3','Steel coils','coils']].map(([id,name,default_unit_type])=>({id,name,default_unit_type,active:true}));
db.types||=[['j1','Container shunting',true],['j2','Bulk shunting',true],['j3','Transport / Delivery',false]].map(([id,name,is_shunting])=>({id,name,is_shunting,active:true}));
const PLACES=db.places,BASES=[{id:'mombasa',name:'Mombasa',has_shifts:true},{id:'nairobi',name:'Nairobi',has_shifts:false},{id:'naivasha',name:'Naivasha',has_shifts:false}];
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
// ---- Daily management report, same shape as ct_daily_report ----
const kmIn=(d,s,id)=>{const n=Number(id.slice(1));return n===14?null:n===8?null:Math.round((6+n*3.7+K(d,s)%7)*10)/10};
function daily(b,d){
 const shifts=(b==='mombasa'?['1st','2nd','3rd']:['Day']).map(s=>{const at=(x,t)=>Date.parse(x+'T'+t+':00+03:00'),[a,z]={'1st':[at(d,'06:00'),at(d,'15:30')],'2nd':[at(d,'15:30'),at(d,'23:00')],'3rd':[at(d,'23:00'),at(day(d,1),'06:00')],Day:[at(d,'00:00'),at(day(d,1),'00:00')]}[s],c=db.shifts.find(x=>x.date===d&&x.base_id===b&&x.shift===s);
  return {shift:s,started:Date.now()>=a,ended:Date.now()>=z,closed_at:c?.closed_at||null,closed_by_name:c?.closed_by_name||null,...(db.reopened?.[d+b+s]||{})}});
 const mine=db.trips.filter(t=>t.date===d&&t.base_id===b),info=t=>{const l=line(t.allocation_truck_id),j=db.jobs.find(x=>x.id===l?.job_id),sec=t.activity_kind==='secondary';return {customer:sec?t.activity_customer_name:j?.ethos_customer_name||'Unassigned',consignee:(sec?t.activity_ethos_consignee:j?.ethos_consignee)||'—',job_file:sec?t.activity_job_file:l?.job_file}};
 const work=mine.filter(t=>t.trips>0&&!t.on_road).map(t=>({id:t.id,shift:t.shift,truck_id:t.truck_id,plate:plate(t.truck_id),kind:t.activity_kind||'primary',trips:t.trips,units:t.units,unit_type:t.unit_type,weight_t:t.weight_t,container_no:t.container_no,slip:t.truck_id==='t6'?'GATE 1206':t.dn_or_gate_pass||null,...info(t),delivery_note:t.truck_id==='t6'?'SAMPLE-DN-1206':null}));
 const rows=shifts.filter(s=>s.started).flatMap(s=>expected(b,d,s.shift).map(e=>{
  const own=mine.filter(t=>t.shift===s.shift&&t.truck_id===e.truck_id),done=own.filter(t=>t.trips>0&&!t.on_road),h=db.handovers.find(x=>x.date===d&&x.base_id===b&&x.shift===s.shift&&x.truck_id===e.truck_id),t=db.trucks.find(x=>x.id===e.truck_id);
  const sum=(a,f)=>a.reduce((n,x)=>n+(f(x)||0),0),answer=done.length?'trips':own.some(x=>x.on_road)?'road':own.length?'nil':h?'status':'missing';
  const x={shift:s.shift,ended:s.ended,truck_id:t.id,plate:t.plate,driver:db.drivers.find(q=>q.id===e.allocation?.driver_id)?.full_name||null,customer:e.job?.ethos_customer_name||null,consignee:e.job?.ethos_consignee||null,trips:sum(done,q=>q.trips),containers:done.some(q=>q.unit_type==='containers')?sum(done,q=>q.unit_type==='containers'?q.units:0):null,nil_reason:answer==='nil'?own[0].nil_reason:null,customers:[...new Set(done.map(q=>info(q).customer))].join(', '),state:h?.state||null,remarks:h?.remarks||'',answer,tracker:!!t.wialon_unit_id,km:kmIn(d,s.shift,t.id)};
  return {...x,key:[answer,x.trips,x.containers,answer==='nil'?x.nil_reason:answer==='status'?x.state:'',x.customers].join('|')}})).sort((a,b2)=>K(d,a.shift)-K(d,b2.shift)||a.plate.localeCompare(b2.plate));
 const total=(a,f)=>a.reduce((n,x)=>n+(f(x)||0),0),n=f=>rows.filter(f).length,g=new Map();
 for(const w of work){const k=[w.customer,w.consignee,w.kind].join('|'),x=g.get(k)||{customer:w.customer,consignee:w.consignee,kind:w.kind,trips:0,containers:null,set:new Set()};x.trips+=w.trips;x.set.add(w.truck_id);if(w.unit_type==='containers')x.containers=(x.containers||0)+(w.units||0);g.set(k,x)}
 const open=unfinished(b,d),cargo=u=>total(work,w=>w.unit_type===u?w.units:0);
 return {base_id:b,date:d,generated_at:iso(Date.now()),rows,work,unfinished:open,clients:[...g.values()].map(({set,...x})=>({...x,trucks:set.size})).sort((a,b2)=>b2.trips-a.trips),
  shifts:shifts.map(s=>({...s,expected:n(r=>r.shift===s.shift),missing:n(r=>r.shift===s.shift&&r.answer==='missing'),trips:total(work.filter(w=>w.shift===s.shift),w=>w.trips),containers:total(work.filter(w=>w.shift===s.shift),w=>w.unit_type==='containers'?w.units:0)})),
  totals:{trips:total(work,w=>w.trips),main_trips:total(work,w=>w.kind==='primary'?w.trips:0),side_trips:total(work,w=>w.kind==='secondary'?w.trips:0),closed_trips:total(work,w=>shifts.find(s=>s.shift===w.shift)?.closed_at?w.trips:0),matched_trips:total(work,w=>w.delivery_note?w.trips:0),trucks:new Set(work.map(w=>w.truck_id)).size,containers:cargo('containers'),coils:cargo('coils'),bags:cargo('bags'),tonnes:total(work,w=>w.weight_t),
   expected:rows.length,answered:n(r=>r.answer!=='missing'),missing:n(r=>r.answer==='missing'&&r.ended),waiting:n(r=>r.answer==='missing'&&!r.ended),missing_moved:n(r=>r.answer==='missing'&&r.ended&&r.km>=2),nil:n(r=>r.answer==='nil'),road:n(r=>r.answer==='road'),unfinished:open.length},
  fingerprint:JSON.stringify(rows.map(r=>[r.shift,r.truck_id,r.key]))};
}
const short=r=>r?{answer:r.answer,trips:r.trips,containers:r.containers,nil_reason:r.nil_reason,state:r.state,customers:r.customers}:null;
function changed(was,now){const id=r=>r.shift+r.truck_id,a=new Map(was.rows.map(r=>[id(r),r])),b=new Map(now.rows.map(r=>[id(r),r]));
 return [...new Set([...a.keys(),...b.keys()])].filter(k=>a.get(k)?.key!==b.get(k)?.key).map(k=>{const x=b.get(k)||a.get(k),s=now.shifts.find(q=>q.shift===x.shift);return {shift:x.shift,plate:x.plate,was:short(a.get(k)),now:short(b.get(k)),reopened_by:s?.reopened_by_name,reopen_reason:s?.reopen_reason}})}
const signedOf=(b,d)=>db.reports.filter(r=>r.base_id===b&&r.date===d).sort((x,y)=>y.version-x.version);
const blockersOf=r=>!r.rows.length?['No truck was allocated or reported on this day.']:r.shifts.some(s=>!s.ended)?['The day has not ended yet.']:r.shifts.some(s=>s.expected&&!s.closed_at)?['Close first: '+r.shifts.filter(s=>s.expected&&!s.closed_at).map(s=>s.shift==='Day'?'the whole-day report':s.shift+' shift').join(', ')+'.']:[];
if(fresh){ // The day before yesterday is signed, with one correction on record.
 const d=day(opDate,-2);db.reopened={[d+'mombasa1st']:{reopened_by_name:'Joseph (sample)',reopen_reason:'Weighbridge slip found'}};
 const v2=daily('mombasa',d),v1=structuredClone(v2),r=v1.rows.find(x=>x.answer==='trips'),w=v1.work.find(x=>x.shift===r.shift&&x.truck_id===r.truck_id),c=v1.clients.find(x=>x.customer===w.customer),signed=(h,x)=>({id:uid(),base_id:'mombasa',date:d,signed_by_name:'Joseph (sample)',signed_at:iso(Date.parse(day(d,1)+'T'+h+':00+03:00')),...x});
 for(const x of [r,w,c,v1.totals,v1.shifts.find(s=>s.shift===r.shift)])x.trips--;v1.totals.main_trips--;v1.totals.closed_trips--;r.key+='*';
 db.reports.push(signed('08:20',{version:1,report:v1,changes:[],note:'',reason:null}),signed('11:05',{version:2,report:v2,changes:changed(v1,v2),note:'',reason:'One trip was missed on the first count'}));
}
function workspace(q){
 const date=q.get('date')||today,base=q.get('base')||'mombasa',prev=day(date,-1),own=x=>x.date===date&&x.base_id===base,shifts=base==='mombasa'?['1st','2nd','3rd']:[];
 const live=l=>l.filter(x=>x.active);
 return {trucks:live(db.trucks),drivers:live(db.drivers),trailers:live(db.trailers),customers:db.customers,consignees:db.consignees,files:db.files,clients:live(CLIENTS),places:live(PLACES),placeSites:db.places.flatMap(x=>x.sites.map(g=>({place_id:x.id,wialon_geofence_id:g}))),types:db.types.filter(x=>x.active),
  cargo:db.cargo.filter(x=>x.active),statuses:STATUSES,
  jobs:db.jobs.filter(j=>[date,prev].includes(j.date)),lines:db.lines.filter(l=>[date,prev].includes(l.date)&&l.status==='active'),shifts:db.shifts.filter(own),trips:db.trips.filter(own),road:db.trips.filter(t=>t.on_road&&t.base_id===base).map(t=>({...t,plate:plate(t.truck_id),trips:t.road_trips})),arrived:[],daily:db.trucks.slice(0,12).map((t,i)=>({truck_id:t.id,km:18+i*7})),
  locations:date===today?positions().map(x=>({...x,place:x.speed?'Port Reitz Road':'Main yard'})):[],saves:db.saves.filter(own),workSummary:summary(base,date),
  handover:{current:db.handovers.filter(own),carry:shifts.flatMap(s=>carry(base,date,s).map(h=>({...h,target_shift:s}))),expected:shifts.flatMap(s=>expected(base,date,s))},
  continuity:{open_work:unfinished(base,date),side_work:db.side.filter(w=>w.base_id===base&&(w.state==='open'||w.finished_date>=date)).map(w=>({...w,plate:plate(w.truck_id)})),receipts:db.receipts.filter(own)},
  base,bases:BASES,allBases:BASES,date,prev,today,jobFilesAuthorized:true,viewer:me,mustChangePassword:false,
  capabilities:{assign:p('job_control')||p('allocation.edit'),master:p('master_data'),allocate:p('allocation.edit'),enter:p('shift.enter')&&date<=today,close:p('shift.close')&&date<=today,reopen:p('shift.reopen')&&date<=today,finish:p('shift.enter')||p('allocation.edit'),staff:p('users'),dashboard:p('dashboard'),view:true,anyDate:true}};
}
const positions=()=>db.trucks.map((t,i)=>({truck_id:t.id,at:iso(now0-(i%7===6?3*H:120000)),lat:i<12?-4.04+i*.006:-1.3-i*.02,lon:i<12?39.62+(i%4)*.012:36.86+i*.012,speed:i===14?47:i===16?0:[38,0,0,52,0,24,0,0,61,0,0,45][i%12],place:'Mombasa Road'}));
// Sample tracking desk, same shape as ct_tracking_desk.
db.sites||=[['1','Coastline Traders warehouse','customer',-4.05,39.66,'C1'],['2','Highland Steel yard','customer',-4.02,39.6,'C2'],['3','Lakeside Cement store','customer',-1.3,36.8,''],['4','Sample port gate','loading',-4.044,39.63,''],['5','Sample main yard','yard',-4.03,39.65,''],['6','Berth 13 loading area','other',-4.046,39.635,''],['7','Kampala depot gate','other',.31,32.58,'']].map(([wialon_id,name,site_type,lat,lon,client])=>({wialon_id,name,site_type,shape:'circle',lat,lon,radius_m:300,client,hours:null}));
if(!db.cases){
 const old=(n,kind,ago,km,stopped,place='Main yard')=>({id:uid(),truck:'t'+n,base:n>15?'nairobi':'mombasa',started:iso(now0-ago*H),observed:iso(now0-60000),stopped:stopped?iso(now0-stopped*H):null,km,location:place,allocation:null,file:null,finding:kind,stage:km>=5?3:2});
 db.moves=[old(15,'No allocation at departure',.6,7.4),old(16,'No allocation at departure',.4,3.1,0,'Nairobi depot'),old(17,'No allocation at departure',5,2.6,4.6,'Nairobi depot')];
 db.cases=[...db.moves.map(m=>[m.truck,'No allocation at departure',m.location+' · '+m.km+' km',m.stage,m.id]),['t9','Speeding','92 km/h near Mariakani',2],['t6','Customer delay','Highland Steel yard · 4 h free',2]].map(([truck,kind,detail,priority,move_id])=>({id:uid(),truck,base:'mombasa',kind,detail,priority,move_id:move_id||null,opened:iso(now0-H/2),updated:iso(now0-H/2),due:iso(now0+H/2),owner_name:null,closed:null,history:''}));
}
db.clients||=[{id:'C1',name:'Coastline Traders',free_hours:3,ethos:['e1']},{id:'C2',name:'Highland Steel',free_hours:4,ethos:['e2']},{id:'C3',name:'Lakeside Cement',free_hours:6,ethos:[]}].map(c=>({...c,active:true}));
const CLIENTS=db.clients,ETHOS=[['e1','COASTLINE TRADERS LTD'],['e2','HIGHLAND STEEL CO'],['e3','LAKESIDE CEMENT LTD'],['e4','SAVANNA MILLERS']].map(([id,name])=>({id,name}));
function desk(visits){
 const admin=p('users'),work=p('job_control')||p('shift.reopen')||admin;
 return {admin,work,approve:p('shift.reopen')||admin,policy:{detect:.5,alert:2,escalate:5,management:10,speed:80,road_min:30,port_min:240,border_min:240,dispatch_min:60},permits:null,pending:[],cases:db.cases,moves:db.moves,
  clients:admin?CLIENTS.map(c=>({id:c.id,name:c.name,stop:'exit'})):null,
  visits:visits.map(v=>{const g=db.sites.find(x=>x.wialon_id===v.geofence_id),c=CLIENTS.find(x=>x.id===g.client);return {id:v.id,truck:v.truck_id,base:'mombasa',site:g.wialon_id,place:g.name,client:c?.id||null,customer:c?.name||null,free_hours:c?g.hours??c.free_hours:null,warning:null,stop_rule:'exit',arrived:v.arrived_at,evidence:'Wialon arrival',last_inside:iso(now0-60000),departed:null}})};
}
async function snapshot(){
 const {liveNormalize}=await import('./engine.mjs'),start=day(today,-6);
 const live=db.lines.filter(l=>l.status==='active'),visits=[[2,3.5],[5,7.2],[7,1.1]].map(([i,h],n)=>({id:'v'+n,truck_id:db.trucks[i].id,geofence_id:n===1?'2':'1',geofence_name:n===1?'Highland Steel yard':'Coastline Traders warehouse',site_type:'customer',arrived_at:iso(now0-h*H),left_at:null,hours:h,ongoing:true}));
 const at=positions();for(const v of visits){const x=at.find(q=>q.truck_id===v.truck_id);x.speed=0;x.at=iso(now0-60000);x.lat=v.geofence_id==='1'?-4.05:-4.02;x.lon=v.geofence_id==='1'?39.66:39.6}
 const raw={trucks:db.trucks,drivers:db.drivers,clients:CLIENTS,places:PLACES,statuses:STATUSES,
  geofences:db.sites.map(({client,hours,...g})=>g),desk:desk(visits),
  clientGeofences:db.sites.filter(g=>g.client).map(g=>({client_id:g.client,wialon_geofence_id:g.wialon_id,free_hours:g.hours})),positions:at,jobs:db.jobs.map(j=>({...j,client_id:j.ethos_customer})),allocations:live,visits,stops:[],
  gpsTrips:db.trucks.slice(0,12).flatMap((t,i)=>[1,2,3].map(n=>({truck_id:t.id,started_at:iso(now0-n*5*H-i*600000),ended_at:iso(now0-n*5*H-i*600000+H),km:n===3?1.2:9+i}))),
  gpsSync:{at:iso(now0-90000),ok:true,mode:'positions'},ethosSync:{at:iso(now0-600000),ok:true},steps:[],shiftLines:db.trips,notes:[],erpTrips:[['ET-S-1041','t15','SO-MSA-2026-01203',1.2],['ET-S-1040','t1','SO-MSA-2026-01204',6],['ET-S-1032','t8','SO-MSA-2026-01201',40]].map(([name,truck_id,so_name,h])=>({name,truck_id,so_name,docstatus:1,status:'Submitted',dn_name:null,departure_time:iso(now0-h*H),plate:plate(truck_id),source_system:'ethos-apft'})),
  links:db.lines.filter(l=>l.job_file).slice(-20).filter(l=>['t1','t15'].includes(l.truck_id)&&l.date===opDate).map(l=>({kind:'trip',ethos_name:l.truck_id==='t1'?'ET-S-1040':'ET-S-1041',line_id:l.id,truck_id:l.truck_id,state:'confirmed'})),orders:db.files.map(f=>({name:f.name,docstatus:1,status:'To Deliver',customer:f.customerId,customer_name:f.customerName,consignee:f.consignee,job_location:f.location})),handovers:carry('mombasa',opDate,shiftNow).map(h=>({line:h.allocation_truck_id,truck:h.truck_id,base:h.base_id,state:h.state,label:{on_road:'On the way',loading:'Loading',waiting_fuel:'Waiting for fuel',waiting_job:'Waiting for main job',breakdown:'Breakdown / workshop'}[h.state]||h.state,reportedAt:h.reported_at})),
  openWork:unfinished('mombasa',opDate).map(w=>({line:w.line_id,since:w.since})),ethosAllowed:p('dashboard'),startDay:start};
 return liveNormalize(raw,Date.now());
}
const fail=message=>{throw Error(message)};
const shut=(truck,note)=>{let n=0;for(const c of db.cases)if(c.truck===truck&&c.move_id&&!c.closed){Object.assign(c,{closed:iso(Date.now()),owner_name:c.owner_name||me,detail:note});n++}return n};
const rpcs={
 ct_save_allocation({p:x}){
  const was=db.saves.find(s=>s.date===x.date&&s.base_id===x.base_id&&s.slot===x.slot);
  if((was?.saved_at||'')!==(x.seen||''))return {ok:false,changed:true,by:'Sample colleague',at:was.saved_at,seen:was.saved_at,trucks:db.lines.filter(l=>l.date===x.date&&l.base_id===x.base_id&&l.slot===x.slot).length};
  for(const j of x.jobs){
   const old=db.jobs.find(q=>q.id===j.id);
   if(j.removed){db.jobs=db.jobs.filter(q=>q!==old);db.lines=db.lines.filter(l=>l.job_id!==j.id);continue}
   const {trucks,...f}=j,job=old||{id:uid(),created_at:iso(Date.now())};Object.assign(job,{...f,id:job.id,date:x.date,base_id:x.base_id,slot:x.slot,ethos_customer_name:db.customers.find(c=>c.id===f.ethos_customer)?.name||null});if(!old)db.jobs.push(job);
   const keepIds=trucks.map(t=>t.id).filter(Boolean);db.lines=db.lines.filter(l=>l.job_id!==job.id||keepIds.includes(l.id));
   for(const {file_choice:c,status_id,...t} of trucks){const l=db.lines.find(q=>q.id===t.id)||{id:uid(),finished_at:null},isNew=!t.id;Object.assign(l,{...t,id:l.id,truck_status_id:status_id,job_id:job.id,date:x.date,base_id:x.base_id,slot:x.slot,status:'active',job_file:c.startsWith('__')?null:c,job_file_state:c==='__NO_FILE__'?'none_yet':c==='__NOT_SURE__'?'not_sure':null});if(isNew)db.lines.push(l)}
  }
  for(const [t,from] of Object.entries(x.continues||{})){const o=db.lines.find(l=>l.id===from),n=db.lines.find(l=>l.truck_id===t&&l.date===x.date&&l.base_id===x.base_id&&l.slot===x.slot);if(o&&n)o.moved_to_line=n.id}
  db.saves=db.saves.filter(s=>!(s.date===x.date&&s.base_id===x.base_id&&s.slot===x.slot));db.saves.push({date:x.date,base_id:x.base_id,slot:x.slot,saved_at:iso(Date.now()),saved_by_name:me});return {ok:true};
 },
 ct_save_truck_report({p:x}){
  const same=t=>t.date===x.date&&t.base_id===x.base_id&&t.shift===x.shift&&t.truck_id===x.truck_id;
  const was=db.handovers.find(same),mine=db.trips.filter(same),known=Object.keys(x.seen.lines);
  if((was?.reported_at||null)!==x.seen.at||known.length!==mine.length||mine.some(t=>!known.includes(t.id)))return {ok:false,changed:true,message:'This truck was saved by someone else while you were working on it.',by:'Sample colleague',at:was?.reported_at||iso(Date.now()),state:was?.state,trips:mine.reduce((n,t)=>n+Number(t.trips),0),on_road:0,seen:{at:was?.reported_at||null,lines:Object.fromEntries(mine.map(t=>[t.id,iso(Date.now())]))}};
  if(x.handover_state==='available'&&db.side.some(w=>w.truck_id===x.truck_id&&w.state==='open'))fail('Secondary work is still open. Finish or cancel it before making the truck available');
  const a=expected(x.base_id,x.date,x.shift).find(e=>e.truck_id===x.truck_id)?.allocation_truck_id||null;
  db.trips=db.trips.filter(t=>!same(t));
  for(const l of x.lines)db.trips.push({...l,id:l.id||uid(),updated_at:iso(Date.now()),date:x.date,base_id:x.base_id,shift:x.shift,truck_id:x.truck_id,allocation_truck_id:a,activity_customer_name:db.customers.find(c=>c.id===l.activity_ethos_customer)?.name||null,activity_job_file:l.activity_job_file?.startsWith('__')?null:l.activity_job_file,activity_file_state:l.activity_job_file==='__NO_FILE__'?'none_yet':'not_sure',road_trips:l.trips,...(l.on_road?{trips:0,started_date:x.date,started_shift:x.shift}:{})});
  if(x.handover_state){db.handovers=db.handovers.filter(h=>!same(h));db.handovers.push({date:x.date,base_id:x.base_id,shift:x.shift,truck_id:x.truck_id,allocation_truck_id:a,state:x.handover_state,remarks:x.handover_remarks||'',reported_at:iso(Date.now())})}
  return {ok:true};
 },
 ct_close_shift_v3({p_date:d,p_base:b,p_shift:s}){const miss=expected(b,d,s).filter(e=>!db.handovers.some(h=>h.date===d&&h.shift===s&&h.truck_id===e.truck_id));if(miss.length)fail('Save handover status for: '+miss.map(e=>plate(e.truck_id)).join(', '));db.shifts=db.shifts.filter(x=>!(x.date===d&&x.shift===s));db.shifts.push({date:d,base_id:b,shift:s,closed_at:iso(Date.now()),closed_by_name:me});return {ok:true}},
 reopen_shift({p_date:d,p_base:b,p_shift:s,p_reason:why}){(db.reopened||={})[d+b+s]={reopened_by_name:me,reopen_reason:why};db.shifts=db.shifts.filter(x=>!(x.date===d&&x.shift===s));return {ok:true}},
 ct_override_handover({p_base:b,p_date:d,p_shift:s,p_note:n}){
  if(!['supervisor','admin'].includes(ROLE)||!n?.trim())fail('Supervisor and reason required');
  db.receipts.push({date:d,base_id:b,shift:s,items:carry(b,d,s),note:n,confirmed_at:iso(Date.now()),confirmed_by_name:me,supervisor_override:true});return {ok:true}
 },
 ct_confirm_handover({p_base:b,p_date:d,p_shift:s,p_note:n}){db.receipts.push({date:d,base_id:b,shift:s,items:carry(b,d,s).map(h=>({truck_id:h.truck_id,plate:plate(h.truck_id),state:h.state})),note:n,confirmed_at:iso(Date.now()),confirmed_by_name:me});return {ok:true}},
 ct_finish_work({p:x}){if(db.side.some(w=>w.truck_id===x.truck_id&&w.state==='open'))fail('Finish or cancel the open secondary work first');for(const l of db.lines)if(l.truck_id===x.truck_id&&l.date<x.before&&!l.finished_at)l.finished_at=iso(Date.now());return {ok:true}},
 ct_side_work_start({p:x}){const {job_file:f,date,shift,...r}=x;db.side.push({...r,id:uid(),allocation_truck_id:expected(x.base_id,date,shift).find(e=>e.truck_id===x.truck_id)?.allocation_truck_id||null,started_date:date,started_shift:shift,customer_name:db.customers.find(c=>c.id===x.ethos_customer)?.name||null,job_file:f.startsWith('__')?null:f,file_state:f==='__NO_FILE__'?'none_yet':'linked',state:'open'});return {ok:true}},
 ct_side_work_finish({p:x}){const w=db.side.find(q=>q.id===x.id);Object.assign(w,{state:x.outcome,finished_date:x.date,finished_shift:x.shift});if(x.outcome==='done')db.trips.push({id:uid(),updated_at:iso(Date.now()),date:x.date,base_id:w.base_id,shift:x.shift,truck_id:w.truck_id,allocation_truck_id:w.allocation_truck_id,trips:Number(x.trips),units:null,unit_type:null,container_no:'',dn_or_gate_pass:'',weight_t:null,remarks:x.note||w.remarks||'',nil_reason:null,on_road:false,arrived_at:null,activity_kind:'secondary',activity_ethos_customer:w.ethos_customer,activity_customer_name:w.customer_name,activity_ethos_consignee:w.ethos_consignee,activity_job_file:w.job_file,activity_file_state:w.file_state,activity_route:w.route});return {ok:true}},
 ct_staff_list:()=>db.staff,
 ct_storage_status:()=>({bytes:60817408,limit:524288000,percent:12,warn:false,last_at:null,last_by:null,due:true,old:[{name:'backup_20261224',bytes:9363456,saved:null},{name:'backup_20261224_evening',bytes:9420800,saved:null}]}),
 ct_staff_save({p:{temporary_password:t,...x}}){const u=db.staff.find(q=>q.id===x.id);Object.assign(u,x,{ready:true,must_change_password:u.must_change_password||!!t});return {ok:true}},
 ct_password_changed:()=>null,
 ct_customer_place({p:x}){const g=db.sites.find(q=>q.wialon_id===x.site);if(g.site_type!==x.seen.kind||g.client!==x.seen.client||g.hours!==x.seen.hours)fail('This place was changed by someone else. Refresh the page and try again');Object.assign(g,{site_type:x.kind,client:x.client,hours:x.hours===''?null:Number(x.hours)});return {ok:true,changed:true}},
 ct_track_action({p:x}){const c=db.cases.find(q=>q.id===x.id);if(c){Object.assign(c,{updated:iso(Date.now()),owner_name:c.owner_name||me,detail:x.note||c.detail,due:x.due||c.due});if(x.op==='ack')c.acknowledged=iso(Date.now());if(x.op==='close')c.closed=iso(Date.now())}return null},
 ct_file_signals:()=>({}),
 ct_master_data(){const seen=x=>({...x,seen:x.seen||'1'}),edit=p('master_data');return {edit,trucks:db.trucks.map(t=>seen({...t,name:t.plate})),drivers:db.drivers.map(d=>seen({...d,name:d.full_name})),trailers:db.trailers.map(t=>seen({...t,name:t.plate})),clients:db.clients.map(c=>seen({...c,ethos:c.ethos.map(e=>ETHOS.find(x=>x.id===e))})),ethos_names:edit?ETHOS.filter(e=>!db.clients.some(c=>c.ethos.includes(e.id))):null,places:db.places.map(seen),sites:db.sites.map(g=>({id:g.wialon_id,name:g.name,type:g.site_type})),cargo:db.cargo.map(c=>seen({...c,unit:c.default_unit_type})),types:db.types.map(t=>seen({...t,shunting:t.is_shunting}))}},
 ct_master_save({p:x}){
  const {kind}=x,list={truck:db.trucks,driver:db.drivers,trailer:db.trailers,client:db.clients,place:db.places,cargo:db.cargo,type:db.types}[kind],label={truck:'plate',trailer:'plate',driver:'full_name'}[kind]||'name',same=v=>String(v).replace(/[^a-z0-9]/gi,'').toLowerCase(),old=list.find(r=>r.id===x.id);
  const dup=list.find(r=>r!==old&&same(r[label])===same(x.name));if(dup)fail(x.name+' already exists'+(dup.active?'':'. It is marked not active; edit that record to use it again'));
  if(kind==='truck'){const d=db.trucks.find(t=>t!==old&&t.active&&x.usual_driver_id&&t.usual_driver_id===x.usual_driver_id);if(d)fail('This driver is already the usual driver of '+d.plate+'. Change that truck first')}
  const rec=old||{id:uid()};Object.assign(rec,{[label]:x.name,active:x.active,seen:uid()},kind==='truck'?{base_id:x.base_id,usual_driver_id:x.usual_driver_id||null,usual_trailer_id:x.usual_trailer_id||null,wialon_unit_id:x.wialon_unit_id||null,type:x.type,ownership:x.ownership}:kind==='driver'?{phone:x.phone,base_id:x.base_id}:kind==='client'?{free_hours:Number(x.free_hours),ethos:x.ethos}:kind==='place'?{sites:x.sites}:kind==='cargo'?{default_unit_type:x.unit||null}:kind==='type'?{is_shunting:x.shunting}:{});
  if(kind==='place')for(const g of db.sites)if(x.sites.includes(g.wialon_id)&&g.site_type==='other')g.site_type=x.other_as||fail('Say if the new GPS site is a loading point or a customer');
  if(kind==='driver'&&!x.active)for(const t of db.trucks)if(t.usual_driver_id===rec.id)t.usual_driver_id=null;
  if(!old)list.push(rec);return {ok:true,id:rec.id}},
 ct_assign_job({p:x}){
  const f=db.files.find(q=>q.name===x.file)||fail('Choose an open Ethos job file'),t=db.trucks.find(q=>q.id===x.truck),b=x.base||t.base_id,has=db.lines.find(l=>l.truck_id===t.id&&l.date===opDate&&l.status==='active');
  if(has?.job_file)fail('This truck is already allocated to '+has.job_file);
  const busy=x.driver&&db.lines.find(l=>l.driver_id===x.driver&&l.date===opDate&&l.truck_id!==t.id);if(busy)return {ok:false,errors:[{message:'This driver is already on '+plate(busy.truck_id)+' today.'}]};
  let l=has;const slot=b==='mombasa'?slotFor(b,opDate,shiftNow):'day';
  if(l)Object.assign(l,{job_file:f.name,job_file_state:null});
  else{const id=uid();db.jobs.push({id,date:opDate,base_id:b,slot,job_type_id:'j3',client_id:null,ethos_customer:f.customerId,ethos_customer_name:f.customerName,ethos_consignee:f.consigneeId,vessel:'',cargo_type_id:null,from_place_id:x.from||null,to_place_id:x.to||null,status_id:'s1',note:'',tracking_by:me,tracking_at:iso(Date.now()),created_at:iso(Date.now())});
   l={id:uid(),job_id:id,date:opDate,base_id:b,slot,truck_id:t.id,driver_id:x.driver||null,trailer_id:null,remarks:'',status:'active',truck_status_id:null,job_file:f.name,job_file_state:null,finished_at:null};db.lines.push(l)}
  db.saves=db.saves.filter(s=>!(s.date===opDate&&s.base_id===b&&s.slot===slot));db.saves.push({date:opDate,base_id:b,slot,saved_at:iso(Date.now()),saved_by_name:me});
  return {ok:true,date:opDate,slot,line:l.id,cases:shut(t.id,x.note)}},
 ct_truck_cases({p:x}){for(const c of db.cases)if(x.ids.includes(c.id))Object.assign(c,x.op==='checked'?{closed:iso(Date.now()),owner_name:me,detail:x.note}:{owner_name:'Supervisor',department:'Operations',handed:true,priority:3,escalated:iso(Date.now()),detail:x.note,due:iso(Date.now()+H/2)});return {ok:true,cases:x.ids.length}},
 ct_approve_movement:({p:x})=>({ok:true,cases:shut(x.truck,x.purpose+' · '+x.note)}),
 ct_tracking_report:()=>({daily:{Departures:12,'Customer visits':3},customers:[['Highland Steel',1,4,7.2,0.3,3.2]]}),
 ct_daily_report({p_base:b,p_date:d}){const live=daily(b,d),versions=signedOf(b,d);return {live,versions,changes:versions.length?changed(versions[0].report,live):[],blockers:blockersOf(live),can_sign:p('shift.reopen')}},
 ct_daily_overview:({p_date:d})=>BASES.map(b=>{const r=daily(b.id,d),v=signedOf(b.id,d)[0];return {base_id:b.id,name:b.name,totals:r.totals,blockers:blockersOf(r),signed:v?{version:v.version,by:v.signed_by_name,at:v.signed_at,trips:v.report.totals.trips}:null,changed:!!v&&v.report.fingerprint!==r.fingerprint}}),
 ct_sign_daily_report({p:x}){const r=daily(x.base_id,x.date),last=signedOf(x.base_id,x.date)[0],stop=blockersOf(r);if(r.fingerprint!==x.fingerprint)fail('The figures changed since you opened this report. Reload and check them again');if(stop.length)fail(stop[0]);
  db.reports.push({id:uid(),base_id:x.base_id,date:x.date,version:(last?.version||0)+1,report:r,changes:last?changed(last.report,r):[],note:x.note||'',reason:last?x.reason:null,signed_by_name:me,signed_at:iso(Date.now())});return {ok:true,version:(last?.version||0)+1}},
};
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
window.previewCalls=[];
window.fetch=async(url,options={})=>{
 const u=new URL(url,location.href),name=u.pathname.split('/').at(-1);
 if(u.pathname.endsWith('/api/dispatch')){const {levelsOf}=await import('./access.mjs');return reply(structuredClone({...workspace(u.searchParams),pages:levelsOf(perms)}))}
 if(u.pathname.endsWith('/api/snapshot'))return reply(await snapshot());
 const body=options.body?JSON.parse(options.body):{};window.previewCalls.push([name,body]);
 if(name==='staff-accounts'){
  if(body.action==='create'){const email=body.email.trim().toLowerCase();if(db.staff.some(s=>s.email===email))return reply({error:'This email already has an account.'},409);const id=uid();db.staff.push({id,email,full_name:'',permissions:[],pages:null,bases:[],all_bases:false,active:false,must_change_password:false,ready:false});store();return reply({id,password:'Sample-Only-0000'})}
  db.staff.find(s=>s.id===body.id).must_change_password=true;store();return reply({id:body.id,password:'Sample-Only-0000'});
 }
 if(rpcs[name])try{const out=rpcs[name](body);store();return reply(structuredClone(out))}catch(e){return reply({message:e.message},400)}
 return reply({message:'Not part of this preview.'},404);
};
liveSession={token:'preview',refresh:'preview',userId:'preview-'+ROLE,expiresAt:Date.now()+DAYMS,since:Date.now()};
document.addEventListener('DOMContentLoaded',()=>{
 // No sign-in form in the preview: nobody should type a real password here.
 const form=document.getElementById('loginForm');form.style.setProperty('display','none','important');
 document.querySelectorAll('#loginForm input').forEach(x=>{x.disabled=true});
 form.insertAdjacentHTML('afterend','<button class="primary" type="button" data-restart>Open the preview again</button>');
});
document.addEventListener('click',e=>{
 if(e.target.closest('[data-restart]')){location.reload();return}
 const off=e.target.closest('[data-action="backup"],[data-action="export"],[data-action="print"],[data-action^="export"],#changePassword');
 if(off){e.preventDefault();e.stopImmediatePropagation();const text='This button works on the real site. It is switched off in the preview.',n=document.getElementById('notice');n.textContent=text;n.hidden=false;return}
},true);
})();
