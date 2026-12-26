// Alerts: one card per truck with everything wrong about it and the next step as buttons.
import {alerts,state,when} from './tracking.mjs';
import {caseActions,caseText} from './desk.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const badge=(t,c='')=>'<span class="badge '+c+'">'+esc(t)+'</span>';
const btn=(a,text,truck,cls='')=>'<button type="button" class="'+cls+'" data-action="'+a+'" data-truck="'+esc(truck)+'">'+esc(text)+'</button>';
// Findings that an allocation with a job file answers.
const NEEDS_JOB=['Unauthorised movement','No allocation at departure','Allocation missing','Job file missing','File pending','No file created','Approval expired'];
const PLAIN={'Unauthorised movement':'Left without a job','No allocation at departure':'Left without a job','Allocation missing':'Has a job in Ethos, but is not on the allocation','Job file missing':'On the allocation, but no job file','File pending':'Job file not confirmed','No file created':'Job file not created yet','Approval expired':'The approved time is over','GPS offline':'Tracker is silent','Unexplained stop':'Stopped on the road','Customer delay':'Waiting at a customer','Idle truck':'Standing without work'};
export const plainKind=k=>PLAIN[k]||k;
const OWN_FLOW=['Temporary job','Customer delay'];
// These list what the cases already say, so they would only repeat it.
const FROM_CASES=['Movement discrepancies','Route deviation','Follow-up overdue','Approved pending file'];
export function truckCards(s){
 const by=new Map(),card=id=>{if(!by.has(id)){const t=s.trucks.find(x=>x.id===id);by.set(id,{truck:id,t,plate:t?.registration||'Unlisted truck',cases:[],live:[]})}return by.get(id)};
 for(const c of s.desk?.cases||[])if(!c.closed)card(c.truck).cases.push(c);
 for(const a of alerts(s))if(a.kind==='act'&&!FROM_CASES.includes(a.title))for(const r of a.rows)card(r.truck).live.push({...r,title:a.title,todo:a.todo});
 return [...by.values()].map(c=>{
  // Newest first: the card speaks about the latest journey, not one from days ago.
  const at=x=>Date.parse(s.desk?.moves?.find(m=>m.id===x.move_id)?.started||x.opened)||0;
  c.cases.sort((a,b)=>String(b.opened||'').localeCompare(String(a.opened||'')));
  const moving=c.t?.status==='Moving',isJourney=x=>x.move_id&&NEEDS_JOB.includes(x.kind),journey=c.cases.filter(isJourney).sort((a,b)=>at(b)-at(a))[0],needs=!!journey||c.live.some(l=>l.title==='Moving without a job'),m=journey&&s.desk?.moves?.find(x=>x.id===journey.move_id);
  // Only the latest journey may initiate a new allocation or permit.
  // Older incidents still need an individual explanation.
  const earlier=!!journey&&(!m||(s.desk.moves||[]).some(x=>x.truck===c.truck&&x.stage>0&&Date.parse(x.started)>at(journey)));
  if(journey||c.cases.some(x=>x.kind==='Customer delay'))c.live=c.live.filter(l=>!(journey&&/^Moving without/.test(l.title))&&!(l.title==='Waiting too long at a customer'&&c.cases.some(x=>x.kind==='Customer delay')));
  const sent=c.cases.some(x=>x.owner_name==='Supervisor'||x.management_at&&x.handed),ended=needs&&!moving&&!c.cases.some(x=>!isJourney(x))&&!c.live.length;
  return {...c,moving,needs,earlier,journey,move:m,sent,ended,top:Math.max(0,...c.cases.map(x=>x.priority||0)),group:needs?'job':c.cases.some(x=>x.kind==='Customer delay')||c.live.some(l=>/customer|Free time/.test(l.title))?'customer':'other'}
 }).sort((a,b)=>b.moving-a.moving||b.needs-a.needs||b.top-a.top||a.plate.localeCompare(b.plate));
}
export const caseIds=c=>c.cases.filter(x=>!OWN_FLOW.includes(x.kind)).map(x=>x.id);
const CHIPS=[['','All'],['job','Without a job'],['customer','At customers'],['other','Other'],['sent','With the supervisor']];
export const inGroup=(c,g)=>!g||(g==='sent'?c.sent:c.group===g);
function cardHtml(c,s,phone){
 const d=s.desk||{},ids=caseIds(c),st=c.t&&state(c.t),due=c.cases.some(x=>Date.parse(x.due)<=Date.parse(s.generatedAt));
 const kinds=new Map();for(const x of c.cases){const k=plainKind(x.kind);kinds.set(k,[...(kinds.get(k)||[]),x])}
 const what=[...[...kinds.values()].map(([x,...older])=>'<li><b>'+esc(plainKind(x.kind))+'</b> '+esc(x===c.journey&&c.move?'at '+when(c.move.started)+' from '+c.move.location+' · '+Number(c.move.km||0).toFixed(1)+' km':x.detail||'')+(older.length?' <small>· '+older.length+' earlier, under Details</small>':'')+'</li>'),...c.live.map(l=>'<li><b>'+esc(l.title)+'</b> '+esc(l.detail)+'<small> '+esc(l.todo)+'</small></li>')].join('');
 const call=c.t&&phone(c.t);
 return '<article class="job alert-card '+(c.moving?'moving':'')+'" '+(c.cases[0]?'id="case-'+esc(c.cases[0].id)+'"':'')+' data-card="'+esc(c.truck)+'"><div class="jobhead"><div>'+btn('truck',c.plate,c.truck,'plate')+' '+(st?badge(c.moving?'Moving now · '+Math.round(c.t.speed)+' km/h':st[0],c.moving?'warn':st[3]):'')+'</div><div>'+(c.sent?badge('With the supervisor'):'')+(due?badge('Overdue','warn'):'')+'</div></div><div class="jobbody">'
  +'<p>'+esc(c.t?[c.t.location,'position '+when(c.t.updatedAt)].join(' · '):'')+(call?' · '+esc(call.name)+(call.phone?' <a class="call" href="tel:'+esc(call.phone.replace(/[^+\d]/g,''))+'">Call '+esc(call.phone)+'</a>':' <small>(no phone number in Master data)</small>'):c.t&&c.needs?' · <small>Driver not known. Ask the yard or dispatch.</small>':'')+'</p><ul class="history">'+what+'</ul><div class="actions">'
  +(c.earlier?'<p>Earlier journey · open Details and other steps to record evidence for each incident.</p>':'')
  +(c.needs&&!c.earlier&&s.canAssign?btn('assign-job','Assign a job',c.truck,'primary'):'')+(c.journey&&!c.earlier&&d.approve?btn('approve-move','Approved without a job',c.truck):'')+(ids.length&&d.work?(c.sent?'':btn('to-supervisor','Send to supervisor',c.truck))+(c.needs?'':btn('checked','Checked, close it',c.truck)):'')+'</div>'
  +(c.cases.length?'<details><summary>Details and other steps</summary>'+c.cases.map(x=>'<div class="case" data-incident="'+esc(x.id)+'">'+caseText(x,s,plainKind(x.kind))+(d.work?caseActions(x):'')+'</div>').join('')+'</details>':'')+'</div></article>';
}
export function cardsHtml(s,{group='',q='',limit=20,phone=()=>null}={}){
 const all=truckCards(s),find=q.toLowerCase().replace(/\s+/g,''),shown=all.filter(c=>inGroup(c,group)&&(!find||(c.plate+(phone(c.t||{})?.name||'')).toLowerCase().replace(/\s+/g,'').includes(find))),now=shown.filter(c=>!c.ended),ended=shown.filter(c=>c.ended);
 const draw=list=>list.map(c=>cardHtml(c,s,phone)).join('');
 return '<div class="chips">'+CHIPS.map(([k,l])=>'<button type="button" data-action="track-group" data-value="'+k+'" aria-pressed="'+(group===k)+'">'+l+' <b>'+all.filter(c=>inGroup(c,k)).length+'</b></button>').join('')+'</div>'
  +(now.length?draw(now.slice(0,limit))+(now.length>limit?'<button type="button" data-action="track-more">Show more ('+(now.length-limit)+')</button>':''):'<div class="empty">Nothing needs action now.</div>')
  +(ended.length?'<details class="ended" '+(find||group==='job'&&!now.length?'open':'')+'><summary>Already stopped, still without an answer · '+ended.length+(ended.length===1?' truck':' trucks')+'</summary>'+draw(ended)+'</details>':'');
}
/** Job files for one truck, the likely ones first. */
export function filesForTruck(truck,data,snap,first=''){
 const trip=(snap?.erpTrips||[]).filter(t=>t.truck===truck&&t.job).sort((a,b)=>String(b.start).localeCompare(String(a.start)))[0]?.job,past=new Set((data.lines||[]).filter(l=>l.truck_id===truck).map(l=>l.job_file));
 return (data.files||[]).map(f=>{const why=f.name===first||!first&&f.name===trip?'Latest Ethos trip of this truck':past.has(f.name)?'Used by this truck':data.signals?.[f.name]?.trucks?.includes(truck)?'This truck worked on it before':'';
  return {value:f.name,label:(why?'★ ':'')+f.name+' · '+[f.customerName,f.consignee].filter(Boolean).join(' → '),hint:[why,f.location].filter(Boolean).join(' · '),rank:why?f.name===(first||trip)?3:past.has(f.name)?2:1:0}}).sort((a,b)=>b.rank-a.rank||b.value.localeCompare(a.value));
}
/** What dispatch still has to fill in on a job that tracking added. */
export function missingOf(j){
 if(!j.tracking_by)return [];
 return [!j.from_place_id&&'From',!j.to_place_id&&'To',!j.cargo_type_id&&'cargo',j.trucks.some(t=>!t.driver_id)&&'driver',j.trucks.some(t=>!t.trailer_id)&&'trailer'].filter(Boolean);
}
