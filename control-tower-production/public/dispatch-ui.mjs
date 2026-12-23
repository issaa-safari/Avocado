import {NO_FILE,SHIFTS,SLOTS,newJob,newLine,groupsFrom,copyGroups,validateAllocation,shiftExpected,isCarry,existingTrip,blankTrip,validateTrips,normalizeTrip,counts,matchingFiles,partiesUnchanged,partyKey} from './dispatch-model.mjs';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names={allocation:'Truck allocation',shift:'Shift closing report',reports:'Allocation & shift reports',trucks:'Truck register',drivers:'Driver register'};
const slotName=s=>s==='day'||s==='Day'?'Whole day':s+' shift';
const eDate=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
const fmt=v=>v?new Date(v).toLocaleString('en-GB',{timeZone:'Africa/Nairobi',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}):'—';
const name=(list,id,label='name')=>(list||[]).find(x=>x.id===id)?.[label]||'—';
const opt=(v,l,current)=>'<option value="'+esc(v)+'" '+(String(current??'')===String(v)?'selected':'')+'>'+esc(l)+'</option>';
const select=(attrs,list,current,placeholder='Choose…',label='name')=>'<select '+attrs+'>'+opt('',placeholder,current)+list.map(x=>opt(x.id,x[label],current)).join('')+'</select>';
const badge=(l,t='')=>'<span class="badge '+t+'">'+esc(l)+'</span>';
const moneyNumber=n=>Number(n||0).toLocaleString('en-KE');
const action=(id,label,cls='',disabled=false,extra='')=>'<button type="button" data-action="'+id+'" class="'+cls+'" '+(disabled?'disabled':'')+' '+extra+'>'+esc(label)+'</button>';
let data=null,page='allocation',slot='day',shift='Day',registerSearch='',reportKind='allocation',loadGeneration=0,saving=false;
const drafts=new Map(),shiftStates=new Map();
const scopeKey=()=>data.date+'|'+data.base;
const allocKey=s=>scopeKey()+'|'+s;
const shiftStateKey=s=>scopeKey()+'|'+s;
const baseObj=()=>data.bases.find(x=>x.id===data.base);
const capital=s=>String(s||'').replace(/_/g,' ');
function notify(text='',error=false){$('notice').textContent=text||'Control Tower operations · changes are saved to the independent database.';$('notice').classList.toggle('error',error)}
function defaultSlot(){const live=SLOTS.filter(s=>groupsFrom(data,data.date,data.base,s).length);return baseObj().has_shifts?(live.at(-1)||'day'):'day'}
function defaultShift(){if(!baseObj().has_shifts)return 'Day';const h=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',hour:'2-digit',hourCycle:'h23'}).format(new Date()));return h<10?'3rd':h<19?'1st':'2nd'}
async function fetchWorkspace(date='',base=''){
 const id=++loadGeneration,token=await liveEnsureToken(),params=new URLSearchParams();if(date)params.set('date',date);if(base)params.set('base',base);
 const res=await fetch('/api/dispatch?'+params,{headers:{Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(55000)});
 const js=await res.json();if(id!==loadGeneration)return;
 if(!res.ok)throw Error(js.error||'Unable to load workspace.');
 const changed=!data||data.base!==js.base||data.date!==js.date;data=js;
 if(changed){slot=defaultSlot();shift=defaultShift()}
 $('date').value=js.date;$('base').innerHTML=js.bases.map(b=>opt(b.id,b.name,js.base)).join('');
 if(!js.capabilities.anyDate){$('date').max=new Date(Date.parse(js.today+'T00:00:00Z')+86400000).toISOString().slice(0,10)}else $('date').removeAttribute('max');
 $('gate').hidden=true;$('workspace').hidden=false;notify();render();
}
$('loginForm').addEventListener('submit',async e=>{
 e.preventDefault();const b=$('signIn');b.disabled=true;b.textContent='Signing in…';$('loginError').textContent='';
 try{await liveLogin($('identity').value,$('password').value);$('password').value='';await fetchWorkspace();$('identity').value='';}
 catch(err){$('password').value='';liveSession=null;$('loginError').textContent=err.message||'Unable to sign in.'}
 finally{b.disabled=false;b.textContent='Sign in'}
});
function signout(){loadGeneration++;liveSession=null;liveCache.clear();data=null;drafts.clear();shiftStates.clear();$('content').innerHTML='';$('workspace').hidden=true;$('gate').hidden=false}
$('signOut').addEventListener('click',signout);
window.addEventListener('pagehide',signout);
async function changeScope(){if(saving)return;notify('Loading authorized records…');try{await fetchWorkspace($('date').value,$('base').value)}catch(e){notify(e.message,true);if(data){$('date').value=data.date;$('base').value=data.base}}}
$('reload').addEventListener('click',changeScope);$('date').addEventListener('change',changeScope);$('base').addEventListener('change',changeScope);
async function rpc(name,args){
 const token=await liveEnsureToken();
 const res=await fetch(LIVE_CONFIG.url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:LIVE_CONFIG.publishableKey,Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(args),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)});
 const out=await res.json().catch(()=>null);
 if(!res.ok)throw Error(out?.message||'Save rejected. Your record was not confirmed.');
 return out;
}
const nil=v=>v===''||v==null?null:v;
const msg=r=>(r?.errors||[]).map(e=>e.message||e.code).join(' · ')||r?.message||'The database rejected the request.';
async function persistAllocation(st){
 const current=new Set(st.groups.map(j=>j.id).filter(Boolean));
 const jobs=st.groups.map(j=>({id:j.id||null,job_type_id:nil(j.job_type_id),client_id:nil(j.client_id),ethos_customer:nil(j.ethos_customer),ethos_consignee:nil(j.ethos_consignee),vessel:nil(j.vessel),cargo_type_id:nil(j.cargo_type_id),from_place_id:nil(j.from_place_id),to_place_id:nil(j.to_place_id),status_id:nil(j.status_id),note:nil(j.note),trucks:j.trucks.map(t=>({id:t.id||null,truck_id:t.truck_id,driver_id:nil(t.driver_id),trailer_id:nil(t.trailer_id),remarks:nil(t.remarks),status_id:nil(t.truck_status_id),file_choice:t.file||j.file}))}));
 for(const j of st.before||[])if(j.id&&!current.has(j.id))jobs.push({id:j.id,removed:true,trucks:[]});
 const payload={date:data.date,base_id:data.base,slot,jobs,confirm_moves:[],reasons:{},still_out:{}};
 for(let i=0;i<5;i++){
  const r=await rpc('ct_save_allocation_plan_v2',{p:payload});if(r?.ok)return;
  let handled=false;
  for(const x of r.still_out||[]){const answer=prompt(x.plate+' still out since '+x.date+' ('+x.step_label+'). Type yard if confirmed back in yard, or move to carry it to this job.');
   if(!['yard','move'].includes(answer))throw Error('Save cancelled; resolve the previous job first.');payload.still_out[x.line_id]=answer;handled=true;}
  for(const x of r.errors||[]){
   if(x.code==='still_out')continue;
   if(x.can_move&&x.truck_id){if(!confirm(x.message+' Confirm this reassignment?'))throw Error('Save cancelled.');payload.confirm_moves.push(x.truck_id);handled=true;continue}
   if(['reason_required','reason_invalid','note_required'].includes(x.code)&&x.key){
    if(payload.reasons[x.key])continue;
    const reason=prompt(x.message+' Select one: breakdown, driver_absent, client_changed, moved, wrong_entry, other');
    if(!['breakdown','driver_absent','client_changed','moved','wrong_entry','other'].includes(reason))throw Error('Save cancelled; a valid reason is required.');
    const note=reason==='other'?prompt('Enter explanation:'):null;if(reason==='other'&&!note?.trim())throw Error('Save cancelled; explanation required.');
    payload.reasons[x.key]={reason,note};handled=true;continue;}
   throw Error(msg(r));
  }
  if(!handled)throw Error(msg(r));
 }
 throw Error('Validation requires further review; no save confirmed.');
}
async function persistTrip(id,rows,state){
 const original=new Set((state.records[id]||[]).map(x=>x.key));
 const p={date:data.date,base_id:data.base,shift,truck_id:id,confirm_containers:[],lines:rows.map(normalizeTrip).map(r=>({id:original.has(r.key)?r.key:null,trips:r.trips,units:r.units,unit_type:nil(r.unit_type),container_no:nil(r.container_no),dn_or_gate_pass:nil(r.dn_or_gate_pass),weight_t:r.weight_t,remarks:nil(r.remarks),nil_reason:r.mode==='nil'?r.nil_reason:null,on_road:r.mode==='road'}))};
 for(let i=0;i<4;i++){const r=await rpc('save_trip_lines',{p});if(r?.ok)return;let handled=false;for(const e of r?.errors||[]){if(e.can_confirm&&e.container){if(!confirm(e.message+' Confirm repeated container?'))throw Error('Save cancelled.');p.confirm_containers.push(e.container);handled=true}else throw Error(msg(r));}if(!handled)throw Error(msg(r));}
 throw Error('Save requires additional validation.');
}
async function writeAction(button,fn,success){
 if(saving)return;saving=true;button.disabled=true;notify('Saving to the Control Tower database…');
 try{await fn();drafts.clear();shiftStates.clear();try{await fetchWorkspace(data.date,data.base);notify(success);}catch(e){notify('Database accepted the change; reload records to confirm the current view.',true)}}
 catch(e){notify(e.message||'Save was not confirmed.',true)}finally{saving=false;button.disabled=false;}
}
function allocation(){
 let d=drafts.get(allocKey(slot));
 if(!d){d={groups:groupsFrom(data,data.date,data.base,slot),editing:false,saved:false};drafts.set(allocKey(slot),d)}
 return d;
}
function savedGroups(){
 return (baseObj().has_shifts?SLOTS:['day']).flatMap(s=>{
  const d=drafts.get(allocKey(s));const gs=d?.saved?d.groups:groupsFrom(data,data.date,data.base,s);
  return gs.map(j=>({...j,slot:s}));
 });
}
function filesFor(j){return matchingFiles(j,data.files)}
const jobClientName=j=>!j?'—':j.ethos_customer?((data.customers||[]).find(c=>c.id===j.ethos_customer)?.name||j.ethos_customer_name||j.ethos_customer):j.ethos_consignee?'—':name(data.clients,j.client_id);
const consigneeName=j=>j?(data.consignees||[]).find(c=>c.id===partyKey(j.ethos_consignee))?.name||j.ethos_consignee||'—':'—';
const jobPartyName=j=>consigneeName(j)!=='—'?consigneeName(j):jobClientName(j);
function partyField(j,key,label,entries,edit){
 const value=j[key]||'',items=entries||[];
 const fallback=value&&!items.some(x=>x.id===value)?opt(value,key==='ethos_customer'?j.ethos_customer_name||value:consigneeName(j),value):'';
 const historic=!value&&key==='ethos_customer'&&j.id&&j.client_id&&!j.ethos_consignee?'Previous local client: '+name(data.clients,j.client_id):'Select '+(key==='ethos_customer'?'Ethos client':'consignee')+' (optional)';
 return '<label>'+label+'<select data-job="'+esc(j.key)+'" data-jfield="'+key+'" '+(!edit?'disabled':'')+'>'+opt('',historic,value)+fallback+items.map(c=>opt(c.id,c.label||c.name,value)).join('')+'</select></label>';
}
function fileOptions(j,current,line=null){
 const f=filesFor(j);let out=opt('','Choose job file…',current)+opt(NO_FILE,'No job file created',current);
 if(current&&current!==NO_FILE&&!f.some(x=>x.name===current)&&partiesUnchanged(j)&&j.trucks.some(t=>t.originalFile===current))out+=opt(current,'Existing file · '+current,current);
 for(const x of f)out+=opt(x.name,x.name+(x.customerName?' · '+x.customerName:'')+(x.consignee?' → '+x.consignee:'')+(x.location?' · '+x.location:'')+(x.bl?' · BL '+x.bl:''),current);
 return out;
}
function field(j,k,l,items,placeholder='Choose…',label='name',disabled=false){
 return '<label>'+l+select('data-job="'+esc(j.key)+'" data-jfield="'+k+'" '+(disabled?'disabled':''),items,j[k],placeholder,label)+'</label>';
}
function getRow(j,t,k,items,label,disabled){
 return select('aria-label="'+label+'" data-job="'+esc(j.key)+'" data-row="'+esc(t.key)+'" data-rfield="'+k+'" '+(disabled?'disabled':''),items,t[k],'Not selected',label==='Truck'||label==='Trailer'?'plate':label==='Driver'?'full_name':'name');
}
function jobCard(j,idx,edit){
 const files=filesFor(j),has=data.jobFilesAuthorized;
 const cols='<thead><tr><th>Truck registration</th><th>Driver</th><th>Trailer</th><th>Truck status</th><th>Job file</th><th>Remarks</th><th></th></tr></thead>';
 const lines=j.trucks.map(t=>{
 const truck=data.trucks.find(x=>x.id===t.truck_id),pos=data.locations.find(x=>x.truck_id===t.truck_id),daily=data.daily.find(x=>x.truck_id===t.truck_id);
 const rowAttr='data-job="'+esc(j.key)+'" data-row="'+esc(t.key)+'"';
 return '<tr><td>'+getRow(j,t,'truck_id',data.trucks,'Truck',!edit)+(truck?'<div style="margin-top:5px">'+(truck.wialon_unit_id?badge('GPS linked','good'):badge('No GPS link','warn'))+' <small>'+esc(daily?daily.km+' km':'')+'</small></div>':'')+(pos?'<small>'+esc(pos.place||'Location unknown')+' · '+esc(fmt(pos.at))+'</small>':'')+'</td><td>'+getRow(j,t,'driver_id',data.drivers,'Driver',!edit)+'</td><td>'+getRow(j,t,'trailer_id',data.trailers,'Trailer',!edit)+'</td><td>'+getRow(j,t,'truck_status_id',data.statuses.filter(s=>!s.system_only),'Status',!edit)+'</td><td><select aria-label="Truck job file" '+rowAttr+' data-rfield="file" '+(!edit?'disabled':'')+'>'+fileOptions(j,t.file,t)+'</select></td><td><input aria-label="Truck remarks" '+rowAttr+' data-rfield="remarks" value="'+esc(t.remarks||'')+'" '+(!edit?'disabled':'')+'></td><td>'+(edit?action('remove-line','Remove','danger',false,rowAttr):'')+'</td></tr>'
 }).join('');
 return '<article class="job"><div class="jobhead"><h2>Job '+(idx+1)+' · '+esc(jobPartyName(j)!=='—'?jobPartyName(j):j.job_type_id?name(data.types,j.job_type_id):'New job')+'</h2><div>'+(edit?action('remove-job','Remove job','danger',false,'data-job="'+esc(j.key)+'"'):'')+'</div></div><div class="jobbody"><div class="fields">'+field(j,'job_type_id','Job type',data.types,'Choose job type','name',!edit)+partyField(j,'ethos_customer','Client (Ethos)',data.customers,edit)+partyField(j,'ethos_consignee','Consignee (Ethos)',data.consignees,edit)+field(j,'status_id','Job status',data.statuses.filter(s=>!s.system_only),'Select status','name',!edit)+field(j,'from_place_id','From',data.places,'Select origin','name',!edit)+field(j,'to_place_id','To',data.places,'Select destination','name',!edit)+field(j,'cargo_type_id','Cargo',data.cargo,'Select cargo','name',!edit)+'<label>Vessel / reference<input data-job="'+esc(j.key)+'" data-jfield="vessel" value="'+esc(j.vessel||'')+'" '+(!edit?'disabled':'')+'></label><label class="wide">Job note<input data-job="'+esc(j.key)+'" data-jfield="note" value="'+esc(j.note||'')+'" '+(!edit?'disabled':'')+'></label></div><div class="jobfile"><label>Ethos job file for selected client / consignee<select data-job="'+esc(j.key)+'" data-jfield="file" '+(!edit?'disabled':'')+'>'+fileOptions(j,j.file)+'</select></label>'+(edit?action('apply-file','Apply to all trucks','',!j.file,'data-job="'+esc(j.key)+'"'):'')+'<small>'+esc(!has?'This account has no authorized job-file access.':!j.ethos_customer&&!j.ethos_consignee?'Select a client or consignee to see matching open Ethos files.':files.length+' matching open Ethos job files'+(j.ethos_customer&&j.ethos_consignee?' (matching both selections)':'')+'. Select No job file created if appropriate.')+'</small></div><div class="tablewrap"><table>'+cols+'<tbody>'+lines+'</tbody></table></div>'+(edit?'<div class="actions">'+action('add-line','+ Add truck','',false,'data-job="'+esc(j.key)+'"')+'</div>':'')+'</div></article>';
}
function allocationScreen(){
 const d=allocation(),edit=d.editing&&data.capabilities.allocate,save=data.saves.find(x=>x.slot===slot);
 const truckCount=d.groups.reduce((n,j)=>n+j.trucks.filter(t=>t.truck_id).length,0);
 return '<div class="toolbar"><div>'+((baseObj().has_shifts?SLOTS:['day']).map(s=>action('slot',slotName(s),s===slot?'primary':'',false,'data-value="'+s+'"')).join(''))+'</div><div>'+(data.capabilities.allocate?(edit?action('save-allocation','Save allocation','primary')+action('discard-allocation','Discard edits','danger'):action('edit-allocation',d.saved?'Amend allocation':'Create allocation','primary')):badge('View only'))+action('report-allocation','Allocation report')+'</div></div><div class="metrics"><div class="metric"><small>Allocation jobs</small><strong>'+d.groups.length+'</strong></div><div class="metric"><small>Trucks allocated</small><strong>'+truckCount+'</strong></div><div class="metric"><small>Report status</small><strong style="font-size:1rem">'+esc(d.saved?'Saved':save?'Saved':'Not saved')+'</strong><small>'+esc(save?fmt(save.saved_at)+' · '+(save.saved_by_name||''):'')+'</small></div></div>'+(edit?'<div class="toolbar"><div>'+action('copy-previous','Copy previous day')+action('add-job','+ Add new job','primary')+'</div><small>Truck selection defaults to usual driver and trailer. Reassignments are checked before saving.</small></div>':'')+(d.groups.length?d.groups.map((j,i)=>jobCard(j,i,edit)).join(''):'<div class="empty">No jobs in this allocation. '+(data.capabilities.allocate?'Create an allocation to create a draft.':'No authorized allocations to view.')+'</div>')+(edit?'<div class="actions">'+action('add-job','+ Add job')+action('save-allocation','Save allocation','primary')+'</div>':'');
}
function shiftState(){
 let s=shiftStates.get(shiftStateKey(shift));if(s)return s;
 const live=data.shifts.find(x=>x.shift===shift),records={};
 for(const t of data.trips.filter(x=>x.shift===shift))(records[t.truck_id]??=[]).push(existingTrip(t));
 s={records,edits:{},extras:[],closed:!!live?.closed_at,liveClosed:!!live?.closed_at,closedBy:live?.closed_by_name||'',isTestClosed:false,openTruck:null};
 shiftStates.set(shiftStateKey(shift),s);return s;
}
function shiftContext(){
 const expect=shiftExpected(savedGroups(),data,shift),state=shiftState(),carry=[...data.road,...data.arrived].filter(l=>isCarry(l,data.date,shift));
 const ids=new Set(expect.rows.map(x=>x.truck_id));
 const all=[...expect.rows];
 for(const id of [...Object.keys(state.records),...state.extras,...carry.map(x=>x.truck_id)])if(!ids.has(id)){ids.add(id);all.push({truck_id:id,job:null})}
 return {...expect,all,state,carry};
}
function tripEditor(id,row,editable){
 const a='data-triptruck="'+esc(id)+'" data-tripkey="'+esc(row.key)+'"';
 const attr=k=>a+' data-tripfield="'+k+'" '+(!editable?'disabled':'');
 const input=(k,l,type='text')=>'<label>'+l+'<input type="'+type+'" '+attr(k)+' '+(type==='number'?'min="0" step="any"':'')+' value="'+esc(row[k]??'')+'"></label>';
 const mode='<label>Result<select '+attr('mode')+'>'+['worked','nil','road'].map(x=>opt(x,{worked:'Trips completed',nil:'NIL – did not work',road:'Still on the road'}[x],row.mode)).join('')+'</select></label>';
 if(row.mode==='nil')return '<div class="triprow">'+mode+'<label>NIL reason<select '+attr('nil_reason')+'>'+opt('','Choose reason',row.nil_reason)+['breakdown','no_cargo','waiting','loading','offloading','waiting_fuel','driver_absent','other'].map(x=>opt(x,capital(x),row.nil_reason)).join('')+'</select></label>'+input('remarks','Explanation')+(editable?action('remove-trip','Remove','danger',false,a):'')+'</div>';
 return '<div class="triprow">'+mode+'<label>Unit type<select '+attr('unit_type')+'>'+opt('','Choose unit type',row.unit_type)+['containers','coils','bags'].map(x=>opt(x,capital(x),row.unit_type)).join('')+'</select></label>'+input('trips','Trips / loads','number')+input('units','Units','number')+input('container_no','Container no.')+input('dn_or_gate_pass','DN / gate pass')+input('weight_t','Weight (tonnes)','number')+input('remarks','Remarks')+(editable?action('remove-trip','Remove line','danger',false,a):'')+'</div>';
}
function shiftScreen(){
 if(data.date>data.today)return '<div class="empty">Shift reporting cannot be performed for a future date.</div>';
 const ctx=shiftContext(),{all,state,carry}=ctx,editable=data.capabilities.enter&&!state.closed;
 const expected=ctx.rows.length,done=ctx.rows.filter(t=>state.records[t.truck_id]?.length||carry.some(l=>l.truck_id===t.truck_id)).length;
 const stats=counts(Object.values(state.records).flat());
 const cards=all.map(t=>{
 const id=t.truck_id,reg=name(data.trucks,id,'plate'),unit=t.job?data.cargo.find(x=>x.id===t.job.cargo_type_id)?.default_unit_type||'':'';
 const onRoad=carry.filter(l=>l.truck_id===id),saved=state.records[id]||[],current=state.edits[id]||saved;
 const complete=!!saved.length||onRoad.length>0;
 return '<details class="shifttruck" data-truck="'+esc(id)+'" '+(state.openTruck===id?'open':'')+'><summary><span>'+esc(reg)+' '+(t.job?badge(jobPartyName(t.job)):badge('Not on allocation','warn'))+'<small>'+esc(t.job?name(data.places,t.job.from_place_id)+' → '+name(data.places,t.job.to_place_id):'')+'</small></span>'+badge(complete?(onRoad.length?'On road / reported':'Reported'):'Missing',complete?'good':'warn')+'</summary>'+onRoad.map(l=>'<div class="notice">On road since '+esc(l.started_date)+' '+esc(slotName(l.started_shift))+' · '+esc(l.trips??'—')+' trip(s) '+(editable&&!l.arrived_at?action('sim-arrival','Mark arrived','',false,'data-truck="'+esc(id)+'" data-road="'+esc(l.id)+'"'):'')+'</div>').join('')+(current.length?current.map(r=>tripEditor(id,r,editable)).join(''):'<small>No reported trips. '+(editable?'Add a trip row or NIL report.':'')+'</small>')+(editable?'<div class="actions">'+action('add-trip','+ Trip / NIL line','',false,'data-truck="'+esc(id)+'" data-unit="'+esc(unit)+'"')+action('save-trip','Save truck report','primary',false,'data-truck="'+esc(id)+'"')+'</div>':'')+'</details>'
 }).join('');
 return '<div class="toolbar"><div>'+((baseObj().has_shifts?SHIFTS:['Day']).map(s=>action('shift',slotName(s),s===shift?'primary':'',false,'data-value="'+s+'"')).join(''))+'</div><div>'+action('report-shift','View shift report')+(state.closed?(data.capabilities.reopen?action('reopen-shift','Reopen shift','danger'):''):action('close-shift','Close shift','primary',!data.capabilities.close))+'</div></div><div class="notice">Working from '+esc(slotName(ctx.slot))+' allocation '+(baseObj().has_shifts?'· Only shunting jobs in Mombasa':'· All allocated trucks')+'. '+(shift==='3rd'?'Overnight report belongs to the date the shift started. ':'')+(state.closed?'Report locked ('+(state.isTestClosed?'closed':'closed')+').':'')+'</div><div class="metrics"><div class="metric"><small>Reported allocation trucks</small><strong>'+done+' / '+expected+'</strong><div class="progress"><div style="width:'+100*done/Math.max(1,expected)+'%"></div></div></div><div class="metric"><small>Completed trips</small><strong>'+stats.trips+'</strong></div><div class="metric"><small>Still on road</small><strong>'+stats.road+'</strong></div><div class="metric"><small>NIL reports</small><strong>'+stats.nil+'</strong></div></div>'+(cards||'<div class="empty">No eligible allocation or reports in this shift.</div>')+(editable?'<div class="toolbar"><div><label>Add other truck'+select('id="otherTruck"',data.trucks.filter(t=>!all.some(x=>x.truck_id===t.id)),'','Select truck','plate')+'</label>'+action('other-truck','Add other truck')+'</div></div>':'');
}
function registerScreen(kind){
 const list=kind==='trucks'?data.trucks:data.drivers,q=registerSearch.trim().toLowerCase();
 const cols=kind==='trucks'?['Registration','Base','Type','Ownership','Usual driver','Usual trailer','Wialon']:['Driver','Base','Usual truck'];
 return '<div class="toolbar"><input class="register-search" id="registerSearch" type="search" value="'+esc(registerSearch)+'" placeholder="Search '+(kind==='trucks'?'truck registration':'driver name')+'"><small>'+list.length+' active master records</small></div><div class="tablewrap"><table><thead><tr>'+cols.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+list.filter(x=>JSON.stringify(x).toLowerCase().includes(q)).map(x=>'<tr>'+(kind==='trucks'?[x.plate,name(data.allBases,x.base_id),x.type,x.ownership,name(data.drivers,x.usual_driver_id,'full_name'),name(data.trailers,x.usual_trailer_id,'plate'),x.wialon_unit_id?'Linked':'No link']:[x.full_name,name(data.allBases,x.base_id),data.trucks.filter(t=>t.usual_driver_id===x.id).map(t=>t.plate).join(', ')||'—']).map(v=>'<td>'+esc(v??'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function reportRows(){
 if(reportKind==='allocation')return {headers:['Client (Ethos)','Consignee','Job type','From','To','Job file','Truck','Trailer','Driver','Status','Remarks'],rows:(allocation().saved?allocation().groups:groupsFrom(data,data.date,data.base,slot)).flatMap(j=>j.trucks.filter(t=>t.truck_id).map(t=>[jobClientName(j),consigneeName(j),name(data.types,j.job_type_id),name(data.places,j.from_place_id),name(data.places,j.to_place_id),t.file===NO_FILE?'No job file created':t.file||'Not selected',name(data.trucks,t.truck_id,'plate'),name(data.trailers,t.trailer_id,'plate'),name(data.drivers,t.driver_id,'full_name'),name(data.statuses,t.truck_status_id||j.status_id),t.remarks||'']))};
 const ctx=shiftContext();return {headers:['Truck','Client (Ethos)','Consignee','Result','Trips','Units','Unit type','DN / gate pass','Container','Weight (t)','NIL reason','Remarks'],rows:ctx.all.flatMap(t=>{const lines=ctx.state.records[t.truck_id]||[];if(!lines.length)return [[name(data.trucks,t.truck_id,'plate'),jobClientName(t.job),consigneeName(t.job),ctx.carry.some(l=>l.truck_id===t.truck_id)?'On road from earlier shift':'Not reported',0,'','','','','','','']];return lines.map(l=>[name(data.trucks,t.truck_id,'plate'),jobClientName(t.job),consigneeName(t.job),l.mode==='road'?'Still on road':l.mode==='nil'?'NIL':'Trips completed',l.mode==='worked'?counts([l]).trips:0,l.units??'',l.unit_type,l.dn_or_gate_pass,l.container_no,l.weight_t??'',l.nil_reason,l.remarks])})}
}
function reportScreen(){
 const o=reportRows(),s=reportKind==='allocation'?slotName(slot):slotName(shift);
 return '<div class="toolbar"><div>'+action('report-allocation','Allocation report',reportKind==='allocation'?'primary':'')+action('report-shift','Shift closing report',reportKind==='shift'?'primary':'')+'</div><div>'+action('export','Export CSV')+action('print','Print / Save PDF','primary')+'</div></div><div class="reporthead"><h2>AUTO TRUCKS — '+esc(reportKind==='allocation'?'TRUCK ALLOCATION':'SHIFT CLOSING REPORT')+'</h2><p>'+esc(baseObj().name)+' · '+esc(data.date)+' · '+esc(s)+'</p><p class="source">CONTROL TOWER · '+esc(reportKind==='allocation'?(data.saves.some(x=>x.slot===slot)?'Saved allocation':'Not saved'):(shiftState().closed?'Closed shift':'Open shift'))+'</p></div><div class="tablewrap"><table><thead><tr>'+o.headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+o.rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function render(){
 if(!data)return;
 $('title').textContent=names[page];document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page));
 $('content').innerHTML=page==='allocation'?allocationScreen():page==='shift'?shiftScreen():page==='reports'?reportScreen():registerScreen(page);
}
function findJob(k){return allocation().groups.find(j=>j.key===k)}
function ensureEdit(id){const s=shiftState();if(!s.edits[id])s.edits[id]=structuredClone(s.records[id]||[]);s.openTruck=id;return s.edits[id]}
$('content').addEventListener('change',e=>{
 const el=e.target,d=el.dataset;
 if(d.jfield&&allocation().editing&&data.capabilities.allocate){
  const j=findJob(d.job);if(!j)return;j[d.jfield]=el.value;
  if(['ethos_customer','ethos_consignee'].includes(d.jfield)){j.file='';for(const t of j.trucks)t.file='';if(d.jfield==='ethos_customer')j.ethos_customer_name=(data.customers||[]).find(c=>c.id===el.value)?.name||'';render()}
  if(d.jfield==='file'){for(const t of j.trucks)t.file=el.value;render()}
 }else if(d.rfield&&allocation().editing&&data.capabilities.allocate){const j=findJob(d.job),t=j?.trucks.find(x=>x.key===d.row);if(!t)return;t[d.rfield]=el.value;
  if(d.rfield==='truck_id'){const truck=data.trucks.find(x=>x.id===el.value);t.driver_id=truck?.usual_driver_id||'';t.trailer_id=truck?.usual_trailer_id||'';if(!t.file)t.file=j.file;render()}
 }else if(d.tripfield&&data.capabilities.enter&&!shiftState().closed){const rows=ensureEdit(d.triptruck),r=rows.find(x=>x.key===d.tripkey);if(!r)return;r[d.tripfield]=el.value;if(d.tripfield==='mode')render()}
});
$('content').addEventListener('input',e=>{if(e.target.id==='registerSearch'){registerSearch=e.target.value;render();const f=$('registerSearch');f?.focus();f?.setSelectionRange(registerSearch.length,registerSearch.length)}});
$('workspace').addEventListener('click',async e=>{
 const b=e.target.closest('[data-action],[data-page]');if(!b||b.disabled||!data||saving)return;
 const d=b.dataset;if(d.page){page=d.page;registerSearch='';notify();render();return}
 const a=d.action;
 if(a==='slot'){slot=d.value;notify();render();return}
 if(a==='shift'){shift=d.value;notify();render();return}
 if(a==='report-allocation'||a==='report-shift'){reportKind=a.endsWith('shift')?'shift':'allocation';page='reports';render();return}
 if(a==='print'){window.print();return}
 if(a==='export'){const o=reportRows(),csv=v=>{let s=String(v??'');if(/^[\s\uFEFF]*[=+@-]/.test(s)&&isNaN(Number(s))||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};const content=[o.headers,...o.rows].map(r=>r.map(csv).join(',')).join('\r\n');const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download='auto-trucks-'+reportKind+'-'+data.date+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),3000);return}
 if(['edit-allocation','discard-allocation','add-job','remove-job','copy-previous','save-allocation','add-line','remove-line','apply-file'].includes(a)){
  if(!data.capabilities.allocate)return notify('Your account cannot edit allocations for this base/date.',true);
  const st=allocation();
  if(a==='edit-allocation'){st.before=structuredClone(st.groups);st.editing=true;notify('Editing allocation. Save to commit changes.');render();return}
  if(!st.editing)return;
  if(a==='discard-allocation'){st.groups=st.before||groupsFrom(data,data.date,data.base,slot);st.editing=false;render();return}
  if(a==='add-job'){const j=newJob();j.status_id=data.statuses.find(x=>x.name==='Allocated')?.id||'';st.groups.push(j)}
  if(a==='remove-job')st.groups=st.groups.filter(x=>x.key!==d.job);
  if(a==='copy-previous'){const old=groupsFrom(data,data.prev,data.base,slot);if(!old.length)return notify('No accessible allocation in this slot on the previous day.',true);st.groups.push(...copyGroups(old));notify('Copied prior allocation. Choose current job files explicitly.');}
  if(a==='add-line'){const j=findJob(d.job);if(j){const t=newLine();t.file=j.file;j.trucks.push(t)}}
  if(a==='remove-line'){const j=findJob(d.job);if(j)j.trucks=j.trucks.filter(t=>t.key!==d.row)}
  if(a==='apply-file'){const j=findJob(d.job);if(j)j.trucks.forEach(t=>t.file=j.file)}
  if(a==='save-allocation'){
   const errors=validateAllocation(st.groups,data,slot);if(errors.length)return notify(errors.join(' · '),true);
   if(!confirm('Save this allocation to Control Tower?'))return;
   await writeAction(b,()=>persistAllocation(st),'Allocation saved successfully.');return;

  }
  render();return;
 }
 if(['add-trip','remove-trip','save-trip','sim-arrival','other-truck','close-shift','reopen-shift'].includes(a)){
  const s=shiftState();
  if(a==='close-shift'){
   if(!data.capabilities.close||s.closed)return;
   const ctx=shiftContext(),missing=ctx.rows.filter(t=>!s.records[t.truck_id]?.length&&!ctx.carry.some(l=>l.truck_id===t.truck_id));if(missing.length)return notify('Report or mark NIL: '+missing.map(t=>name(data.trucks,t.truck_id,'plate')).join(', '),true);
   if(Object.keys(s.edits).length)return notify('Save or resolve unsaved truck reports before closing.',true);
   if(!ctx.rows.length&&!Object.keys(s.records).length)return notify('No eligible trucks or trip reports. Review the allocation before closing.',true);
   if(!confirm('Close and lock this shift report?'))return;
   await writeAction(b,async()=>{const r=await rpc('close_shift',{p_date:data.date,p_base:data.base,p_shift:shift});if(r?.ok===false||r===false)throw Error(msg(r));},'Shift closed and locked.');return;
  }
  if(a==='reopen-shift'){if(!data.capabilities.reopen||!s.closed)return;const reason=prompt('Reason for reopening this shift:');if(!reason?.trim())return notify('A reason is required.',true);await writeAction(b,async()=>{const r=await rpc('reopen_shift',{p_date:data.date,p_base:data.base,p_shift:shift,p_reason:reason.trim()});if(r?.ok===false||r===false)throw Error(msg(r));},'Shift reopened.');return}

  if(!data.capabilities.enter||s.closed)return notify('This shift is locked or your account cannot enter trips.',true);
  const id=d.truck||d.triptruck;
  if(a==='other-truck'){const k=$('otherTruck')?.value;if(!k)return notify('Choose a truck.',true);s.extras.push(k);s.openTruck=k}
  if(a==='add-trip')ensureEdit(id).push(blankTrip(d.unit));
  if(a==='remove-trip')s.edits[id]=ensureEdit(id).filter(r=>r.key!==d.tripkey);
  if(a==='sim-arrival'){if(!confirm('Confirm this truck has arrived?'))return;await writeAction(b,async()=>{const r=await rpc('mark_trip_arrived',{p_line:d.road,p_date:data.date,p_base:data.base,p_shift:shift});if(r?.ok===false||r===false)throw Error(msg(r));},'Arrival recorded.');return}

  if(a==='save-trip'){
   const rows=s.edits[id]||s.records[id]||[];const errors=validateTrips(rows,s.records,id);if(errors.length)return notify(errors.join(' · '),true);
   await writeAction(b,()=>persistTrip(id,rows,s),'Truck report saved successfully.');return;
  }
  render();
 }
});
