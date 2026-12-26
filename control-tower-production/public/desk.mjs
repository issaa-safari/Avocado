// Tracking operations. All input times are explicitly Nairobi time, including on overseas devices.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=t=>t?new Date(t).toLocaleString('en-GB',{timeZone:'Africa/Nairobi',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}):'—';
const button=(op,title,id='')=>'<button type="button" data-action="desk-'+op+'" data-id="'+esc(id)+'">'+esc(title)+'</button>';
const field=(id,label,type='text',options)=>({id,label,type,options,required:true});
const at=(id,label)=>field(id,label+' (EAT)','datetime-local');
const note=field('note','Reason, contact or evidence','textarea');
const choice=(id,label,items)=>field(id,label,'search',items);
const opt=(value,label)=>({value:String(value),label});
const plate=(s,id)=>s.trucks.find(t=>t.id===id)?.registration||'Unlisted truck';
export function visitHours(w,now=Date.now()){
 const end=w.stop_rule==='paperwork'?w.paperwork:w.stop_rule==='offload'?w.offload:w.departed;
 const hours=end||!w.departed?Math.max(0,((end?Date.parse(end):now)-Date.parse(w.arrived))/3600000):null;
 // Only offloading is charged (ct_30).
 const loading=(w.activity||w.auto_activity)==='Loading';
 return {hours,excess:hours==null||w.free_hours==null?null:loading?0:Math.max(0,hours-w.free_hours),end,
  deadline:w.free_hours==null?null:new Date(Date.parse(w.arrived)+3600000*w.free_hours).toISOString()};
}
export function deskHtml(kind,s){
 const d=s.desk||{},cases=d.cases||[],moves=d.moves||[],open=cases.filter(c=>!c.closed);
 if(kind==='delays'){
  const controls=(d.work?button('activity','Loading / offloading')+button('gate','Start verified queue')+button('visit','Record gate, offload or exit')+button('customer','Set visit customer'):'')+(d.admin?button('terms','Set customer hours'):'');
  return '<div class="toolbar"><h2>Customer time</h2><div>'+controls+'</div></div><p class="muted">Check estimated arrivals and quiet trackers with the driver. Excess time needs review before billing. '+s.qualityGeofences.filter(g=>g.mapping==='Unmapped'||g.sla==null).length+' sites need customer or hours.</p>';
 }
 if(kind!=='alerts')return '';
 const tools=(d.admin?button('policy','Alert settings'):'')+(d.approve?button('permit','Approve movement'):'')+(d.work?button('route','Watch a route'):'')+(d.approve?button('temporary','Approve pending file'):'');
 const cards=open.map(c=>{
  const m=moves.find(x=>x.id===c.move_id),due=Date.parse(c.due)<=Date.now(),over=c.file_due&&Date.parse(c.file_due)<=Date.now();
  const actions=d.work?'<div class="actions">'+(!c.acknowledged||c.handed?button('ack',c.handed?'Accept handover':'Acknowledge',c.id):'')+button('contact','Log driver contact',c.id)+button('escalate','Escalate',c.id)+button('take','Take / update',c.id)+button('handover','Hand over',c.id)+button('close','Resolve',c.id)+'</div>':'';
  return '<article class="job" id="case-'+esc(c.id)+'"><div class="jobhead"><b>'+esc(plate(s,c.truck))+' · '+esc((c.management_at?'Management · ':c.escalated?'Escalated · ':'')+c.kind)+'</b><span class="badge '+(due||over?'warn':'')+'">'+(over?'File overdue · ':due?'Overdue · ':'Next check · ')+fmt(c.due)+'</span></div><div class="jobbody">'+
    '<b>'+esc([c.owner_name||'Unassigned',c.department].filter(Boolean).join(' · '))+(c.handed?' · awaiting acceptance':'')+'</b> · '+esc(c.detail)+
    (m?'<p>'+fmt(m.started)+' · '+esc(m.location)+' · '+Number(m.km||0).toFixed(2)+' km'+' · '+esc(m.file||'No verified file at departure')+'</p>':'')+
    (c.manager?'<p>Approved by '+esc(c.manager)+' · File due '+fmt(c.file_due)+'</p>':'')+
    (c.destination?'<p>Expected at '+esc(c.destination)+(c.eta_risk?' · ETA at risk':'')+' by '+fmt(c.eta)+'</p>':'')+
    (c.history?'<details><summary>History</summary>'+esc(c.history)+'</details>':'')+actions+'</div></article>';
 }).join('');
 return '<div class="toolbar"><h2>Tracking follow-up</h2><div>'+tools+'</div></div>'+(d.permits?.length?'<details><summary>Movement approvals · 7 days</summary>'+d.permits.map(r=>'<p>'+esc([plate(s,r.truck),r.purpose,r.by,r.reason,fmt(r.starts)+' – '+fmt(r.expires)].join(' · '))+'</p>').join('')+'</details>':'')+'<details '+(open.length<=6?'open':'')+'><summary>'+open.length+' open · '+open.filter(c=>Date.parse(c.due)<=Date.now()||Date.parse(c.file_due)<=Date.now()).length+' overdue · '+open.filter(c=>!c.owner_name).length+' unassigned</summary>'+cards+'</details>';
}
export async function deskActionForm(op,d,s,ask){
 const db=s.desk||{},f=db.cases?.find(x=>x.id===d.id);
 const owner=field('owner','Responsible officer'),due=at('due','Next check');
 const job=choice('allocation','Allocation without a file',s.jobs.filter(j=>!j.file&&!j.finishedAt).map(j=>opt(j.id,j.truckPlate+' · '+j.date+' '+j.slot+' · '+j.customer)));
 const truck=choice('truck','Truck',s.trucks.map(t=>opt(t.id,t.registration)));
 const dept={id:'department',label:'Responsible department',type:'choice',options:['Tracking','Operations','Workshop','Management','Customer service'].map(v=>opt(v,v))};
 const forms={
  ack:['Acknowledge and take responsibility',[note]],
  contact:['Log driver contact',[dept,note]],escalate:['Send to management dashboard',[note]],
  permit:['Approve movement from now',[truck,field('purpose','Purpose','choice',['Workshop','Fuelling','Inspection','Yard movement','Repositioning'].map(v=>opt(v,v))),at('due','Valid until'),note]],
  activity:['Set visit activity',[choice('id','Visit',(db.visits||[]).map(v=>opt(v.id,plate(s,v.truck)+' · '+v.place+' · '+fmt(v.arrived)))),field('activity','Activity','choice',['Loading','Offloading','Both'].map(v=>opt(v,v))),note]],
  policy:['Fleet alert settings',[...Object.entries({detect:'Detect movement · km',alert:'Tracking alert · km',escalate:'Supervisor escalation · km',management:'Management alert · km',speed:'Speed limit · km/h',road_min:'Road stop · minutes',dispatch_min:'Dispatch delay · minutes',border_min:'Border delay · minutes',port_min:'Port delay · minutes'}).map(([id,label])=>({...field(id,label,'number'),step:'any',value:String(db.policy?.[id]??'')})),note]],
  temporary:['Approve a temporary customer job',[job,owner,at('due','File deadline'),note]],
  route:['Watch a route',[truck,field('destination','Destination'),at('due','Expected arrival'),{id:'path',label:'Optional route points, one latitude,longitude per line',type:'textarea'},{id:'radius',label:'Alert distance from route (km)',type:'number',value:'5'},note]],
  terms:['Customer agreement',[choice('site','Site',s.qualityGeofences.map(g=>opt(g.id,g.name+' · '+g.customer))),
   choice('client','Customer',(db.clients||[]).map(c=>opt(c.id,c.name+' · '+c.stop))),
   {...field('hours','Free hours for this site (0–240)','number'),step:'any'},{...field('warning','Warn after hours on site','number'),step:'any'},{...field('stop','Clock stops for this customer','choice',[opt('exit','Site exit'),opt('offload','Offload'),opt('paperwork','Paperwork release')]),value:'exit'},note]],
  customer:['Customer for this visit',[choice('id','Visit',(db.visits||[]).map(v=>opt(v.id,plate(s,v.truck)+' · '+v.place+' · '+fmt(v.arrived)+' · '+(v.customer||'Unmapped')))),
   choice('client','Customer',[opt('none','Not a customer stop'),...(db.clients||[]).map(c=>opt(c.id,c.name))]),note]],
  gate:['Start verified gate or outside queue',[truck,choice('site','Customer site',s.qualityGeofences.map(g=>opt(g.id,g.name))),at('at','Verified arrival'),note]],
  visit:['Record visit evidence',[choice('id','Visit',(db.visits||[]).map(v=>opt(v.id,plate(s,v.truck)+' · '+v.place+' · '+fmt(v.arrived)))),
   field('event','Event','choice',[opt('queue','Verified gate or outside queue'),opt('offload','Offload finished'),opt('paperwork','Paperwork released'),opt('exit','Confirmed exit')]),at('at','Actual event time'),note]],
  take:['Take responsibility',[due,note]],handover:['Hand over case',[owner,dept,due,note]],close:['Confirm resolution',[note]]
 };
 const [title,fields]=forms[op];
 const result=await ask({title,fields,ok:'Save',message:op==='visit'?'Visit evidence updates customer time. Confirm the delivery separately in Shift closing.':op==='customer'?'Use when the site serves several customers and the job does not show whose truck this is. The choice is kept for this truck, site and day.':''});
 if(!result)return;
 if(op==='customer'&&result.client==='none')result.client='';
 if(op==='temporary')result.truck=s.jobs.find(j=>j.id===result.allocation)?.truck;
 if(op==='route'&&result.path?.trim()){
  result.path=result.path.trim().split(/\n+/).map(l=>l.split(',').map(x=>x.trim()===''?NaN:Number(x)));
  if(result.path.length<2||result.path.length>50||result.path.some(p=>p.length!==2||!p.every(Number.isFinite)||Math.abs(p[0])>90||Math.abs(p[1])>180))throw Error('Enter 2 to 50 latitude,longitude pairs.');
 }else delete result.path;
 for(const k of ['at','due'])if(result[k])result[k]+=':00+03:00';
 return {id:d.id,seen:f?.updated,...result,op:result.event||op};
}
export const statementCols=[
 ['Truck',v=>v.plate],['Customer',v=>v.customer||'Unmapped'],['Job file',v=>v.job_file||''],['Matched by',v=>v.matched_by||''],['Site',v=>v.place],['Gate / queue',v=>fmt(v.arrived)],
 ['Activity',v=>v.activity||v.auto_activity||'Check'],['Warn h',v=>v.warning],['Entry GPS',v=>v.entry_fix?.join(' ')],['Exit GPS',v=>v.exit_fix?.join(' ')],['Source',v=>v.evidence],['Last inside',v=>fmt(v.last_inside)],['Offload',v=>fmt(v.offload)],['Papers',v=>fmt(v.paperwork)],
 ['Exit',v=>fmt(v.departed)],['Clock stop',v=>v.stop_rule],['Free h',v=>v.free_hours??'Unknown'],['Deadline',v=>fmt(visitHours(v).deadline)],
 ['Hours',v=>visitHours(v).hours?.toFixed(2)??'Check stop'],['Excess h',v=>visitHours(v).excess?.toFixed(2)??'Unknown'],['Evidence',v=>v.history||'Unconfirmed']
];
