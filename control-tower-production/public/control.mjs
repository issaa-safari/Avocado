import {matchingFiles,NO_FILE,PENDING_FILE} from './dispatch-model.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const words=v=>String(v||'').toLowerCase().replace(/fertilizer/g,'fertiliser').match(/[a-z0-9]+/g)?.map(w=>w.length>4?w.replace(/s$/,''):w)||[];
const plate=(s,k)=>s.trucks.find(t=>t.id===k)?.registration||'Unlisted';
const btn=(a,text,id='',extra='')=>'<button type="button" data-action="'+a+'" data-id="'+esc(id)+'" '+extra+'>'+esc(text)+'</button>';

const span=ms=>{const m=Math.max(0,Math.floor(ms/60000));return Math.floor(m/60)+'h '+m%60+'m'};
export function rankedFiles(j,data){
 const cargo=words(data.cargo?.find(c=>c.id===j.cargo_type_id)?.name);
 if(!cargo.length||cargo.join(' ')==='n a')return [];
 const places=(data.places||[]).filter(p=>[j.from_place_id,j.to_place_id].includes(p.id)).flatMap(p=>words(p.name)).filter(x=>x.length>3);
 const trucks=new Set(j.truck?[j.truck]:(j.trucks||[]).map(t=>t.truck_id).filter(Boolean));
 const list=j.ethos_customer||j.ethos_consignee||j.client_id?matchingFiles(j,data.files):data.files;
 return list.flatMap(file=>{
  const h=data.signals?.[file.name]||{},tokens=words([h.text,file.description,file.location].join(' '));
  const direct=cargo.every(x=>tokens.includes(x)),previous=(h.cargo||[]).some(x=>cargo.every(w=>words(x).includes(w)));
  const matches=(h.trucks||[]).filter(t=>trucks.has(t)).length;
  const invoiceTokens=words(h.invoiceText),invoice=cargo.every(x=>invoiceTokens.includes(x));
  if(!direct&&!previous&&!invoice)return [];
  const route=places.some(x=>tokens.includes(x)),invoices=h.invoices||[];
  const why=[invoice&&'Cargo in invoice reference',direct&&'Cargo in job or item description',previous&&'Same cargo previously assigned',route&&'Route matches',
   matches&&matches+' matching trucks',invoices.length&&invoices.length+' linked invoices · '+invoices.slice(0,2).join(', ')].filter(Boolean);
  return [{file,why,score:10*direct+8*invoice+6*previous+4*route+Math.min(5,matches)+Math.min(2,invoices.length)}];
 }).sort((a,b)=>b.score-a.score||b.file.name.localeCompare(a.file.name));
}
export function suggestions(j,data,officer=false){
 if(!j.cargo_type_id||!data.files?.length)return '';
 const ranked=rankedFiles(j,data);
 if(!ranked.length&&data.signals===null)return '<small>Invoice and truck history unavailable. Refresh to retry.</small>';
 if(!ranked.length)return '<small>No matching open file found for the selected cargo and customer.</small>';
 const enabled=!officer||j.ethos_customer||j.ethos_consignee;
 return '<section class="ct-suggest"><b>Suggested Ethos files</b>'+ranked.slice(0,4).map(({file:f,why})=>
  '<div><strong>'+esc([f.name,f.customerName,f.consignee].filter(Boolean).join(' · '))+'</strong><br>'+esc(f.description||f.location)+
  '<small>'+esc(why.join(' · '))+'</small>'+(enabled?btn(officer?'confirm-match':'draft-match',officer?'Review file':'Review for draft',j.key||j.id,'data-file="'+esc(f.name)+'"'):'Ask dispatch to confirm the customer first.')+'</div>').join('')+'</section>';
}
export function useInDraft(j,f){
 if(!j.ethos_customer&&!j.ethos_consignee){j.ethos_customer=f.customerId||'';j.ethos_customer_name=f.customerName||'';j.ethos_consignee=f.consigneeId||''}
 j.file=f.name;
 for(const t of j.trucks)if(!t.file||[NO_FILE,PENDING_FILE].includes(t.file))t.file=f.name;
}
export function pendingMatches(s,data){
 const pending=(s.desk?.pending||[]).filter(j=>j.base===data.base);
 if(!pending.length)return '';
 return '<details><summary>Review missing files · '+esc(data.base)+' · '+pending.length+'</summary>'+pending.map(j=>'<h3>'+esc(plate(s,j.truck)+' · '+j.date)+'</h3>'+suggestions(j,data,true)).join('')+'</details>';
}
export function waiting(t){
 const v=t.visit;
 if(v&&(v.stop_rule==='paperwork'?v.paperwork:v.stop_rule==='offload'?v.offload:v.departed))return 'Stopped';
 if(t.dwell==null||t.sla==null)return 'Check agreement';
 if(t.dwell>=t.sla)return 'Exceeded';
 return t.dwell>=(v?.warning??Math.max(t.sla-4,t.sla*.75))?'Approaching':'Within time';
}
export function movement(t,s){
 const job=s.jobs.find(j=>j.id===t.jobId),m=s.desk?.moves?.find(m=>m.truck===t.id&&!m.stopped);
 if(t.status!=='Moving'){
  if(['Offline','GPS stale','No GPS fix','No tracker link','Unknown motion'].includes(t.status))return t.status;
  if(t.atCustomer)return 'At customer';
  if(t.jobId&&s.desk?.moves?.some(x=>x.allocation===t.jobId&&x.stage>0))return 'Stopped on assignment';
  if(!t.jobId&&t.continuing)return 'Continuing work';
  return t.jobId?(job?.file?'Allocated but not dispatched':'Job file missing'):'Available / idle';
 }
 if(t.assignmentConflict)return 'Overlapping assignments';
 if(m?.expires&&Date.parse(m.expires)<=Date.parse(s.generatedAt))return 'Approval expired';
 if(m&&s.desk?.cases?.some(x=>x.move_id===m.id&&x.closed&&x.resolved_file))return 'Authorised after departure';
 if(m?.finding)return m.finding==='Covered'?'Authorised':m.finding==='No allocation at departure'?'Unauthorised movement':m.finding;
 return t.continuing&&!t.jobId?'Movement pending dispatch review':'Checking movement';
}
export function centre(s,filter='',limit=12,base=null,syncError=''){
 if(!s?.desk?.policy)return '';
 const d=s.desk,T=s.trucks,now=Date.parse(s.generatedAt),open=(d.cases||[]).filter(c=>!c.closed);
 const group=(...types)=>new Set(open.filter(x=>types.includes(x.kind)).map(x=>x.truck));
 const charge=t=>movement(t,s),offline=group('GPS offline'),road=group('Unexplained stop');
 const groups={
  'Fleet':T,'Moving':T.filter(t=>t.status==='Moving'),'At customers':T.filter(t=>t.atCustomer),
  'Borders':T.filter(t=>t.geofenceType==='border'),'Yards':T.filter(t=>t.geofenceType==='yard'),
  'Workshop':T.filter(t=>d.permits?.some(p=>p.truck===t.id&&p.purpose==='Workshop'&&Date.parse(p.expires)>now)),
  'Dispatch review':T.filter(t=>t.status==='Moving'&&['Movement pending dispatch review','Overlapping assignments'].includes(charge(t))),
  'Moving without allocation':T.filter(t=>t.status==='Moving'&&['Unauthorised movement','Allocation missing'].includes(charge(t))),
  'Moving without file':T.filter(t=>t.status==='Moving'&&['Unauthorised movement','Job file missing','File pending','No file created'].includes(charge(t))),
  'Time exceeded':T.filter(t=>t.atCustomer&&waiting(t)==='Exceeded'),
  'Approaching detention':T.filter(t=>t.atCustomer&&waiting(t)==='Approaching'),
  'Road stops':T.filter(t=>road.has(t.id)),'GPS offline':T.filter(t=>offline.has(t.id)),
  'Management':T.filter(t=>open.some(c=>c.truck===t.id&&c.management_at)),
  'Handover':T.filter(t=>open.some(c=>c.truck===t.id&&c.handed)),
  'Unassigned':T.filter(t=>open.some(c=>c.truck===t.id&&!c.owner_name)),
  'Follow-up due':T.filter(t=>open.some(c=>c.truck===t.id&&Date.parse(c.due)<=now))
 };
 const selected=Object.hasOwn(groups,filter)?groups[filter]:null;
 const grid=Object.entries(groups).map(([k,v],i)=>'<button type="button" data-action="ct-group" data-id="'+esc(k)+'" class="'+(i>=6&&v.length?'attention ':'')+'" aria-pressed="'+(k===filter)+'">'+esc(k)+'<b>'+v.length+'</b></button>').join('');
 const cases=open.filter(c=>(!selected||selected.some(t=>t.id===c.truck))&&(filter!=='Unassigned'||!c.owner_name)&&(filter!=='Handover'||c.handed)&&(filter!=='Management'||c.management_at)&&(filter!=='Follow-up due'||Date.parse(c.due)<=now))
  .sort((a,b)=>b.priority-a.priority||Date.parse(a.due)-Date.parse(b.due));
 const fleet=selected?'<h3>'+esc(filter)+' '+btn('ct-group','Clear')+'</h3><div class="ct-list">'+selected.map(t=>btn('truck',t.registration+' · '+charge(t),t.id,'data-truck="'+esc(t.id)+'"')).join('')+'</div>':'';
 const minutes=Math.floor((Date.now()-Date.parse(s.gpsSync?.at))/60000);
 const sync=syncError?'Refresh failed. Showing saved positions.':!s.gpsSync?.ok||!Number.isFinite(minutes)?'GPS sync unavailable':('GPS synced '+(minutes<=0?'just now':minutes+' min ago'));
 const duty=base&&Object.hasOwn(d.duty||{},base.id)?'<div class="toolbar"><b>'+esc(base.name)+' · '+esc(d.duty[base.id]||'No tracking officer on duty')+'</b>'+(!d.duty[base.id]&&d.work?btn('ct-duty','Take shift',base.id):'')+'</div>':'';
 return '<section class="ct-centre"><div class="toolbar"><h2>Tracking control centre</h2>'+btn('track-refresh','Refresh')+'</div>'+duty+'<p class="'+(syncError||!s.gpsSync?.ok||minutes>=6?'notice error':'muted')+'">'+esc(sync)+'</p><small>All accessible bases · '+esc(new Date(now).toLocaleTimeString('en-GB',{timeZone:'Africa/Nairobi'}))+' EAT · counts may overlap</small><div class="ct-grid">'+grid+'</div>'+fleet+
  '<h3>Actions · '+cases.length+' open</h3>'+cases.slice(0,limit).map(c=>{
    const level=['','Review','Urgent','Escalated','Management'][c.priority]||'Review';
    const issue=c.kind==='Customer delay'?(c.priority>=2?'Customer time exceeded':'Approaching detention'):c.kind==='Idle truck'?['','Idle 24h','Idle 48h','Idle 72h'][c.priority]||c.kind:c.route_alert?'Route deviation':c.eta&&Date.parse(c.eta)<now?'ETA overdue':c.eta_risk?'ETA at risk':c.kind;
    return '<div class="ct-row"><span class="badge '+(c.priority>=2?'warn':'')+'">'+level+'</span><strong>'+esc(plate(s,c.truck))+'</strong><span>'+esc(issue)+' · '+span(now-Date.parse(c.opened))+'</span><span>'+esc(c.owner_name||'Unassigned')+(c.handed?' · handover':'')+'</span>'+btn('ct-case','Investigate',c.id)+'</div>';
  }).join('')+(cases.length>limit?btn('ct-more','Show all '+cases.length):'')+'</section>';
}
export const reportOptions=[['control','Daily tracking'],['detention','Customer delays'],['officers','Officer performance']];
export function reportData(k,r){
 if(k==='control')return {headers:['Measure','Value'],rows:Object.entries(r.daily)};
 if(k==='detention')return {headers:['Customer','Visits','Average hours in day','Excess h','Truck-days','Missing terms'],rows:r.customers||[]};
 return {headers:['Last responsible officer','Cases','Avg ack min','Avg close min','Missed checks','Overdue escalations','Pending handover'],rows:r.officers||[]};
}
