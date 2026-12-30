import {waiting} from './control.mjs';
import {statementCols} from './desk.mjs';
import {cardsHtml} from './alert-cards.mjs';
// Trucks now: live map, customer delays, jobs and trips, alerts, and the truck panel.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const when=v=>v?new Date(v).toLocaleString('en-GB',{timeZone:'Africa/Nairobi',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}):'—';
export const lasts=h=>h==null?'Not known':h<1?Math.round(h*60)+' min':Math.floor(Math.round(h*60)/60)+' h '+Math.round(h*60)%60+' min';
const badge=(t,c='')=>'<span class="badge '+c+'">'+esc(t)+'</span>';
const button=(id,label,cls='',extra='')=>'<button type="button" data-action="'+id+'" class="'+cls+'" '+extra+'>'+esc(label)+'</button>';
// Plain words, colour and filter group for each position status.
export const STATES={Moving:['Moving','#177245','moving','good'],'At customer':['At customer','#b45309','customer','warn'],'At yard':['In the yard','#176bba','yard',''],'At site':['At a loading place or border','#176bba','yard',''],Idle:['Stopped for over an hour','#5d7184','stopped',''],Stationary:['Stopped','#5d7184','stopped',''],'Unknown motion':['Stopped','#5d7184','stopped',''],
 Parked:['Last seen stopped · GPS quiet','#7c8fa1','parked',''],'GPS stale':['No recent position','#a12d2d','silent','warn'],Offline:['No signal for a day or more','#a12d2d','silent','warn'],'No GPS fix':['Tracker has sent nothing','#a12d2d','silent','warn'],'No tracker link':['No tracker','#7a7a7a','none','']};
