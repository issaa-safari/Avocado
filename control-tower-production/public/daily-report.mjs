// Daily management report: wording, tables and the WhatsApp summary. Figures come only from ct_daily_report.
import {HANDOVER_STATES} from './dispatch-model.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=n=>Number(n||0).toLocaleString('en-KE',{maximumFractionDigits:2});
const badge=(l,t='')=>'<span class="badge '+t+'">'+esc(l)+'</span>';
const time=v=>new Date(v).toLocaleString('en-GB',{timeZone:'Africa/Nairobi',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
export const longDate=d=>new Date(d+'T00:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short',year:'numeric'});
export const shiftLabel=s=>s==='Day'?'Whole day':s+' shift';
const plural=(n,one,many=one+'s')=>num(n)+' '+(Number(n)===1?one:many);
const party=r=>[r.customer,r.consignee].filter(x=>x&&x!=='—').join(' → ')||'—';
const movedText=r=>!r.tracker?'No tracker':r.km==null?'No GPS movement':num(r.km)+' km';
export function answerText(r){
 if(!r)return 'Not expected';
 if(r.answer==='trips')return plural(r.trips,'trip')+(Number(r.containers)?' · '+plural(r.containers,'container'):'')+(r.customers?' · '+r.customers:'');
 if(r.answer==='nil')return 'NIL · '+String(r.nil_reason||'').replaceAll('_',' ');
 if(r.answer==='road')return 'On the road';
 if(r.answer==='status')return HANDOVER_STATES[r.state]||r.state;
 return 'No report';
}
/** Provisional from 07:00 on the next morning, due for signature by 09:00 (East Africa Time). */
export function phase(d,now=Date.now()){
 const at=t=>Date.parse(d.live.date+'T'+t+':00+03:00')+86400000,last=d.versions[0];
 if(last&&d.changes.length)return {id:'changed',label:'Changed since signing',tone:'warn'};
 if(last)return {id:'signed',label:'Signed · version '+last.version,tone:'good'};
 if(d.live.shifts.some(s=>['1st','2nd','3rd','Day'].includes(s.shift)&&!s.ended))return {id:'open',label:'Day in progress',tone:''};
 if(now<at('07:00'))return {id:'open',label:'Awaiting 07:00 preliminary report',tone:''};
 if(now<at('09:00'))return {id:'provisional',label:'Provisional · sign by 09:00',tone:''};
 return {id:'late',label:'Provisional · signature overdue',tone:'warn'};
}
// Older signed reports still store one road answer per truck per shift.
function displayTotals(r){
 const road=r.rows.filter(x=>x.answer==='road');
 const pending=r.rows.filter(x=>x.shift!=='Day'&&x.ended&&!x.state);
 return {...r.totals,missingHandovers:pending.length,road:new Set(road.map(x=>x.truck_id||x.plate)).size,road_shifts:road.length};
}
export const METRICS=[
 ['trips','Trips reported',t=>num(t.trips),t=>t.side_trips?num(t.main_trips)+' main · '+num(t.side_trips)+' secondary':''],
 ['closed','In closed shifts',t=>num(t.closed_trips),()=>''],
 ['matched','Matched to delivery note',t=>num(t.matched_trips),t=>'of '+num(t.trips)+' trips'],
 ['missing','Truck shifts without an answer',t=>num(t.missing),t=>t.missing_moved?num(t.missing_moved)+' moved by GPS':t.waiting?num(t.waiting)+' still due':''],
 ['trucks','Trucks with trips',t=>num(t.trucks),()=>''],
 ['cargo','Containers',t=>num(t.containers),t=>[t.coils&&num(t.coils)+' coils',t.bags&&num(t.bags)+' bags',Number(t.tonnes)&&num(t.tonnes)+' t'].filter(Boolean).join(' · ')],
 ['nil','NIL answers',t=>num(t.nil),()=>''],
 ['road','Trucks with open journeys',t=>num(t.road),t=>num(t.road_shifts)+' shift entries'],
 ['unfinished','Unfinished, earlier days',t=>num(t.unfinished),()=>''],
];
const WORK=['Shift','Truck','Client / consignee','Work','Job file','Trips','Cargo','Gate pass / DN','Ethos delivery note'];
const workRow=w=>[shiftLabel(w.shift),w.plate,party(w),w.kind==='secondary'?'Secondary':'Main',w.job_file||'—',num(w.trips),[w.units!=null&&w.unit_type?num(w.units)+' '+w.unit_type:'',w.weight_t!=null?num(w.weight_t)+' t':'',w.container_no].filter(Boolean).join(' · ')||'—',w.slip||'—',w.delivery_note||'Not matched'];
const ANSWER=['Shift','Truck','Driver','Client / consignee','Answer','GPS in this shift','Notes'];
const answerRow=r=>[shiftLabel(r.shift),r.plate,r.driver||'—',party(r),answerText(r)+(r.answer==='missing'&&!r.ended?' yet':''),movedText(r),r.remarks||''];
/** The trucks and jobs behind one number. */
export function behind(report,id){
 const rows=f=>report.rows.filter(f),work=f=>({headers:WORK,rows:report.work.filter(f).map(workRow)}),answers=f=>({headers:ANSWER,rows:rows(f).map(answerRow)});
 const closed=new Set(report.shifts.filter(s=>s.closed_at).map(s=>s.shift));
 if(id==='trips')return work(()=>true);
 if(id==='closed')return work(w=>closed.has(w.shift));
 if(id==='matched')return work(w=>w.delivery_note);
 if(id==='cargo')return work(w=>w.units!=null||w.weight_t!=null);
 if(id==='missing')return answers(r=>r.answer==='missing');
 if(id==='nil')return answers(r=>r.answer===id);
 if(id==='road'){
  const grouped=new Map();
  for(const r of rows(x=>x.answer==='road')){
   const key=r.truck_id||r.plate;
   if(!grouped.has(key))grouped.set(key,[r.plate,new Set(),new Set()]);
   const [,shifts,customers]=grouped.get(key);shifts.add(shiftLabel(r.shift));customers.add(party(r));
  }
  return {headers:['Truck','Shifts with open journey','Client / consignee'],rows:[...grouped.values()].map(([p,sh,c])=>[p,[...sh].join(', '),[...c].join(' · ')])};
 }
 if(id==='trucks'){const g=new Map();for(const w of report.work){const x=g.get(w.plate)||{trips:0,shifts:new Set(),parties:new Set()};x.trips+=Number(w.trips);x.shifts.add(shiftLabel(w.shift));x.parties.add(party(w));g.set(w.plate,x)}
  return {headers:['Truck','Trips','Shifts','Client / consignee'],rows:[...g].map(([p,x])=>[p,num(x.trips),[...x.shifts].join(', '),[...x.parties].join('; ')])}}
 return {headers:['Truck','Since','Client / consignee','Driver','Last status','Notes'],rows:(report.unfinished||[]).map(w=>[w.plate,w.since,party(w),w.driver||'—',w.on_road?(w.state==='standby'?'Standby · journey open':'On the road'):HANDOVER_STATES[w.state]||'No status reported',w.remarks||''])};
}
const table=(headers,rows,empty,extra=()=>'')=>rows.length?'<div class="tablewrap"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map((r,i)=>'<tr>'+r.map(v=>'<td>'+esc(v)+'</td>').join('')+extra(i)+'</tr>').join('')+'</tbody></table></div>':'<div class="empty">'+esc(empty)+'</div>';
/** Missing trucks that GPS shows moving come first: that is where work may be unrecorded. */
export const missingRows=report=>report.rows.filter(r=>r.answer==='missing'&&r.ended).sort((a,b)=>(Number(b.km)||0)-(Number(a.km)||0)||a.plate.localeCompare(b.plate));
const changeTable=c=>table(['Shift','Truck','Signed figure','New figure','Shift reopened by','Reason'],c.map(x=>[shiftLabel(x.shift),x.plate,[answerText(x.was),x.was?.proof||x.was?.job_file].filter(Boolean).join(' · '),[answerText(x.now),x.now?.proof||x.now?.job_file].filter(Boolean).join(' · '),x.reopened_by||'—',x.reopen_reason||'—']),'No differences.');
export function dailyHtml({d,baseName,view='live',open='',overview=[],canReport=false,now=Date.now()}){
 const version=d.versions.find(v=>String(v.version)===String(view)),report=version?.report||d.live,t=displayTotals(report),last=d.versions[0],shown=version||last,p=phase(d,now),missing=missingRows(report);
 const signed=shown?num(shown.report.totals.trips):'—';
 const button=(a,l,x='',c='')=>'<button type="button" data-action="'+a+'" class="'+c+'" '+x+'>'+esc(l)+'</button>';
 const status=version?badge('Viewing signed version '+version.version+' of '+last.version,'good'):badge(p.label,p.tone);
 return '<div class="toolbar"><div>'+button('daily-day','← Previous day','data-step="-1"')+button('daily-day','Next day →','data-step="1"')+(d.versions.length?'<label class="inline">Show<select data-daily-view><option value="live">Current figures</option>'+d.versions.map(v=>'<option value="'+v.version+'" '+(version===v?'selected':'')+'>Signed version '+v.version+'</option>').join('')+'</select></label>':'')+'</div><div>'+button('daily-copy','WhatsApp summary')+button('export','Export CSV')+button('print','Print / Save PDF')+(d.can_sign&&!version&&p.id!=='signed'?button('daily-sign',last?'Sign correction':'Sign report',d.blockers.length?'disabled':'','primary'):'')+'</div></div>'
 +'<div class="reporthead"><h2>AUTO TRUCKS — DAILY REPORT</h2><p>'+esc(baseName+' · '+longDate(report.date))+' '+status+'</p><p class="source">'+esc(version?'Signed by '+(version.signed_by_name||'staff')+' · '+time(version.signed_at)+(version.reason?' · Correction: '+version.reason:''):(last?'Last signed by '+(last.signed_by_name||'staff')+' · '+time(last.signed_at)+' · ':'Not signed · ')+'Figures at '+time(report.generated_at))+'</p>'+((version||last)?.note?'<p class="source">Note: '+esc((version||last).note)+'</p>':'')+'</div>'
 +(!version&&d.can_sign&&d.blockers.length&&p.id!=='signed'&&p.id!=='open'?'<div class="notice todo"><b>Before signing:</b> '+esc(d.blockers.join(' '))+' '+report.shifts.filter(s=>s.ended&&!s.closed_at&&Number(s.expected)).map(s=>button('goto','Open '+shiftLabel(s.shift),'data-to="shift" data-shift="'+esc(s.shift)+'"')).join('')+'</div>':'')
 +(!version&&d.changes.length?'<h2>Changed since version '+last.version+' was signed</h2>'+changeTable(d.changes):'')
 +'<div class="signline"><div><small>Reported trips</small><strong>'+num(t.trips)+'</strong></div><div><small>Signed trips'+(shown?' (version '+shown.version+')':'')+'</small><strong>'+signed+'</strong></div><div><small>Matched to delivery note</small><strong>'+num(t.matched_trips)+'</strong></div></div>'
 +(d.morning?'<details><summary>07:00 preliminary · '+esc(time(d.morning.issued))+' · '+num(d.morning.report.totals.trips)+' trips</summary>'+table(WORK,d.morning.report.work.map(workRow),'No reported offloads at 07:00.')+'</details>':'')
 +'<details><summary>Movement reconciliation · '+(report.departures||[]).length+' departures · '+(report.departures||[]).filter(m=>!['Covered','Authorised','Approved temporary file'].includes(m.finding)&&!m.finding?.startsWith('Approved · ')).length+' to review at departure</summary>'+table(['Truck','Started (EAT)','At departure','Job file','GPS km'],(report.departures||[]).map(m=>[m.truck,time(m.started),m.finding,m.file||'—',m.km??'—']),'No movement records available.')+'</details>'
 +(missing.length?'<h2>'+plural(missing.length,'truck shift')+' with no report</h2><p class="muted">'+esc(Number(t.missing_moved)?num(t.missing_moved)+' of them '+'moved 2 km or more by GPS, so work may be missing from this report. GPS shows movement, not deliveries.':'GPS shows none of them moving 2 km or more.')+'</p>'+table([...ANSWER.slice(0,4),'GPS in this shift',...(canReport&&!version?['']:[])],missing.map(r=>{const a=answerRow(r);return [a[0],a[1],a[2],a[3],a[5]]}),'',i=>canReport&&!version?'<td>'+button('goto','Report truck','data-to="shift" data-shift="'+esc(missing[i].shift)+'" data-truck="'+esc(missing[i].truck_id)+'"')+'</td>':''):'')
 +(t.missingHandovers?'<p><b>'+num(t.missingHandovers)+' truck handovers outstanding</b> across ended shifts. An open journey can answer a trip question while the handover is still due.</p>':'')
 +'<h2>The day in numbers</h2><p class="muted noprint">Press a number to see its trucks and jobs.</p><div class="metrics">'+METRICS.map(([id,label,value,sub])=>'<button type="button" class="metric" data-action="daily-open" data-metric="'+id+'" aria-expanded="'+(open===id)+'"><small>'+esc(label)+'</small><strong>'+value(t)+'</strong><small>'+esc(sub(t))+'</small></button>').join('')+'</div>'
 +(open?(()=>{const o=behind(report,open);return '<h2 id="dailyBehind">'+esc(METRICS.find(m=>m[0]===open)[1])+'</h2>'+table(o.headers,o.rows,'Nothing under this number.')})():'')
 +'<h2>By shift</h2>'+table(['Shift','Trips','Containers','Trucks expected','No report','Closed'],report.shifts.map(s=>[shiftLabel(s.shift),num(s.trips),num(s.containers),s.started?num(s.expected):'Not started',s.started?num(s.missing)+(s.ended?'':' so far'):'—',s.closed_at?(s.closed_by_name||'Staff')+' · '+time(s.closed_at):'Not closed']),'')
 +'<h2>By client</h2>'+table(['Client','Consignee','Work','Trips','Trucks','Containers'],report.clients.map(c=>[c.customer,c.consignee,c.kind==='secondary'?'Secondary':'Main',num(c.trips),num(c.trucks),c.containers==null?'—':num(c.containers)]),'No completed trips recorded.')
 +(overview.length>1?'<h2>All bases, current figures</h2>'+table(['Base','Status','Trips reported','Signed trips','Matched to delivery note','Trucks with trips','No report',''],overview.map(o=>[o.name,!Number(o.totals.expected)?'No trucks planned':o.changed?'Changed since signing':o.signed?'Signed by '+(o.signed.by||'staff'):'Not signed',num(o.totals.trips),o.signed?num(o.signed.trips):'—',num(o.totals.matched_trips),num(o.totals.trucks),num(o.totals.missing)]).concat([['Total','',num(overview.reduce((s,o)=>s+Number(o.totals.trips),0)),num(overview.reduce((s,o)=>s+Number(o.signed?.trips||0),0)),num(overview.reduce((s,o)=>s+Number(o.totals.matched_trips),0)),num(overview.reduce((s,o)=>s+Number(o.totals.trucks),0)),num(overview.reduce((s,o)=>s+Number(o.totals.missing),0))]]),'',i=>overview[i]?'<td>'+button('daily-base','Open','data-base="'+esc(overview[i].base_id)+'"')+'</td>':'<td></td>'):'')
 +(d.versions.length?'<h2>Signatures and corrections</h2>'+d.versions.map(v=>'<article class="job"><div class="jobhead"><b>Version '+v.version+' · '+num(v.report.totals.trips)+' trips</b><span>'+esc((v.signed_by_name||'Staff')+' · '+time(v.signed_at))+'</span></div>'+(v.changes.length||v.reason||v.note?'<div class="jobbody">'+(v.reason?'<p><b>Reason:</b> '+esc(v.reason)+'</p>':'')+(v.note?'<p>'+esc(v.note)+'</p>':'')+(v.changes.length?changeTable(v.changes):'')+'</div>':'')+'</article>').join(''):'');
}
/** Short text for the management WhatsApp group. */
export function summaryText({d,baseName,now=Date.now()}){
 const p=phase(d,now),last=d.versions[0],r=p.id==='signed'?last.report:d.live,t=displayTotals(r),L=[];
 L.push('*AUTO TRUCKS · DAILY REPORT*',baseName+' · '+longDate(r.date),p.id==='signed'?'Signed by '+(last.signed_by_name||'staff')+' (version '+last.version+')':p.id==='changed'?'PROVISIONAL · changed since signing':p.id==='open'?'PROVISIONAL · day in progress':'PROVISIONAL · not signed yet','');
 L.push('*Trips: '+num(t.trips)+'*'+(r.shifts.length>1?' ('+r.shifts.map(s=>shiftLabel(s.shift).replace(' shift','')+' '+num(s.trips)).join(' · ')+')':''));
 if(Number(t.side_trips))L.push('Main '+num(t.main_trips)+' · Secondary '+num(t.side_trips));
 L.push('Trucks with trips: '+num(t.trucks));
 const cargo=[t.containers&&plural(t.containers,'container'),t.coils&&plural(t.coils,'coil'),t.bags&&plural(t.bags,'bag')].filter(Boolean);if(cargo.length)L.push('Cargo: '+cargo.join(' · '));
 if(r.clients.length){const g=new Map();for(const c of r.clients){const k=party(c);g.set(k,(g.get(k)||0)+Number(c.trips))}const all=[...g].sort((a,b)=>b[1]-a[1]);L.push('','*By client*',...all.slice(0,8).map(([k,n])=>'• '+k+': '+num(n)));if(all.length>8)L.push('• Others: '+num(all.slice(8).reduce((s,x)=>s+x[1],0)))}
 if(t.missingHandovers)L.push('Truck handovers outstanding: '+num(t.missingHandovers));
 const missing=missingRows(r);
 if(missing.length){L.push('','*No report: '+plural(missing.length,'truck shift')+'*'+(Number(t.missing_moved)?' ('+num(t.missing_moved)+' moved by GPS)':''));const names=[...new Set(missing.map(m=>m.plate))];L.push(names.slice(0,12).join(', ')+(names.length>12?' and '+(names.length-12)+' more':''))}
 L.push('','NIL: '+num(t.nil)+' · Trucks with open journeys: '+num(t.road)+' ('+num(t.road_shifts)+' shift entries) · Unfinished from earlier days: '+num(t.unfinished));
 return L.join('\n');
}
export const csvRows=report=>({headers:[...ANSWER.slice(0,4),'Answer','Trips','Containers','NIL reason','GPS km','Notes'],rows:report.rows.map(r=>[shiftLabel(r.shift),r.plate,r.driver||'',party(r),answerText(r),r.trips,r.containers??'',r.nil_reason||'',r.km??'',r.remarks||''])});