export const GROUPS={moving:'Moving',customer:'At customer',yard:'Yard or loading',stopped:'Stopped',parked:'Parked',silent:'No signal',none:'No tracker'};
// A tracker reports rarely while the engine is off, so a truck last seen standing is parked, not lost.
export const state=t=>t.status==='GPS stale'&&!t.lastMoving?STATES.Parked:STATES[t.status]||[t.status,'#5d7184','stopped',''];
export const fileText=r=>file(r);
const EVIDENCE={'Corroborated evidence':['Delivered · note and trip in Ethos','good'],'Operational + note evidence':['Delivered · note in Ethos','good'],'Operational progress · review ERP':['Offloaded · no Ethos note found','warn'],'ERP link · operational progress unverified':['Ethos note found · not yet offloaded',''],'Awaiting evidence':['Not delivered yet','']};
export const freshState=()=>({q:'',group:'',tab:'',limit:60});
export const late=t=>(t.atCustomer??(t.status==='At customer'))&&t.dwell!=null&&t.sla!=null&&waiting(t)==='Exceeded';
const has=(q,...v)=>!q||v.join(' ').toLowerCase().replace(/\s+/g,'').includes(q.toLowerCase().replace(/\s+/g,''));
const jobOf=(s,t)=>s.jobs.find(j=>j.id===t.jobId);
const route=j=>j?[j.origin,j.destination].filter(x=>x&&x!=='Unknown').join(' → '):'';
/** Columns: label, plain value (also for the CSV), optional screen version. A null screen version is CSV only. */
const table=(cols,rows,st,empty)=>{
 const shown=cols.filter(c=>c[2]!==null),part=rows.slice(0,st.limit);
 return rows.length?'<div class="tablewrap"><table><thead><tr>'+shown.map(c=>'<th>'+esc(c[0])+'</th>').join('')+'</tr></thead><tbody>'+part.map(r=>'<tr>'+shown.map(c=>'<td>'+(c[2]?c[2](r):esc(c[1](r)??''))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'+(rows.length>part.length?'<div class="actions">'+button('track-more','Show more ('+(rows.length-part.length)+' left)')+'</div>':''):'<div class="empty">'+esc(empty)+'</div>';
};
const tabs=(list,now)=>'<div class="tabs" role="group">'+list.map(([v,l])=>'<button type="button" data-action="track-tab" data-value="'+v+'" aria-pressed="'+(v===now)+'">'+esc(l)+'</button>').join('')+'</div>';
const search=(st,hint)=>'<input type="search" id="trackSearch" class="register-search" value="'+esc(st.q)+'" placeholder="'+esc(hint)+'" aria-label="'+esc(hint)+'">';
const bar=(st,hint)=>'<div class="toolbar">'+search(st,hint)+'<div>'+button('export','Download list')+'</div></div>';

const dayText=d=>new Date(d+'T00:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',day:'2-digit',month:'short'});
// Without a job file the record only has its internal number, which means nothing to staff.
const file=r=>!r||/^[0-9a-f]{8}$/.test(r)?'No job file':r;
const who=d=>!d||d==='Unassigned'?'No driver':d;
const FLEET=[['Truck',t=>t.registration],['Status',t=>state(t)[0],t=>badge(state(t)[0],late(t)?'warn':state(t)[3])],['Where',t=>t.location],['Driver',t=>who(t.driver)],['Job',t=>t.job?.customer||'',t=>t.job?esc(t.job.customer)+'<small> '+esc(route(t.job))+'</small>':'<small>No job</small>'],['Speed km/h',t=>t.speed,null],['Position from',t=>when(t.updatedAt)]];
const WAIT=[['Truck',t=>t.registration],['Customer',t=>t.customer],['Place',t=>t.location],['Arrived',t=>when(t.arrival)],['Activity',t=>t.visit?.activity||'Check'],['Elapsed',t=>lasts(t.dwell)],['Position',t=>waiting(t)+(t.sla!=null&&t.dwell!=null&&waiting(t)!=='Stopped'?' · '+lasts(Math.abs(t.dwell-t.sla))+(late(t)?' over':' remaining'):'')],['Last heard',t=>when(t.updatedAt)],['Evidence',t=>[t.visit?.evidence,t.fixState].filter(Boolean).join(' · ')],['Free time',t=>t.sla==null?'Not set':t.sla+' h'],['Late by',t=>late(t)?lasts(t.dwell-t.sla):'',t=>late(t)?badge(lasts(t.dwell-t.sla),'warn'):t.sla==null||t.dwell==null?'<small>Not known</small>':badge(waiting(t),waiting(t)==='Approaching'?'warn':'good')],['Driver',t=>who(t.driver)],['Job file',t=>t.job?file(t.job.reference):'',null]];
const VISIT=[['Truck',e=>e.truckPlate],['Type',e=>e.type],['Place',e=>e.geofence],['Customer',e=>e.customer==='Unmapped'?'':e.customer],['Time',e=>when(e.at)]];
const CUSTOMER=[['Customer',c=>c.name],['Trucks there now',c=>c.at],['Late now',c=>c.late],['Jobs in 7 days',c=>c.jobs],['Finished',c=>c.done]];
const jobCols=s=>[['Truck',j=>j.truckPlate],['Date',j=>j.date,j=>'<span class="nowrap">'+dayText(j.date)+'</span>'],['Customer',j=>j.customer],['Consignee',j=>j.consignee,null],['Route',j=>route(j)||'—'],['Driver',j=>who(j.driver)],['Job file',j=>file(j.reference)],['Status',j=>[j.status,j.handover,j.reviewLines?j.reviewLines+' open lines · review':''].filter(Boolean).join(' · '),j=>badge(j.status)+(j.reviewLines?' '+badge(j.reviewLines+' open lines · review','warn'):'')+(j.handover?' '+badge(j.handover):'')+(j.openSince?' '+badge('Unfinished since '+j.openSince,'warn'):'')],['Trips',j=>j.reportedTrips],...(s.ethosAllowed?[['Delivery',j=>EVIDENCE[j.status2]?.[0]||'',j=>badge(...(EVIDENCE[j.status2]||['—']))]]:[])];
const MOVES=[['Truck',t=>t.truckPlate],['Left',t=>when(t.start)],['Arrived',t=>when(t.end)],['Km',t=>t.distance==null?'':Math.round(t.distance*10)/10],['Customer',t=>t.customer==='Unassigned'?'':t.customer],['Job file',t=>t.jobReference?file(t.jobReference):'']];
const LINK={'Confirmed allocation link':'Linked to a job','No allocation link':'Not linked','Confirmed link conflict · review':'Does not match, check'};
const ERP=[['Truck',t=>t.truckPlate],['Left',t=>when(t.start)],['Customer',t=>t.customer==='Unmapped'?'':t.customer],['Going to',t=>t.destination==='Not recorded'?'':t.destination],['Delivery note',t=>t.deliveryNote],['Note status',t=>t.noteStatus],['Job',t=>LINK[t.linkState]||'Possible match, check'],['Ethos trip',t=>t.id,null]];
// Only a trip of the last day can still go on the running allocation.
const ADD=s=>['Allocation','',t=>t.linkState==='No allocation link'&&t.truck&&t.job&&Date.parse(s.generatedAt)-Date.parse(t.start)<86400000?'<button type="button" class="primary" data-action="assign-job" data-truck="'+esc(t.truck)+'" data-file="'+esc(t.job)+'">Add to allocation</button>':'—'];
const TRACKER=[['Truck',t=>t.registration],['Tracker',t=>state(t)[0],t=>badge(['silent','none'].includes(state(t)[2])?state(t)[0]:'Working',['silent','none'].includes(state(t)[2])?'warn':'good')],['Last position',t=>when(t.updatedAt)],['Last place',t=>t.location]];
const PLACE=[['Customer place',g=>g.name],['Customer',g=>g.customer==='Unverified'?'':g.customer],['Free time',g=>g.sla==null?'Not set':g.sla+' h'],['To do',g=>g.mapping!=='Mapped'?'Link to a customer':g.sla==null?'Set the free time':'',g=>g.mapping!=='Mapped'?badge('Link to a customer','warn'):g.sla==null?badge('Set the free time','warn'):badge('Complete','good')]];
const EDIT=['Edit','',g=>button('place-edit','Edit','','data-place="'+esc(g.id)+'"')];
const KM=[['Truck',r=>r.plate],['GPS trips',r=>r.trips],['Km',r=>Math.round(r.km)],['Jobs',r=>r.jobs],['Reported trips',r=>r.reported]];

/** One alert per kind of problem, with its trucks inside, so nothing is repeated line by line. */
export function alerts(s){
 const T=s.trucks,out=[],add=(kind,title,todo,rows)=>{if(rows.length)out.push({kind,title,todo,rows})},row=(t,detail)=>({truck:t.id,plate:t.registration,detail});
 add('act','Waiting too long at a customer','Call the customer or the driver.',T.filter(late).sort((a,b)=>b.dwell-b.sla-(a.dwell-a.sla)).map(t=>row(t,t.customer+' · '+lasts(t.dwell)+' there, '+t.sla+' h free')));
 add('act','Last seen moving, then silent','Call the driver and check the tracker.',T.filter(t=>t.lastMoving).map(t=>row(t,'Last position '+when(t.updatedAt)+' · '+t.location)));
 add('act','Two jobs at the same time','Finish or correct one of the jobs.',T.filter(t=>t.assignmentConflict).map(t=>row(t,t.conflictingJobs||'Two open jobs')));
 const covered=t=>s.desk?.moves?.some(m=>m.truck===t.id&&!m.stopped&&m.stage!=null);
 add('act','Movement discrepancies','Open the case for evidence and follow-up.',(s.desk?.cases||[]).filter(c=>c.move_id&&!c.closed&&c.episode).map(c=>row(T.find(t=>t.id===c.truck)||{id:c.truck},c.kind+' · '+(c.owner_name||'Unassigned'))));
 add('act','Movement on earlier work','Confirm dispatch instructions before releasing this movement.',T.filter(t=>t.status==='Moving'&&t.continuing&&!covered(t)&&!t.jobId&&!t.assignmentConflict).map(t=>row(t,t.location)));
 add('act','Moving without a job','Add the truck to the allocation, or ask the driver.',T.filter(t=>t.status==='Moving'&&!t.continuing&&!covered(t)&&!t.jobId&&!t.assignmentConflict).map(t=>row(t,t.location+' · '+Math.round(t.speed)+' km/h')));
 const withoutFile=T.filter(t=>!covered(t)&&t.status==='Moving'&&t.jobId&&!jobOf(s,t)?.file);
 const approved=t=>(s.desk?.cases||[]).find(c=>c.kind==='Temporary job'&&c.allocation===t.jobId&&!c.closed&&Date.parse(c.file_due)>Date.parse(s.generatedAt));
 add('act','Moving without a job file','Verify Ethos or request manager approval and a deadline.',withoutFile.filter(t=>!approved(t)).map(t=>row(t,jobOf(s,t)?.fileState==='none_yet'?'No file created':'File pending')));
 add('info','Approved pending file','Check before the deadline.',withoutFile.filter(approved).map(t=>row(t,'Due '+when(approved(t).file_due))));
 add('act','Free time nearly used','Confirm expected release. Check the queue and last position.',T.filter(t=>t.atCustomer&&t.sla>0&&t.dwell!=null&&waiting(t)==='Approaching'&&t.dwell<t.sla&&!((t.visit?.stop_rule==='offload'&&t.visit.offload)||(t.visit?.stop_rule==='paperwork'&&t.visit.paperwork))).map(t=>row(t,(t.sla-t.dwell<=1?'URGENT · ':'')+t.customer+' · '+lasts(t.sla-t.dwell)+' left')));
 add('act','Check quiet tracker on active work','Confirm position with dispatch.',T.filter(t=>t.status==='GPS stale'&&!t.lastMoving&&(t.jobId||t.atCustomer)).map(t=>row(t,'Last heard '+when(t.updatedAt))));
 add('act','Route deviation','Check the route and driver response.',(s.desk?.cases||[]).filter(c=>c.route_alert&&!c.closed).map(c=>({truck:c.truck,plate:T.find(t=>t.id===c.truck)?.registration,detail:c.destination})));
 add('act','Follow-up overdue','Open the case, confirm the position and escalate.',(s.desk?.cases||[]).filter(c=>!c.closed&&[c.due,c.file_due,c.eta].some(v=>v&&Date.parse(v)<=Date.parse(s.generatedAt))).map(c=>({truck:c.truck,plate:T.find(t=>t.id===c.truck)?.registration,detail:c.kind+' · '+(c.owner_name||'Unassigned')})));
 add('act','Stopped for 12 hours or more on a job','Ask the driver for the reason.',T.filter(t=>t.status==='Idle'&&t.dwell>=12&&t.jobId).map(t=>row(t,t.location+' · '+lasts(t.dwell))));
 if(s.ethosAllowed&&s.ethosFresh)add('act','Offloaded today, no Ethos delivery note','Ask for the delivery note to be entered in Ethos.',s.evidence.filter(j=>j.status==='Operational progress · review ERP'&&j.date===s.generatedAt.slice(0,10)).map(j=>({truck:j.truck,plate:j.truckPlate,detail:j.customer+' · '+file(j.reference)})));
 add('info','No signal for a day or more','Check the tracker at the next stop.',T.filter(t=>['Offline','No GPS fix'].includes(t.status)&&!t.lastMoving).map(t=>row(t,t.updatedAt?'Last position '+when(t.updatedAt)+' · '+t.location:'The tracker has sent nothing')));
 add('info','No tracker','Fit a tracker, or send its number to the administrator.',T.filter(t=>t.status==='No tracker link').map(t=>row(t,'Position not known')));
 add('info','Customer free time not set','Without it the system cannot say when a truck is late.',T.filter(t=>(t.atCustomer??(t.status==='At customer'))&&t.sla==null).map(t=>row(t,t.location)));
 return out;
}
function view(page,s,st){
 const q=st.q;
 if(page==='map'){const all=s.trucks.map(t=>({...t,job:jobOf(s,t)}));return {all,cols:FLEET,rows:all.filter(t=>(!st.group||state(t)[2]===st.group)&&has(q,t.registration,t.driver,t.location,t.job?.customer)).sort((a,b)=>Object.keys(GROUPS).indexOf(state(a)[2])-Object.keys(GROUPS).indexOf(state(b)[2])||a.registration.localeCompare(b.registration))}}
 if(page==='delays'){
  const at=s.trucks.filter(t=>(t.atCustomer??(t.status==='At customer'))).map(t=>({...t,location:t.visit?.place||t.location,job:jobOf(s,t)}));
  if(st.tab==='statement')return {cols:statementCols,rows:(s.desk?.visits||[]).map(v=>({...v,plate:s.trucks.find(t=>t.id===v.truck)?.registration})).filter(v=>has(q,v.plate,v.place,v.customer))};
  if(st.tab==='visits')return {cols:VISIT,rows:s.events.filter(e=>has(q,e.truckPlate,e.geofence,e.customer)).sort((a,b)=>b.at.localeCompare(a.at))};
  if(st.tab==='customers'){const m=new Map(),of=n=>{if(!m.has(n))m.set(n,{name:n,at:0,late:0,jobs:0,done:0});return m.get(n)};for(const t of at){of(t.customer).at++;if(late(t))of(t.customer).late++}for(const j of s.jobs){of(j.customer).jobs++;if(j.recordedOffloaded)of(j.customer).done++}return {cols:CUSTOMER,rows:[...m.values()].filter(c=>has(q,c.name)).sort((a,b)=>b.late-a.late||b.at-a.at||b.jobs-a.jobs)}}
  return {cols:WAIT,rows:at.filter(t=>has(q,t.registration,t.customer,t.location,t.driver)).sort((a,b)=>(b.dwell??-1)-(a.dwell??-1)),at};
 }
 if(page==='jobs'){
  if(st.tab==='review'&&s.reviewAllowed){
   const rows=(s.review?.rows||[]).filter(r=>(st.group==='All'||(st.group==='Resolved'?['Documented','Non-delivery','Shunt logged'].includes(r.decision):
    ['Open','Escalated'].includes(r.decision)&&(!st.group||r.kind===st.group)))&&has(q,r.plate,r.route,r.evidence,r.kind,r.reason,r.issue,r.decision));
   return {rows,cols:[['Review',r=>r.kind],['Truck',r=>r.plate],['Date',r=>r.date],['Route or party',r=>r.route],['Check',r=>r.issue],['Evidence',r=>r.evidence],['Decision',r=>r.decision],['Reason',r=>r.reason],['',null,r=>button('trip-decide','Review','','data-ref="'+esc(r.ref)+'"')]]};
  }
  if(st.tab==='gps')return {cols:MOVES,rows:s.trips.filter(t=>t.movementClass!=='Short GPS movement'&&has(q,t.truckPlate,t.customer,t.jobReference))};
  if(st.tab==='ethos')return {cols:s.canAssign?[...ERP,ADD(s)]:ERP,rows:s.erpTrips.filter(t=>has(q,t.truckPlate,t.customer,t.deliveryNote,t.destination))};
  const ev=new Map(s.evidence.map(e=>[e.id,e.status]));
  return {cols:jobCols(s),rows:s.jobs.map(j=>({...j,status2:ev.get(j.id)})).filter(j=>has(q,j.truckPlate,j.customer,j.consignee,j.driver,j.reference,j.destination,j.origin)).sort((a,b)=>b.date.localeCompare(a.date)||a.truckPlate.localeCompare(b.truckPlate))};
 }
 if(page==='alerts'&&['moves','cases'].includes(st.tab)){
  const cols=st.tab==='moves'?[['Truck',r=>r.plate],['Start',r=>when(r.started)],['Observed',r=>when(r.observed)],['Allocation',r=>r.allocation?'Matched':'Review'],['File at start',r=>r.file||'—'],['Finding',r=>r.finding],['Km',r=>r.km==null?'—':Number(r.km).toFixed(2)],['Stage',r=>['Checking','Detected','Tracking','Supervisor','Management'][r.stage]||'Earlier record'],['Location',r=>r.location]]:
  [['Truck',r=>r.plate],['Issue',r=>r.kind],['Owner',r=>r.owner_name],['Opened',r=>when(r.opened)],['Due',r=>when(r.due)],['File deadline',r=>when(r.file_due)],['Manager',r=>r.manager],['Closed',r=>when(r.closed)],['History',r=>r.history]];
  return {cols,rows:(s.desk?.[st.tab]||[]).map(v=>({...v,plate:s.trucks.find(t=>t.id===v.truck)?.registration})).filter(v=>has(q,v.plate,v.kind,v.owner_name,v.file,v.finding))};
 }
 if(page==='alerts')return {cols:[['Alert',r=>r.title],['Truck',r=>r.plate],['Detail',r=>r.detail],['What to do',r=>r.todo]],rows:alerts(s).flatMap(a=>a.rows.map(r=>({...r,title:a.title,todo:a.todo})))};
 if(page==='trackers')return {cols:TRACKER,rows:s.trucks.filter(t=>has(q,t.registration)).sort((a,b)=>(['silent','none'].includes(state(b)[2])-['silent','none'].includes(state(a)[2]))||a.registration.localeCompare(b.registration))};
 if(page==='places')return {cols:s.desk?.admin?[...PLACE,EDIT]:PLACE,rows:s.qualityGeofences.filter(g=>has(q,g.name,g.customer)).sort((a,b)=>(a.sla!=null)-(b.sla!=null)||a.name.localeCompare(b.name))};
 return {cols:KM,rows:s.trucks.map(t=>{const g=s.trips.filter(x=>x.truck===t.id&&x.movementClass!=='Short GPS movement'),j=s.jobs.filter(x=>x.truck===t.id);return {plate:t.registration,trips:g.length,km:g.reduce((n,x)=>n+(x.distance||0),0),jobs:j.length,reported:j.reduce((n,x)=>n+x.reportedTrips,0)}}).filter(r=>r.trips||r.jobs).sort((a,b)=>b.km-a.km)};
}
export function trackingRows(page,s,st){const v=view(page,s,st);return {headers:v.cols.filter(c=>c[1]).map(c=>c[0]),rows:v.rows.map(r=>v.cols.filter(c=>c[1]).map(c=>c[1](r)??''))}}
export const mapPoints=(s,st)=>view('map',s,st).rows.filter(t=>t.lat!=null&&t.lon!=null&&state(t)[2]!=='none');
/** One small line; a warning only when the positions really stopped. */
export function freshLine(s,error,now=Date.now()){
 const at=s.gpsSync?.at,old=!at||!s.gpsSync.ok||now-Date.parse(at)>20*60000;
 return old||error?'<div class="notice error">'+(old?'Truck positions stopped updating at '+esc(when(at))+'. What you see may be out of date.':'Could not refresh. Showing the positions from '+esc(when(s.generatedAt))+'.')+' '+button('track-refresh','Try again')+'</div>':'<p class="muted fresh">Positions updated '+esc(when(at))+' '+button('track-refresh','Refresh','link')+'</p>';
}
export function trackingHtml(page,s,st){
 const v=view(page,s,st),t=o=>table(v.cols,v.rows,st,o);
 if(page==='map'){
  const count=g=>v.all.filter(x=>state(x)[2]===g).length;
  return '<div class="chips"><button type="button" data-action="track-group" data-value="" aria-pressed="'+!st.group+'">All <b>'+v.all.length+'</b></button>'+Object.entries(GROUPS).map(([k,l])=>'<button type="button" data-action="track-group" data-value="'+k+'" aria-pressed="'+(st.group===k)+'"><i style="background:'+Object.values(STATES).find(x=>x[2]===k)[1]+'"></i>'+l+' <b>'+count(k)+'</b></button>').join('')+'</div><div id="map" class="map" aria-label="Map of trucks"></div>'+bar(st,'Search truck, driver, place or customer')+t('No truck matches.');
 }
 if(page==='delays'){
  const now=view('delays',s,{...st,tab:'',q:''}).rows;
  return tabs([['','At customers now ('+now.length+')'],['statement','Visit statements · 90 days'],['visits','Arrivals and departures'],['customers','By customer']],st.tab)+(st.tab?'':'<div class="metrics"><div class="metric"><small>At customers now</small><strong>'+now.length+'</strong></div><div class="metric"><small>Late</small><strong>'+now.filter(late).length+'</strong></div><div class="metric"><small>Free time not set</small><strong>'+now.filter(x=>x.sla==null).length+'</strong></div></div>')+bar(st,'Search truck, customer or place')+t(st.tab?'Nothing in the last 7 days.':'No truck is at a customer now.');
 }
 if(page==='jobs'&&st.tab==='review'&&s.reviewAllowed){
  const r=s.review,top=tabs([['','Jobs'],['gps','GPS trips'],['ethos','Ethos trips'],['review','Trip review']],st.tab);
  if(!r||r.error)return top+'<div class="empty">'+esc(r?.error||'Checking trips…')+(r?.error?button('review-refresh','Retry'):'')+'</div>';
  const active=r.rows.filter(x=>['Open','Escalated'].includes(x.decision));
  const groups=['',...new Set(active.map(x=>x.kind)),'Resolved','All'];
  const choices=groups.map(g=>'<button type="button" data-action="track-group" data-value="'+esc(g)+'" aria-pressed="'+(g===st.group)+'">'+esc(g||'Open')+' '+(g==='All'?r.rows.length:g==='Resolved'?r.rows.length-active.length:g?active.filter(x=>x.kind===g).length:active.length)+'</button>').join('');
  return top+'<div class="toolbar"><b>Trip review · '+esc(when(r.generated))+' EAT</b>'+button('review-refresh','Refresh review')+'</div>'+
   (r.stale||r.gpsStale?'<p class="notice error">'+(r.stale?'Ethos update overdue or failed. ':'')+(r.gpsStale?'GPS history overdue. ':'')+'Check sync before investigating gaps.</p>':'')+
   (r.pendingInvoices||r.pendingTrips?'<p class="notice todo">Some invoice or trip details are pending. Verify links in Ethos.</p>':'')+
   '<p class="muted">Last 30 days plus earlier audit leads. GPS and plate matches are clues. Check the gate pass or delivery receipt before posting. Decisions only update this list.</p><div class="tabs">'+choices+'</div>'+bar(st,'Search plate, job file, destination or note')+t('No matching reviews. Try All or clear the search.');
 }
 if(page==='jobs')return (st.tab?'':'<p class="muted">'+new Set(v.rows.map(j=>j.truck)).size+' distinct trucks · '+v.rows.length+' allocation lines · '+new Set(v.rows.filter(j=>j.reviewLines).map(j=>j.truck)).size+' trucks with multiple open lines to review</p>')+tabs([['','Jobs'],['gps','GPS trips'],...(s.ethosAllowed?[['ethos','Ethos trips']]:[]),...(s.reviewAllowed?[['review','Trip review']]:[])],st.tab)+'<p class="muted">The last 7 days'+(st.tab?'':', and older jobs that are still unfinished')+'.</p>'+bar(st,'Search truck, customer, driver or job file')+t('Nothing found.');
 if(page==='alerts'){
  const menu=tabs([['','Now'],['moves','Departures · 7 days'],['cases','Case history']],st.tab);
  if(st.tab)return menu+bar(st,'Find a truck, file or officer')+t('No matching records.');
  const info=alerts(s).filter(a=>a.kind==='info').map(a=>'<details class="alarm info"><summary><b>'+esc(a.title)+'</b>'+badge(a.rows.length+(a.rows.length===1?' truck':' trucks'))+'</summary><p class="muted">'+esc(a.todo)+'</p><ul>'+a.rows.map(r=>'<li><button type="button" class="plate" data-action="truck" data-truck="'+esc(r.truck)+'">'+esc(r.plate)+'</button> <span>'+esc(r.detail)+'</span></li>').join('')+'</ul></details>').join('');
  return menu+bar(st,'Search truck or driver')+cardsHtml(s,{group:st.group,q:st.q,limit:st.limit>60?st.limit:20,phone:s.driverOf})+(info?'<h2>Trackers and settings</h2>'+info:'');
 }
 if(page==='km')return t('No GPS trips in the last 7 days.');
 return (page==='places'&&s.desk?.admin?'<div class="notice">Press <b>Edit</b> to choose whose place it is and the free hours. Late trucks are found only at places marked Complete. '+button('place-add','Add a customer place')+'</div>':'')+bar(st,page==='places'?'Search place or customer':'Search truck')+t('Nothing found.');
}
/** Everything about one truck, opened by pressing its registration anywhere. */
export function truckHtml({truck,driver,trailer,base,date,today,open,snap,tracking,buttons}){
 const t=snap?.trucks.find(x=>x.id===truck.id),j=t&&jobOf(snap,t),line=(l,v)=>v?'<div><dt>'+esc(l)+'</dt><dd>'+v+'</dd></div>':'';
 const list=(title,rows)=>rows.length?'<h3>'+title+'</h3><ul class="history">'+rows.join('')+'</ul>':'';
 const ev=snap?.events.filter(e=>e.truck===truck.id).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,8)||[],mv=snap?.trips.filter(x=>x.truck===truck.id&&x.movementClass!=='Short GPS movement').slice(0,8)||[],js=snap?.jobs.filter(x=>x.truck===truck.id).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,8)||[];
 return '<div class="panelhead"><div><h2>'+esc(truck.plate)+'</h2>'+(t?badge(state(t)[0],late(t)?'warn':state(t)[3]):'')+'</div><button type="button" data-action="truck-close" aria-label="Close">Close</button></div><dl>'
 +(t?line('Where',esc(t.location)+(t.updatedAt?'<small> '+esc(when(t.updatedAt))+(t.speed>2?' · '+Math.round(t.speed)+' km/h':'')+'</small>':'')):tracking&&!snap?line('Where','Loading…'):'')
 +(t?.status==='At customer'?line('At customer',esc(t.customer+' · '+lasts(t.dwell))+(late(t)?' '+badge('Late by '+lasts(t.dwell-t.sla),'warn'):'')):'')
 +line('Driver',esc(driver))+line('Trailer',esc(trailer))+line('Base',esc(base))
 +line(date?'Job · '+date:'Job today',today.map(x=>esc(x)).join('<br>')||(!date&&j?esc([j.customer,route(j),file(j.reference)].filter(Boolean).join(' · ')):'None'))
 +(open?line('Unfinished job','Since '+esc(open)):'')+'</dl><div class="actions">'+buttons+'</div>'
 +list('Jobs, last 7 days',js.map(x=>'<li><b>'+dayText(x.date)+'</b> '+esc([x.customer,route(x),x.status].filter(Boolean).join(' · '))+(x.reportedTrips?' · '+x.reportedTrips+' trip(s)':'')+'</li>'))
 +list('Arrivals and departures',ev.map(e=>'<li><b>'+esc(when(e.at))+'</b> '+esc((e.type==='Arrival'?'Arrived at ':'Left ')+e.geofence)+'</li>'))
 +list('GPS trips',mv.map(x=>'<li><b>'+esc(when(x.start))+'</b> to '+esc(when(x.end))+(x.distance==null?'':' · '+Math.round(x.distance)+' km')+'</li>'));
}
