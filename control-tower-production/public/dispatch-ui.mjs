import {review} from './trip-review.mjs';
import {NO_FILE,PENDING_FILE,HANDOVER_STATES,SHIFT_TIMES,shiftEnd,currentShift,SHIFTS,SLOTS,newJob,newLine,groupsFrom,copyGroups,validateAllocation,shiftExpected,isCarry,existingTrip,blankTrip,validateTrips,normalizeTrip,counts,matchingFiles,partiesUnchanged,partyKey} from './dispatch-model.mjs';
import {ask,sure,searchable} from './dialogs.mjs';
import {readReports,platesIn} from './whatsapp-report.mjs';
import {PAGES,ROLES,TRACKING,OLD_PAGES,levelName,levelsOf,permissionsFor,roleFor} from './access.mjs';
import {trackingHtml,trackingRows,truckHtml,freshLine,freshState,fileText,mapPoints,state as truckState,alerts,late} from './tracking.mjs';
import {deskActionForm,deskHtml} from './desk.mjs';
import {truckCards,caseIds,filesForTruck,missingOf} from './alert-cards.mjs';
import {reasons,blocked,reconcile} from './fleet.mjs';
import {stillOut,continueJob,tidyCopy} from './still-out.mjs';
import {collect,pack,storageHtml,storageNote} from './backup.mjs';
import {MASTER,masterHtml,masterForm} from './master.mjs';
import {suggestions,useInDraft,pendingMatches,centre,reportOptions,reportData} from './control.mjs';
let ctGroup='',ctLimit=12,ctReport=null,ctScope=null,ctError='';
const controlReport=()=>reportOptions.find(([id])=>id===reportKind);
async function loadControlReport(){
 const scope=data;
 ctScope=scope;ctReport=null;ctError='';
 try{const r=await rpc('ct_tracking_report',{p_day:data.date,p_base:data.base});if(data===scope)ctReport=r}
 catch(e){if(data===scope)ctError=e.message}
 if(data===scope&&page==='reports')render();
}
import {mountMap} from './map.mjs';
import {dailyHtml,summaryText,csvRows,longDate} from './daily-report.mjs';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names=Object.fromEntries(PAGES.map(p=>[p.id,p.label]));
const slotName=s=>s==='day'||s==='Day'?'Whole day':s+' shift · '+(SHIFT_TIMES[s]||'');
const eDate=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
const fmt=v=>v?new Date(v).toLocaleString('en-GB',{timeZone:'Africa/Nairobi',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}):'—';
const name=(list,id,label='name')=>(list||[]).find(x=>x.id===id)?.[label]||'—';
const opt=(v,l,current)=>'<option value="'+esc(v)+'" '+(String(current??'')===String(v)?'selected':'')+'>'+esc(l)+'</option>';
const select=(attrs,list,current,placeholder='Choose…',label='name')=>'<select '+attrs+'>'+opt('',placeholder,current)+list.map(x=>opt(x.id,x[label],current)).join('')+'</select>';
const badge=(l,t='')=>'<span class="badge '+t+'">'+esc(l)+'</span>';
const moneyNumber=n=>Number(n||0).toLocaleString('en-KE');
const action=(id,label,cls='',disabled=false,extra='')=>'<button type="button" data-action="'+id+'" class="'+cls+'" '+(disabled?'disabled':'')+' '+extra+'>'+esc(label)+'</button>';
let data=null,page='today',slot='day',shift='Day',registerSearch='',reportKind='allocation',loadGeneration=0,saving=false;
const drafts=new Map(),shiftStates=new Map();
let paste=null,staffList=null,recovered='',daily=null,dailyOpen='',dailyView='live',yesterdayReport=null;
let master=null,masterError='',masterGap='',masterLoading=false;
let snap=null,snapError='',snapAt=0,snapLoading=false,registerTab='trucks',access=null,mapState={};
const views={};
const track=()=>{const k=page==='registers'?registerTab:page;return views[k]||=freshState()};
const tracks=()=>TRACKING.some(p=>data?.pages[p]);
const NIL_REASONS=['breakdown','no_cargo','waiting','loading','offloading','waiting_fuel','driver_absent','other'];
// Unsaved work survives a reload or an expired sign-in: per user, on this device, for one day.
const DRAFT_MS=86400000,draftKey=()=>'ct-drafts:'+liveSession?.userId;
function keep(){
 if(!liveSession)return false;
 const alloc=[...drafts].filter(([,d])=>d.editing),shifts=[...shiftStates].filter(([,s])=>Object.keys(s.edits).length||Object.keys(s.handoverEdits).length).map(([k,s])=>[k,{edits:s.edits,handoverEdits:s.handoverEdits,extras:s.extras,seen:s.seen}]);
 try{if(alloc.length||shifts.length)localStorage.setItem(draftKey(),JSON.stringify({at:Date.now(),alloc,shifts}));else localStorage.removeItem(draftKey());return true}catch{return false}
}
function recover(){
 recovered='';
 try{
  const d=JSON.parse(localStorage.getItem(draftKey())||'null');if(!d||Date.now()-d.at>DRAFT_MS){localStorage.removeItem(draftKey());return}
  for(const [k,v] of d.alloc)drafts.set(k,v);
  for(const [k,v] of d.shifts)shiftStates.set(k,{...v,openTruck:null,refresh:true});
  if(unsaved())recovered='Your unsaved work from '+fmt(d.at)+' was recovered. Review it and save.';
 }catch{/* unreadable draft: start clean */}
}
const scopeKey=()=>data.date+'|'+data.base;
const allocKey=s=>scopeKey()+'|'+s;
const shiftStateKey=s=>scopeKey()+'|'+s;
const baseObj=()=>data.bases.find(x=>x.id===data.base);
const capital=s=>String(s||'').replace(/_/g,' ');
// Browsers word a lost connection each in their own way.
const plain=t=>/^(Failed to fetch|Load failed|NetworkError|Network request failed|signal timed out|The operation (timed out|was aborted))/i.test(t)?'No connection to the system. Anything you typed is still here. Check the internet, then try again.':t;
function notify(text='',error=false){text=plain(String(text??''));$('notice').textContent=text;$('notice').hidden=!text;$('notice').classList.toggle('error',error)}
const operationalDate=()=>baseObj().has_shifts?currentShift().date:data.today;
function defaultSlot(){const live=SLOTS.filter(s=>groupsFrom(data,data.date,data.base,s).length);return baseObj().has_shifts?(live.at(-1)||'day'):'day'}
function defaultShift(){if(!baseObj().has_shifts)return 'Day';const n=currentShift();return data.date===n.date?n.shift:data.date<n.date?'3rd':'1st'}
async function fetchWorkspace(date='',base='',discard=false){
 const id=++loadGeneration,token=await liveEnsureToken(),params=new URLSearchParams();if(date)params.set('date',date);if(base)params.set('base',base);
 const res=await fetch('/api/dispatch?'+params,{headers:{Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(55000)});
 const js=await res.json();if(id!==loadGeneration)return;
 if(!res.ok)throw Error(js.error||'Unable to load workspace.');
 if(!date&&js.bases.find(b=>b.id===js.base)?.has_shifts&&currentShift().date<js.date)return fetchWorkspace(currentShift().date,js.base);
 if(!data&&!discard)recover();
 if(discard){drafts.clear();shiftStates.clear();recovered='';keep()}
 for(const [key,d] of drafts)if(!d.editing)drafts.delete(key);
 for(const state of shiftStates.values())state.refresh=true;
 const changed=!data||data.base!==js.base||data.date!==js.date;data=js;master=null;daily=null;yesterdayReport=null;
 if(changed){showTruckRemarks=false;slot=defaultSlot();shift=defaultShift();dailyView='live'}
 $('date').value=js.date;$('base').innerHTML=js.bases.map(b=>opt(b.id,b.name,js.base)).join('');
 if(!js.capabilities.anyDate){$('date').max=new Date(Date.parse(js.today+'T00:00:00Z')+86400000).toISOString().slice(0,10)}else $('date').removeAttribute('max');
 $('content').inert=false;$('gate').hidden=true;$('workspace').hidden=false;drawNav();$('viewer').textContent=js.viewer||'';notify(recovered);render();
 if(js.mustChangePassword)await changePassword(true);
}
$('loginForm').addEventListener('submit',async e=>{
 e.preventDefault();const b=$('signIn');b.disabled=true;b.textContent='Signing in…';$('loginError').textContent='';
 try{await liveLogin($('identity').value,$('password').value);$('password').value='';await fetchWorkspace();$('identity').value='';}
 catch(err){$('password').value='';liveForget();$('loginError').textContent=plain(err.message||'Unable to sign in.')}
 finally{b.disabled=false;b.textContent='Sign in'}
});
function clearView(){tripReview=null;reviewSeq++;showTruckRemarks=false;fleetEdits.clear();master=null;masterError=masterGap='';ctGroup='';ctLimit=12;ctReport=ctScope=null;reportKind='allocation';loadGeneration++;data=null;drafts.clear();shiftStates.clear();paste=null;staffList=null;daily=null;yesterdayReport=null;dailyOpen='';snap=null;snapError='';snapAt=0;access=null;for(const k in views)delete views[k];mapState={};closeTruck();$('find').value='';$('found').hidden=true;$('content').innerHTML='';$('workspace').hidden=true;$('gate').hidden=false}
function signout(){liveSignOut();clearView()}
$('signOut').addEventListener('click',async()=>{
 if(unsaved()){
  const a=await ask({title:'You have unsaved work',ok:'Sign out',fields:[{id:'do',label:'Before signing out',type:'choice',value:'keep',options:[{value:'keep',label:'Keep it for my next sign-in',hint:'Stays on this device for 24 hours'},{value:'discard',label:'Discard it'}]}]});
  if(!a)return;if(a.do==='discard'){drafts.clear();shiftStates.clear()}
 }
 keep();signout();
});
$('changePassword').addEventListener('click',()=>changePassword(false));
async function changePassword(forced){
 const a=await ask({title:forced?'Choose your own password':'Change password',message:forced?'You signed in with a temporary password. Choose a new one to continue.':'',ok:'Save password',cancel:forced?'Sign out':'Cancel',
  fields:[{id:'a',label:'New password (at least 10 characters)',type:'password',autocomplete:'new-password',required:true},{id:'b',label:'Repeat the new password',type:'password',autocomplete:'new-password',required:true}],
  check:v=>v.a.length<10?'Use at least 10 characters.':v.a!==v.b?'The two passwords differ.':''});
 if(!a){if(forced)signout();return}
 try{const token=await liveEnsureToken();await liveHttp('/auth/v1/user',{method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({password:a.a})});await rpc('ct_password_changed',{});if(data)data.mustChangePassword=false;notify('Password changed.')}
 catch{notify('The password was not changed. Use a longer or less common password and try again.',true);if(forced)return changePassword(true)}
}
window.addEventListener('pagehide',()=>{keep();clearView()});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
function unsaved(){
 return [...drafts.values()].some(d=>d.editing)||[...shiftStates.values()].some(s=>Object.keys(s.edits).length||Object.keys(s.handoverEdits).length);
}
window.addEventListener('beforeunload',e=>{if(data&&unsaved()&&!keep()){e.preventDefault();e.returnValue=''}});
function busy(value){
 saving=value;
 $('workspace').inert=value;
}
async function changeScope(discard){
 if(saving)return;
 if(discard&&unsaved()&&!await sure('Discard unsaved work?','All unsaved allocations and truck reports will be lost, then records reload.','Discard and reload',true))return;
 // Changing the date or base keeps unsaved work; it is listed on the Today page.
 busy(true);notify('Loading…');try{await fetchWorkspace($('date').value,$('base').value,discard)}catch(e){notify(e.message,true);if(data){$('date').value=data.date;$('base').value=data.base}}finally{busy(false)}}
$('reload').addEventListener('click',()=>changeScope(true));$('date').addEventListener('change',()=>changeScope(false));$('base').addEventListener('change',()=>changeScope(false));
async function rpc(name,args){
 const token=await liveEnsureToken();
 const res=await fetch(LIVE_CONFIG.url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:LIVE_CONFIG.publishableKey,Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(args),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)});
 const out=await res.json().catch(()=>null);
 if(!res.ok)throw Error(out?.message||'Save rejected. Your record was not confirmed.');
 return out;
}
const nil=v=>v===''||v==null?null:v;
const msg=r=>(r?.errors||[]).map(e=>e.message||e.code).join(' · ')||r?.message||r?.error||'The database rejected the request.';
async function persistAllocation(st){
 const current=new Set(st.groups.map(j=>j.id).filter(Boolean));
 const jobs=st.groups.map(j=>({id:j.id||null,job_type_id:nil(j.job_type_id),client_id:nil(j.client_id),ethos_customer:nil(j.ethos_customer),ethos_consignee:nil(j.ethos_consignee),vessel:nil(j.vessel),cargo_type_id:nil(j.cargo_type_id),from_place_id:nil(j.from_place_id),to_place_id:nil(j.to_place_id),status_id:nil(j.status_id),note:nil(j.note),trucks:j.trucks.map(t=>({id:t.id||null,truck_id:t.truck_id,driver_id:nil(t.driver_id),trailer_id:nil(t.trailer_id),remarks:nil(t.remarks),status_id:nil(t.truck_status_id),file_choice:t.file||j.file}))}));
 for(const j of st.before||[])if(j.id&&!current.has(j.id))jobs.push({id:j.id,removed:true,trucks:[]});
 const payload={date:data.date,base_id:data.base,slot,seen:st.savedAt??(data.saves.find(x=>x.slot===slot)?.saved_at||null),jobs,confirm_moves:[],reasons:{},still_out:{},continues:Object.fromEntries(st.groups.flatMap(j=>j.trucks.filter(t=>t.continues&&t.truck_id).map(t=>[t.truck_id,t.continues])))};
 for(let i=0;i<6;i++){
  const r=await rpc('ct_save_allocation',{p:payload});if(r?.ok)return;
  if(r?.changed){
   const pick=(await ask({title:'Someone else saved this allocation',message:(r.by||'Another person')+' saved it at '+fmt(r.at)+' ('+r.trucks+' trucks) while you were working on it. Which one is right?',ok:'Continue',cancel:'Decide later',fields:[{id:'v',label:'Keep',type:'choice',required:true,options:[{value:'theirs',label:'Their plan. My changes are dropped'},{value:'mine',label:'My plan. Save it over theirs'}]}]}))?.v;
   if(!pick)throw Error('Not saved. Your changes are still here.');
   if(pick==='theirs')return 'Their allocation was kept.';
   payload.seen=r.seen;continue;
  }
  if(r.still_out?.length)throw Error("Resolve prior work in Shift closing first.");
  let handled=false;
  for(const x of r.errors||[]){
   if(x.code==='still_out')continue;
   if(x.can_move&&x.truck_id){if(!await sure('Move this truck?',x.message,'Move truck'))throw Error('Save cancelled.');payload.confirm_moves.push(x.truck_id);handled=true;continue}
   if(['reason_required','reason_invalid','note_required'].includes(x.code)&&x.key){
    if(payload.reasons[x.key])continue;
    const got=await ask({title:'Why did this change?',message:x.message,ok:'Continue',cancel:'Stop saving',fields:[{id:'reason',label:'Reason',type:'choice',required:true,options:['breakdown','driver_absent','client_changed','moved','wrong_entry','other'].map(v=>({value:v,label:capital(v).replace(/^./,c=>c.toUpperCase())}))},{id:'note',label:'Explanation (needed for Other)'}],check:v=>v.reason==='other'&&!v.note.trim()?'Enter the explanation.':''});
    if(!got)throw Error('Save cancelled; a valid reason is required.');
    const reason=got.reason,note=got.note.trim()||null;
    payload.reasons[x.key]={reason,note};handled=true;continue;}
   throw Error(msg(r));
  }
  if(!handled)throw Error(msg(r));
 }
 throw Error('Validation requires further review; no save confirmed.');
}
// What this page knows about a truck's report. A save is refused when someone else saved the truck after that.
const seenOf=id=>({at:data.handover?.current?.find(h=>h.shift===shift&&h.truck_id===id)?.reported_at||null,lines:Object.fromEntries(data.trips.filter(t=>t.shift===shift&&t.truck_id===id).map(t=>[t.id,t.updated_at]))});
async function persistTrip(id,rows,state,confirmRepeats=true){
 const original=new Set((state.records[id]||[]).map(x=>x.key));
 const h=state.handoverEdits[id]||state.handover[id]||{};
 const p={confirmed_offloaded:true,date:data.date,base_id:data.base,shift,truck_id:id,handover_state:h.state||null,handover_remarks:h.remarks||null,confirm_containers:[],seen:state.seen?.[id]||seenOf(id),lines:rows.map(normalizeTrip).map(r=>({id:original.has(r.key)?r.key:null,trips:r.trips,units:r.units,unit_type:nil(r.unit_type),container_no:nil(r.container_no),dn_or_gate_pass:nil(r.dn_or_gate_pass),weight_t:r.weight_t,remarks:nil(r.remarks),nil_reason:r.mode==='nil'?r.nil_reason:null,on_road:r.mode==='road',activity_kind:r.mode==='worked'?r.activity_kind||'primary':'primary',activity_ethos_customer:nil(r.activity_ethos_customer),activity_ethos_consignee:nil(r.activity_ethos_consignee),activity_job_file:nil(r.activity_job_file),activity_route:nil(r.activity_route)}))};
 for(let i=0;i<4;i++){const r=await rpc('ct_save_truck_report',{p});if(r?.ok)return;let handled=false;
  if(r?.changed&&confirmRepeats){
   const theirs=[r.state&&HANDOVER_STATES[r.state],Number(r.trips)+' trip(s)',Number(r.on_road)?r.on_road+' on the road':''].filter(Boolean).join(', ');
   const pick=(await ask({title:'Someone else saved this truck',message:(r.by||'Another person')+' saved '+name(data.trucks,id,'plate')+' at '+fmt(r.at)+' ('+theirs+') while you were working on it. Which one is right?',ok:'Continue',cancel:'Decide later',fields:[{id:'v',label:'Keep',type:'choice',required:true,options:[{value:'theirs',label:'Their report. Mine is dropped'},{value:'mine',label:'My report. Theirs is replaced'}]}]}))?.v;
   if(!pick)throw Error('Not saved. Your entry is still here.');
   if(pick==='theirs')return 'Their report was kept.';
   p.seen=r.seen;for(const l of p.lines)if(l.id&&!r.seen.lines[l.id])l.id=null;continue;
  }
  for(const e of r?.errors||[]){if(e.can_confirm&&e.container&&confirmRepeats){if(!await sure('Repeated container',e.message,'Count it again'))throw Error('Save cancelled.');p.confirm_containers.push(e.container);handled=true}else throw Error(msg(r));}if(!handled)throw Error(msg(r));}
 throw Error('Save requires additional validation.');
}
async function writeAction(button,fn,success){
 if(saving)return;busy(true);button.disabled=true;notify('Saving to the Control Tower database…');
 try{const said=await fn();if(typeof said==='string')success=said;
 if(button.dataset.action==='save-allocation')drafts.delete(allocKey(slot));
 if(button.dataset.action==='save-trip'){
  const state=shiftState(),id=button.dataset.truck||button.dataset.triptruck;
  delete state.edits[id];delete state.handoverEdits[id];delete state.seen[id];
  state.extras=state.extras.filter(k=>k!==id);
 }
 keep();
 try{await fetchWorkspace(data.date,data.base);notify(success+(unsaved()?' Other edits are still unsaved.':''));}catch(e){$('content').inert=true;notify('Saved. Reload records before making more changes.',true)}}
 catch(e){notify(e.message||'Save was not confirmed.',true)}finally{busy(false);button.disabled=false;}
}
function allocation(){
 let d=drafts.get(allocKey(slot));
 if(!d){d={groups:groupsFrom(data,data.date,data.base,slot),editing:false,saved:data.saves.some(x=>x.slot===slot),savedAt:data.saves.find(x=>x.slot===slot)?.saved_at||''};drafts.set(allocKey(slot),d)}
 return d;
}
function savedGroups(){
 return (baseObj().has_shifts?SLOTS:['day']).flatMap(s=>{
  const gs=groupsFrom(data,data.date,data.base,s);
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
 return '<label>'+label+'<select data-search="'+label+'" data-job="'+esc(j.key)+'" data-jfield="'+key+'" '+(!edit?'disabled':'')+'>'+opt('',historic,value)+fallback+items.map(c=>opt(c.id,c.label||c.name,value)).join('')+'</select></label>';
}
function fileOptions(j,current,line=null){
 const f=filesFor(j);let out=opt('','Choose job file…',current)+opt(NO_FILE,'No job file created',current)+opt(PENDING_FILE,'Pending confirmation',current);
 if(current&&current!==NO_FILE&&current!==PENDING_FILE&&!f.some(x=>x.name===current)&&partiesUnchanged(j)&&j.trucks.some(t=>t.originalFile===current))out+=opt(current,'Existing file · '+current,current);
 for(const x of f)out+=opt(x.name,x.name+(x.customerName?' · '+x.customerName:'')+(x.consignee?' → '+x.consignee:'')+(x.location?' · '+x.location:'')+(x.bl?' · BL '+x.bl:''),current);
 return out;
}
function field(j,k,l,items,placeholder='Choose…',label='name',disabled=false){
 return '<label>'+l+select((['from_place_id','to_place_id'].includes(k)?'data-search="'+l+'" ':'')+'data-job="'+esc(j.key)+'" data-jfield="'+k+'" '+(disabled?'disabled':''),items,j[k],placeholder,label)+'</label>';
}
const onGps=id=>(data.placeSites||[]).some(x=>x.place_id===id);
/** From or To, and whether GPS can follow the truck there. */
function placeField(j,k,l,placeholder,disabled){
 const id=j[k],on=id&&onGps(id);
 return '<div class="placefield">'+field(j,k,l,data.places,placeholder,'name',disabled)+(id?(on?badge('📍 On GPS','good'):badge('Not on GPS')+(data.capabilities.master?' '+action('place-link','Link','link',false,'data-id="'+esc(id)+'" aria-label="Link '+esc(name(data.places,id))+' to GPS"'):'')):'')+'</div>';
}
function getRow(j,t,k,items,label,disabled){
 return select((label==='Status'?'':'data-search="'+label+'" ')+'aria-label="'+label+'" data-job="'+esc(j.key)+'" data-row="'+esc(t.key)+'" data-rfield="'+k+'" '+(disabled?'disabled':''),items,t[k],'Not selected',label==='Truck'||label==='Trailer'?'plate':label==='Driver'?'full_name':'name');
}
const trackingBadge=j=>{if(!j.tracking_by)return '';const m=missingOf(j);return badge('Added by tracking · '+j.tracking_by+' · '+fmt(j.tracking_at))+(m.length?' '+badge('Still to complete: '+m.join(', '),'warn'):'')+' '};
function jobCard(j,idx,edit){
 const files=filesFor(j),has=data.jobFilesAuthorized;
 const cols='<thead><tr><th>Truck registration</th><th>Driver</th><th>Trailer</th><th>Truck status</th><th>Job file</th><th>Remarks</th><th></th></tr></thead>';
 const lines=j.trucks.map(t=>{
 const truck=data.trucks.find(x=>x.id===t.truck_id),pos=data.locations.find(x=>x.truck_id===t.truck_id),daily=data.daily.find(x=>x.truck_id===t.truck_id);
 const rowAttr='data-job="'+esc(j.key)+'" data-row="'+esc(t.key)+'"';
 return '<tr><td>'+getRow(j,t,'truck_id',data.trucks.filter(x=>x.id===t.truck_id||!isBlocked(x.id)),'Truck',!edit)+baseInfo(t.truck_id)+(truck?'<div style="margin-top:5px">'+(truck.wialon_unit_id?badge('GPS linked','good'):badge('No GPS link','warn'))+' <small>'+esc(daily?daily.km+' km':'')+'</small></div>':'')+(pos?'<small>'+esc(pos.place||'Location unknown')+' · '+esc(fmt(pos.at))+'</small>':'')+outBadge(t)+'</td><td>'+getRow(j,t,'driver_id',data.drivers,'Driver',!edit)+'</td><td>'+getRow(j,t,'trailer_id',data.trailers,'Trailer',!edit)+'</td><td>'+getRow(j,t,'truck_status_id',data.statuses.filter(s=>!s.system_only&&!['Completed','Cancelled','Back in Yard','Offloaded'].includes(s.name)),'Status',!edit)+'</td><td><select data-search="Job file" aria-label="Truck job file" '+rowAttr+' data-rfield="file" '+(!edit?'disabled':'')+'>'+fileOptions(j,t.file,t)+'</select></td><td><input aria-label="Truck remarks" '+rowAttr+' data-rfield="remarks" value="'+esc(t.remarks||'')+'" '+(!edit?'disabled':'')+'></td><td>'+(edit?action('remove-line','Remove','danger',false,rowAttr):'')+'</td></tr>'
 }).join('');
 return '<article class="job"><div class="jobhead"><h2>Job '+(idx+1)+' · '+esc(jobPartyName(j)!=='—'?jobPartyName(j):j.job_type_id?name(data.types,j.job_type_id):'New job')+'</h2><div>'+trackingBadge(j)+(edit?action('remove-job','Remove job','danger',false,'data-job="'+esc(j.key)+'"'):'')+'</div></div><div class="jobbody"><div class="fields">'+field(j,'job_type_id','Job type',data.types,'Choose job type','name',!edit)+partyField(j,'ethos_customer','Client (Ethos)',data.customers,edit)+partyField(j,'ethos_consignee','Consignee (Ethos)',data.consignees,edit)+field(j,'status_id','Job status',data.statuses.filter(s=>!s.system_only&&!['Completed','Cancelled','Back in Yard','Offloaded'].includes(s.name)),'Select status','name',!edit)+placeField(j,'from_place_id','From','Select origin',!edit)+placeField(j,'to_place_id','To','Select destination',!edit)+field(j,'cargo_type_id','Cargo',data.cargo,'Select cargo','name',!edit)+'<label>Vessel / reference<input data-job="'+esc(j.key)+'" data-jfield="vessel" value="'+esc(j.vessel||'')+'" '+(!edit?'disabled':'')+'></label><label class="wide">Job note<input data-job="'+esc(j.key)+'" data-jfield="note" value="'+esc(j.note||'')+'" '+(!edit?'disabled':'')+'></label></div>'+(edit?suggestions(j,data):'')+'<div class="jobfile"><label>Ethos job file for selected client / consignee<select data-search="Job file" data-job="'+esc(j.key)+'" data-jfield="file" '+(!edit?'disabled':'')+'>'+fileOptions(j,j.file)+'</select></label>'+(edit?action('apply-file','Apply to all trucks','',!j.file,'data-job="'+esc(j.key)+'"'):'')+'<small>'+esc(!has?'Your account cannot see job files.':!j.ethos_customer&&!j.ethos_consignee?'Select a client or consignee to see matching open Ethos files.':files.length+' matching open Ethos job files'+(j.ethos_customer&&j.ethos_consignee?' (matching both selections)':'')+'. Select No job file created if appropriate.')+'</small></div><div class="tablewrap"><table>'+cols+'<tbody>'+lines+'</tbody></table></div>'+(edit?'<div class="actions">'+action('add-line','+ Add truck','',false,'data-job="'+esc(j.key)+'"')+action('add-many','+ Add several trucks','',false,'data-job="'+esc(j.key)+'"')+'</div>':'')+'</div></article>';
}
function stillOutHtml(d,edit){
 const list=stillOut(data,slot);if(!list.length)return '';
 const used=new Set(d.groups.flatMap(j=>j.trucks.map(t=>t.truck_id))),auto=list.filter(w=>w.auto),rest=list.filter(w=>!w.auto),caps=data.capabilities;
 const row=w=>'<tr><td><b>'+esc(w.plate)+'</b></td><td>'+badge(w.label,w.on_road||!w.auto?'warn':'')+'</td><td>'+esc(partyOf(w))+(w.job_file?'<small> '+esc(w.job_file)+'</small>':'')+'</td><td>'+esc((w.from_place||'—')+' → '+(w.to_place||'—'))+'</td><td>'+esc(w.since)+'</td><td>'+(used.has(w.truck_id)?badge('In this plan','good'):!w.auto&&edit?action('continue-job','Continue this job','primary',false,'data-truck="'+esc(w.truck_id)+'"'):data.pages.shift?goButton('shift','Open shift report','data-shift="'+defaultShift()+'" data-truck="'+esc(w.truck_id)+'"'):'')+'</td></tr>';
 const table=l=>'<div class="tablewrap"><table><thead><tr><th>Truck</th><th>Last status</th><th>Client / consignee</th><th>Route</th><th>Since</th><th></th></tr></thead><tbody>'+l.map(row).join('')+'</tbody></table></div>';
 return '<section class="card stillout"><h2>Still on earlier work · '+list.length+' truck'+(list.length===1?'':'s')+'</h2>'
 +(auto.length?'<p><b>On the road or busy.</b> They keep their job and appear in the next report by themselves. Add one below only to give it a new job after it offloads.</p>'+table(auto):'')
 +(rest.length?'<p><b>Job not finished.</b> '+(edit?'Press Continue this job to put it on this plan.':caps.allocate?'Press '+(d.saved?'Amend':'Create')+' allocation, then Continue this job. Resolve completed work in Shift closing.':'Dispatch decides if the job continues.')+'</p>'+table(rest):'')+'</section>';
}
function outBadge(t){
 const w=t.truck_id&&stillOut(data,slot).find(x=>x.truck_id===t.truck_id);if(!w)return '';
 return '<div>'+(t.continues||t.id&&w.continues_on===t.id?badge('Continues the job from '+w.since,'good'):badge((w.on_road?'Still on the road':w.label)+' since '+w.since,'warn'))+'</div>';
}
const fleetEdits=new Map();
const fleetKey=id=>[data.base,data.date,id].join('/');
const isBlocked=id=>blocked(data.fleet?.find(t=>t.id===id)?.reason);
function fleetReport(history){
 const roster=data.fleet;
 if(history)return {headers:['Truck','Day','Reason','Notes','Expected return','Recorded by','Recorded at'],
  rows:roster.flatMap(t=>(t.history||[]).map(h=>[t.plate,h.day,reasons[h.reason],h.notes,h.expected,h.full_name,h.recorded_at]))};
 const groups=savedGroups(),earlier=stillOut(data,slot);
 const {free}=reconcile(roster,groups,earlier,data.trucks);
 return {headers:['Date','Base','Truck','Status','Reason','Notes','Expected return','Reason since'],
  rows:roster.map(t=>{
   const f=free.find(x=>x.id===t.id);
   return [data.date,data.base,t.plate,f?.state||'Allocated',reasons[f?.reason],f?.reason?f.notes:'',f?.reason?f.expected:'',f?.reason?f.since:''];
  })};
}
const operating=id=>data.ownership?.find(x=>x.id===id);
function baseInfo(id){
 const row=operating(id),home=data.trucks.find(x=>x.id===id)?.base_id;
 if(!row)return '';
 const history=(row.changes||[]).map(h=>'<li>'+esc(h.day+' · '+name(data.allBases,h.source)+' → '+name(data.allBases,h.destination)+' · '+h.reason)+'<small>'+esc(h.full_name||'Migration')+' · '+esc(fmt(h.recorded_at))+'</small></li>').join('');
 return '<small>Operating · '+esc(name(data.allBases,row.base))+' · Home · '+esc(name(data.allBases,home))+'</small>'+
 (history?'<details><summary>Base history</summary><ol>'+history+'</ol></details>':'');
}
function baseSummary(){
 if(!Array.isArray(data.ownership))return '<small>Operating base totals unavailable. Reload to retry.</small>';
 const rows=data.bases.map(b=>{
  const trucks=data.ownership.filter(x=>x.base===b.id);
  const {counts}=reconcile(trucks.map(x=>({...x,carry:x.assigned})),[],[],[]);
  return '<tr><th>'+esc(b.name)+'</th>'+Object.values(counts).map(n=>'<td>'+n+'</td>').join('')+'</tr>';
 });
 return '<details><summary>Saved fleet by operating base · '+data.ownership.length+' trucks across your bases</summary><div style="overflow:auto"><table><thead><tr><th>Base</th><th>Total</th><th>Allocated</th><th>Available</th><th>Unavailable</th><th>Pending</th></tr></thead><tbody>'+rows.join('')+'</tbody></table></div></details>';
}
function gpsReview(id){
 const pos=data.locations?.find(p=>p.truck_id===id);
 if(!pos)return '';
 const age=Date.now()-Date.parse(pos.at);
 const nearby=[['mombasa',-4.04,39.66],['nairobi',-1.29,36.82],['naivasha',-.72,36.43]]
 .find(([,lat,lon])=>Math.hypot(pos.lat-lat,pos.lon-lon)*111<20);
 const review=nearby&&nearby[0]!==data.base&&age>=0&&age<=900000&&pos.speed!=null&&Number(pos.speed)<5;
 return '<small>Last GPS · '+esc(pos.place||'Unknown')+' · '+esc(fmt(pos.at))+'</small>'+
 (review?badge('Near '+name(data.allBases,nearby[0])+' · check base','warn'):'');
}
function moveNotice(groups){
 const moves=groups.flatMap(j=>j.trucks).map(t=>data.trucks.find(x=>x.id===t.truck_id)).filter(Boolean)
 .filter(t=>(operating(t.id)?.base||t.base_id)!==data.base||(!operating(t.id)&&!data.fleet?.some(x=>x.id===t.id)));
 return moves.length?' · '+moves.map(t=>t.plate).join(', ')+' will come under '+baseObj().name+' dispatch until transferred. Home base stays unchanged.':'';
}
function fleetView(d){
 if(!Array.isArray(data.fleet))return {summary:'<p class="notice error">Fleet unavailable. Refresh before planning.</p>',section:''};
 const groups=[...savedGroups().filter(j=>j.slot!==slot),...d.groups];
 const {free,counts}=reconcile(data.fleet,groups,stillOut(data,slot),data.trucks);
 const summary='<section class="fleetSummary"><h2>Daily fleet · '+esc(baseObj().name)+' · '+esc(data.date)+'</h2><div class="metrics">'+Object.entries(counts).map(([k,v])=>'<div class="metric"><small>'+k+'</small><strong>'+v+'</strong></div>').join('')+'</div><small>All shifts and continuing jobs combined. Each truck counts once. Edits preview the plan until saved.</small>'+baseSummary()+'</section>';
 const edit=data.capabilities.allocate,disabled=edit?'':' disabled';
 const row=t=>{
  const draft=fleetEdits.get(fleetKey(t.id)),f=draft||{why:t.reason||'',memo:t.reason?t.notes||'':'',due:t.reason?t.expected||'':''};
  const attrs=' data-truck="'+esc(t.id)+'"',plate=esc(t.plate);
  const history=(t.history||[]).map(h=>'<li><b>'+esc(h.day)+' · '+esc(reasons[h.reason])+'</b> '+esc(h.notes)+(h.expected?' · Expected '+esc(h.expected):'')+'<small>'+esc(h.full_name)+' · '+esc(fmt(h.recorded_at))+'</small></li>').join('');
  const jobs=d.groups.map((j,i)=>opt(j.key,'Job '+(i+1)+' · '+(partyOf(j)||name(data.types,j.job_type_id)),null)).join('');
  const assign=edit&&!draft&&t.state==='Available'?'<select aria-label="Job for '+plate+'" data-target>'+jobs+opt('new','New job','')+'</select>'+action('fleet-assign','Assign','primary',false,attrs):'';
  return '<tr data-fleet="'+esc(t.id)+'" class="'+(!t.reason?'pending':'')+'"><td><b>'+plate+'</b>'+baseInfo(t.id)+gpsReview(t.id)+'<br>'+badge(t.state,t.state==='Available'?'good':'warn')+(t.reason&&t.since<data.date?'<small>From '+esc(t.since)+'</small>':'')+
   (history?'<details><summary>History</summary><ol>'+history+'</ol></details>':'')+'</td>'+
   '<td><select aria-label="Reason for '+plate+'" data-fld="why"'+disabled+'>'+opt('','Choose reason',f.why)+Object.entries(reasons).map(([v,l])=>opt(v,l,f.why)).join('')+'</select></td>'+
   '<td><input data-fld="memo" aria-label="Notes for '+plate+'" maxlength="500" placeholder="Notes" value="'+esc(f.memo)+'"'+disabled+'></td>'+
   '<td><input data-fld="due" aria-label="Expected return for '+plate+'" type="date" min="'+esc(data.date)+'" value="'+esc(f.due)+'"'+disabled+'><small>Blank if unknown</small></td>'+
   '<td>'+(edit?action('fleet-save',draft?'Save changes':'Save reason','',false,attrs):'')+'<div class="fleetAssign">'+assign+'</div>'+(edit&&data.bases.length>1&&!draft?action('fleet-transfer','Transfer base','',false,attrs):'')+'</td></tr>';
 };
 const section='<section class="card fleet"><h2>Unallocated Trucks · '+free.length+'</h2><p>Save each reason separately. No Job Available counts as available. A return date never releases a truck. Choose In Yard / Available and save to release it.</p><div class="actions">'+action('fleet-export','Saved fleet CSV')+action('fleet-history','Reason history CSV')+'</div><small>History includes the latest 30 entries per truck for this base through the selected day.</small>'+
 (free.length?'<div class="tablewrap"><table><thead><tr><th>Truck</th><th>Reason</th><th>Notes</th><th>Expected return</th><th>Action</th></tr></thead><tbody>'+free.map(row).join('')+'</tbody></table></div>':'<p>All trucks accounted for on jobs.</p>')+'</section>';
 return {summary,section};
}
function fleetInput(el){
 const tr=el.closest('[data-fleet]'),id=tr.dataset.fleet,key=fleetKey(id);
 const read=k=>tr.querySelector('[data-fld="'+k+'"]').value;
 const version=fleetEdits.has(key)?fleetEdits.get(key).seen:data.fleet.find(t=>t.id===id).version;
 const f={why:read('why'),memo:read('memo'),due:read('due'),seen:version};
 fleetEdits.set(key,f);
 tr.querySelector('.fleetAssign').hidden=true;
 tr.querySelector('[data-action="fleet-save"]').textContent='Save changes';
 return f;
}
async function fleetAction(b){
 if(!data.capabilities.allocate)return;
 const tr=b.closest('[data-fleet]'),k=tr.dataset.fleet,t=data.fleet.find(x=>x.id===k),key=fleetKey(k);
  if(b.dataset.action==='fleet-transfer'){
  if(fleetEdits.has(key)||unsaved())return notify('Save or discard your edits before transferring.',true);
  const got=await ask({title:'Transfer '+t.plate,message:'From '+baseObj().name+' effective '+data.date+'. Home base and any hold stay unchanged. Confirm with dispatch first.',ok:'Transfer responsibility',fields:[
   {id:'dest',label:'New operating base',type:'choice',required:true,options:[{value:'',label:'Choose base'},...data.bases.filter(x=>x.id!==data.base).map(x=>({value:x.id,label:x.name}))]},
   {id:'memo',label:'Reason for transfer',type:'textarea',required:true}]});
  if(got)await writeAction(b,()=>rpc('ct_transfer_base',{k,d:data.date,src:data.base,dest:got.dest,memo:got.memo}),t.plate+' transferred to '+name(data.bases,got.dest));
  return;
 }
 if(b.dataset.action==='fleet-save'){
  const f=fleetInput(b);
  if(!f.why||f.why==='other'&&!f.memo.trim())return notify('Choose a reason and specify Other in Notes.',true);
  const current=data;
  try{
   saving=true;b.disabled=true;
   const rows=await rpc('ct_fleet_save',{p_base:data.base,p_date:data.date,k,why:f.why,memo:f.memo,due_date:f.due||null,seen:f.seen});
   if(current!==data)return;
   data.fleet=rows;
   const live=data.unassigned?.current?.find(x=>x.id===k);
   if(live)Object.assign(live,rows.find(x=>x.id===k));
   const owner=operating(k);if(owner)owner.reason=f.why;fleetEdits.delete(key);render();notify(t.plate+' · Reason saved.');
  }catch(e){notify(e.message,true)}finally{saving=false;b.disabled=false}
  return;
 }
 if(!t.reason||blocked(t.reason)||fleetEdits.has(key))return;
 const st=allocation(),target=tr.querySelector('[data-target]').value;
 if(!st.editing){st.before=structuredClone(st.groups);st.editing=true}
 let j=st.groups.find(x=>x.key===target);
 if(!j){j=newJob();j.status_id=data.statuses.find(x=>x.name==='Allocated')?.id||'';st.groups.push(j)}
 const truck=data.trucks.find(x=>x.id===k);
 j.trucks=j.trucks.filter(x=>x.truck_id);
 j.trucks.push({...newLine(),truck_id:k,driver_id:truck?.usual_driver_id||'',trailer_id:truck?.usual_trailer_id||'',file:j.file});
 keep();render();notify(t.plate+' added to the draft. Save allocation to confirm.');
 $('content').querySelectorAll('.job')[st.groups.indexOf(j)]?.scrollIntoView();
}
function allocationScreen(){
 const d=allocation(),edit=d.editing&&data.capabilities.allocate,save=data.saves.find(x=>x.slot===slot);
 const fleet=fleetView(d);
 const planned=new Set(d.groups.flatMap(j=>j.trucks.map(t=>t.truck_id)).filter(Boolean));
 const continuing=stillOut(data,slot).filter(w=>!planned.has(w.truck_id)).length;
 const truckCount=planned.size+continuing;
 const stale=edit&&(save?.saved_at||'')!==(d.savedAt||'');
 return fleet.summary+(stale?'<div class="notice error">Someone else saved this allocation after you started. Discard your edits to see their version, or check carefully before saving.</div>':'')+'<div class="toolbar"><div>'+((baseObj().has_shifts?SLOTS:['day']).map(s=>action('slot',slotName(s),s===slot?'primary':'',false,'data-value="'+s+'"')).join(''))+'</div><div>'+(data.capabilities.allocate?(edit?action('save-allocation','Save allocation','primary')+action('discard-allocation','Discard edits','danger'):action('edit-allocation',d.saved?'Amend allocation':'Create allocation','primary')):badge('View only'))+action('report-allocation','Allocation report')+'</div></div><div class="metrics"><div class="metric"><small>Jobs entered for this plan</small><strong>'+d.groups.length+'</strong></div><div class="metric"><small>Trucks including earlier work</small><strong>'+truckCount+'</strong><small>'+planned.size+' in plan · '+continuing+' continuing</small></div><div class="metric"><small>Report status</small><strong style="font-size:1rem">'+esc(d.saved||save?'Saved':continuing?'No new plan saved':'Not saved')+'</strong><small>'+esc(save?fmt(save.saved_at)+' · '+(save.saved_by_name||''):'')+'</small></div></div>'+(edit?'<div class="toolbar"><div>'+action('copy-previous','Copy previous day')+action('add-job','+ Add new job','primary')+'</div><small>Truck selection defaults to usual driver and trailer. Reassignments are checked before saving.</small></div>':'')+stillOutHtml(d,edit)+(d.groups.length?d.groups.map((j,i)=>jobCard(j,i,edit)).join(''):continuing?'':'<div class="empty">No jobs in this allocation. '+(data.capabilities.allocate?'Create an allocation to create a draft.':'There is no allocation to view.')+'</div>')+(edit?'<div class="actions">'+action('add-job','+ Add job')+action('save-allocation','Save allocation','primary')+'</div>':'')+fleet.section;
}
function shiftState(){
 const prior=shiftStates.get(shiftStateKey(shift));if(prior&&!prior.refresh)return prior;
 let s;
 const live=data.shifts.find(x=>x.shift===shift),records={},handover=Object.fromEntries((data.handover?.current||[]).filter(x=>x.shift===shift).map(h=>[h.truck_id,h]));
 for(const t of data.trips.filter(x=>x.shift===shift))(records[t.truck_id]??=[]).push(existingTrip(t));
 s={records,handover,handoverEdits:{},edits:{},seen:{},extras:[],closed:!!live?.closed_at,liveClosed:!!live?.closed_at,closedBy:live?.closed_by_name||'',isTestClosed:false,openTruck:null};
 if(prior){
  const {edits,handoverEdits,extras,openTruck,seen={}}=prior;
  Object.assign(s,{edits,handoverEdits,extras,openTruck,seen});
 }
 shiftStates.set(shiftStateKey(shift),s);return s;
}
function shiftContext(){
 const expect=shiftExpected(savedGroups(),data,shift),state=shiftState(),carry=[...data.road,...data.arrived].filter(l=>isCarry(l,data.date,shift));
 const ids=new Set(expect.rows.map(x=>x.truck_id));
 const all=[...expect.rows];
 for(const id of [...Object.keys(state.records),...state.extras,...carry.map(x=>x.truck_id)])if(!ids.has(id)){ids.add(id);all.push({truck_id:id,job:null})}
 if(!baseObj().has_shifts)for(const w of data.continuity?.open_work||[])if(!ids.has(w.truck_id)){ids.add(w.truck_id);all.push({truck_id:w.truck_id,id:w.line_id,job:null})}
 const handoverCarry=(data.handover?.carry||[]).filter(h=>h.target_shift===shift);
 return {...expect,all,state,carry,handoverCarry};
}
function tripEditor(id,row,editable){
 const a='data-triptruck="'+esc(id)+'" data-tripkey="'+esc(row.key)+'"';
 const attr=k=>a+' data-tripfield="'+k+'" '+(!editable?'disabled':'');
 const input=(k,l,type='text')=>'<label>'+l+'<input '+(k==='activity_route'?'list="local-routes" ':'')+'type="'+type+'" '+attr(k)+' '+(type==='number'?'min="0" step="any"':'')+' value="'+esc(row[k]??'')+'"></label>';
 const mode='<label>Result<select '+attr('mode')+'>'+['worked','nil','road'].map(x=>opt(x,{worked:'Trips completed',nil:'NIL – did not work',road:'Still on the road'}[x],row.mode)).join('')+'</select></label>';
 if(row.mode==='nil')return '<div class="triprow">'+mode+'<label>NIL reason<select '+attr('nil_reason')+'>'+opt('','Choose reason',row.nil_reason)+NIL_REASONS.map(x=>opt(x,capital(x),row.nil_reason)).join('')+'</select></label>'+input('remarks','Explanation')+(editable?action('remove-trip','Remove','danger',false,a):'')+'</div>';
 const activity='<label>Work type<select '+attr('activity_kind')+'>'+opt('primary','Primary allocation',row.activity_kind)+opt('secondary','Secondary / local shunting',row.activity_kind)+'</select></label>';
 const choices=(field,list,label)=>'<label>'+label+'<select data-search="'+label+'" '+attr(field)+'>'+opt('','Choose…',row[field])+((row[field]&&!list.some(x=>x.id===row[field]))?opt(row[field],row[field],row[field]):'')+list.map(x=>opt(x.id,x.label||x.name,row[field])).join('')+'</select></label>';
 let secondary='';
 if(row.mode==='worked'&&row.activity_kind==='secondary'){
  const files=matchingFiles({ethos_customer:row.activity_ethos_customer,ethos_consignee:row.activity_ethos_consignee},data.files);
  const f=row.activity_job_file;const options=opt('','Choose matching file…',f)+opt(NO_FILE,'No job file created',f)+opt(PENDING_FILE,'Pending confirmation',f)+(f&&![NO_FILE,PENDING_FILE].includes(f)&&!files.some(x=>x.name===f)?opt(f,'Existing file · '+f,f):'')+files.map(x=>opt(x.name,x.name+(x.customerName?' · '+x.customerName:'')+(x.consignee?' → '+x.consignee:''),f)).join('');
  secondary=choices('activity_ethos_customer',data.customers||[],'Secondary client (Ethos)')+choices('activity_ethos_consignee',data.consignees||[],'Secondary consignee')+'<label>Secondary job file<select data-search="Job file" '+attr('activity_job_file')+'>'+options+'</select></label>'+input('activity_route','Local route / work description');
 }
 return '<div class="triprow">'+mode+(row.mode==='worked'?activity+secondary:'')+'<label>Unit type<select '+attr('unit_type')+'>'+opt('','Choose unit type',row.unit_type)+['containers','coils','bags'].map(x=>opt(x,capital(x),row.unit_type)).join('')+'</select></label>'+input('trips','Trips / loads','number')+input('units','Units','number')+input('container_no','Container no.')+input('dn_or_gate_pass','DN / gate pass')+input('weight_t','Weight (tonnes)','number')+input('remarks','Remarks')+(editable?action('remove-trip','Remove line','danger',false,a):'')+'</div>';
}
async function resolveInShift(button,id,line){
 const st=shiftState(),handover=st.handover[id];
 if(st.edits[id]||st.handoverEdits[id])return notify('Save the truck report first.',true);
 if(baseObj().has_shifts?!handover:!st.records[id]?.length)return notify('Save the truck report first.',true);
 const plate=name(data.trucks,id,'plate');
 const choices=[{value:'completed',label:'Completed · delivery confirmed'}];
 if(data.capabilities.reopen)choices.push({value:'cancelled',label:'Cancel with supervisor reason'},{value:'transferred',label:'Transfer to assigned replacement'});
 const choice=await ask({title:'Resolve job · '+plate,message:'The truck stays in this shift. Outstanding empty returns must carry forward.',fields:[{id:'outcome',label:'Outcome',type:'choice',options:choices,required:true}],ok:'Review'});
 if(!choice)return;
 const fields=[
  {id:'actual',label:'Actual finish time in this shift (EAT)',type:'datetime-local',required:true},
  {id:'location',label:'Truck location',required:true},
  {id:'note',label:choice.outcome==='completed'?'Delivery evidence or document reference':'Supervisor reason',required:true}
 ];
 if(choice.outcome==='completed')fields.push({id:'empty',type:'choice',label:'Empty return',required:true,options:[{value:'none',label:'No return required'},{value:'returned',label:'Returned'}]});
 if(choice.outcome==='transferred')fields.push({id:'replacement',label:'Replacement already assigned to this job',type:'search',required:true,options:data.trucks.filter(t=>t.id!==id).map(t=>({value:t.id,label:t.plate}))});
 const release=[{value:'hold',label:'Hold for dispatch clearance'}];
 if(data.capabilities.allocate)release.push({value:'release',label:'Dispatch confirms available at this location'});
 fields.push({id:'dispatch',type:'choice',label:'Next assignment',options:release,required:true});
 const saved=st.records[id]||[];
 const result=await ask({title:plate+' · '+choice.outcome,message:data.date+' · '+slotName(shift)+' · '+counts(saved).trips+' saved trips, '+counts(saved).containers+' containers this shift. This action adds no trips.',fields,ok:'Confirm resolution'});
 if(!result)return;
 await writeAction(button,()=>rpc('ct_resolve_shift_job',{p:{...choice,...result,actual:result.actual+':00+03:00',line_id:line,truck_id:id,base_id:data.base,date:data.date,shift,seen:handover?.reported_at||null}}),'Job resolved. This shift retains the truck and its report.');
}
function shiftScreen(){
 if(data.date>data.today)return '<div class="empty">Shift reporting cannot be performed for a future date.</div>';
 const ctx=shiftContext(),{all,state,carry,handoverCarry}=ctx,usesHandover=baseObj().has_shifts,start=usesHandover?Date.parse(data.date+'T'+{'1st':'06:00','2nd':'15:30','3rd':'23:00'}[shift]+':00+03:00'):0,end=usesHandover?shiftEnd(data.date,shift):0,canReceive=data.capabilities.enter&&!state.closed&&Date.now()>=start;
 const pending=usesHandover&&handoverCarry.length>0&&!receiptFor(shift),editable=canReceive&&!pending;
 const expected=ctx.rows.length,done=ctx.rows.filter(t=>usesHandover?state.handover[t.truck_id]:state.records[t.truck_id]?.length||carry.some(l=>l.truck_id===t.truck_id)).length;
 const stats=counts(Object.values(state.records).flat());
 const journeys=new Set(carry.map(l=>l.truck_id));
 for(const [id,records] of Object.entries(state.records))if(records.some(l=>l.mode==='road'))journeys.add(id);
 const cards=all.map(t=>{
 const id=t.truck_id,reg=name(data.trucks,id,'plate'),unit=t.job?data.cargo.find(x=>x.id===t.job.cargo_type_id)?.default_unit_type||'':'';
 const onRoad=carry.filter(l=>l.truck_id===id),saved=state.records[id]||[],current=state.edits[id]||saved;
 const previous=handoverCarry.find(h=>h.truck_id===id),h=state.handoverEdits[id]||state.handover[id]||{state:previous?.state||'',remarks:previous?.remarks||''};
 const complete=usesHandover?!!state.handover[id]:!!saved.length||onRoad.length>0;
 const line=t.id||data.continuity?.open_work?.find(w=>w.truck_id===id)?.line_id;
 const results=(data.continuity?.resolutions||[]).filter(x=>x.truck===id&&x.slot===shift);
 const outcome=results.map(x=>'<div class="notice"><b>'+esc(capital(x.outcome))+' · '+esc(fmt(x.actual))+'</b> · '+esc(x.location)+' · '+esc(x.evidence)+' · '+(x.released?'Dispatch released':'Awaiting clearance at resolution')+'</div>').join('');
 const ended=results.some(x=>x.line===line)||results.length&&!line;
 const locked=ended||!editable;
 const resolve=editable&&line&&!ended?action('resolve-job','Resolve job','',false,'data-truck="'+esc(id)+'" data-line="'+esc(line)+'"'):'';
 const handover=usesHandover?'<div class="handover">'+(previous?'<div class="notice">Carried over · '+esc(HANDOVER_STATES[previous.state])+' · '+esc(previous.date)+' '+esc(previous.shift)+' shift · '+esc(previous.remarks||'')+'</div>':'')+'<div class="fields"><label>Truck status at handover<select data-htruck="'+esc(id)+'" data-hfield="state" '+(locked?'disabled':'')+'>'+opt('','Choose closing status…',h.state)+Object.entries(HANDOVER_STATES).filter(([k])=>k!=='available'||ended).map(([k,v])=>opt(k,v,h.state)).join('')+'</select></label><label>Handover notes / next action<input data-htruck="'+esc(id)+'" data-hfield="remarks" value="'+esc(h.remarks||'')+'" '+(locked?'disabled':'')+'></label></div></div>':'';

 return '<details class="shifttruck" data-truck="'+esc(id)+'" '+(state.openTruck===id?'open':'')+'><summary><span>'+esc(reg)+' '+(t.job?badge(jobPartyName(t.job)):badge('Not on allocation','warn'))+(openSide().some(w=>w.truck_id===id)?' '+badge('Secondary work open','warn'):'')+'<small>'+esc(t.job?name(data.places,t.job.from_place_id)+' → '+name(data.places,t.job.to_place_id):'')+'</small></span>'+badge(complete?(usesHandover?HANDOVER_STATES[state.handover[id].state]:(onRoad.length?'On road / reported':'Reported')):previous?'Carried · '+HANDOVER_STATES[previous.state]:'Missing',complete?'good':'warn')+'</summary>'+outcome+handover+sidePanel(id,!locked)+onRoad.map(l=>'<div class="notice">On road since '+esc(l.started_date)+' '+esc(slotName(l.started_shift))+' · '+esc(l.trips??'—')+' trip(s) '+(editable&&!l.arrived_at?action('sim-arrival','Confirm offloaded','',false,'data-truck="'+esc(id)+'" data-road="'+esc(l.id)+'"'):'')+'</div>').join('')+(current.length?current.map(r=>tripEditor(id,r,!locked)).join(''):'<small>No reported trips. '+(editable?'Add completed work, or save the truck status without trips.':'')+'</small>')+(editable&&!ended?'<div class="actions">'+resolve+action('add-trip','+ Work / NIL line','',false,'data-truck="'+esc(id)+'" data-unit="'+esc(unit)+'"')+action('save-trip','Save truck report','primary',false,'data-truck="'+esc(id)+'"')+'</div>':'')+'</details>'
 }).join('');
 if(paste&&!pending)return pasteScreen(editable);
 return '<div class="toolbar"><div>'+((baseObj().has_shifts?SHIFTS:['Day']).map(s=>action('shift',slotName(s),s===shift?'primary':'',false,'data-value="'+s+'"')).join(''))+'</div><div>'+(editable?action('paste-open','Paste WhatsApp report'):'')+action('report-shift','View shift report')+(state.closed?(data.capabilities.reopen?action('reopen-shift','Reopen shift','danger'):''):action('close-shift','Close shift','primary',pending||!data.capabilities.close||Date.now()<end))+'</div></div><div class="notice">Working from '+esc(slotName(ctx.slot))+' allocation '+(baseObj().has_shifts?'· All assigned trucks and unresolved handovers':'· All allocated trucks')+'. '+(shift==='3rd'?'Overnight report belongs to the date the shift started. ':'')+(Date.now()<start?'This shift has not started yet. ':Date.now()<end&&!state.closed?'You can close this shift after '+new Date(end+10800000).toISOString().slice(11,16)+'. ':'')+(state.closed?'Report locked ('+(state.isTestClosed?'closed':'closed')+').':'')+'</div>'+receiptPanel(shift,canReceive)+'<div class="metrics"><div class="metric"><small>Reported allocation trucks</small><strong>'+done+' / '+expected+'</strong><div class="progress"><div style="width:'+100*done/Math.max(1,expected)+'%"></div></div></div><div class="metric"><small>Completed trips</small><strong>'+stats.trips+'</strong><small>'+(stats.containers?stats.containers+' containers':'')+'</small></div><div class="metric"><small>Open journeys · trucks</small><strong>'+journeys.size+'</strong></div><div class="metric"><small>NIL reports</small><strong>'+stats.nil+'</strong></div></div>'+(cards||'<div class="empty">No eligible allocation or reports in this shift.</div>')+(editable?'<div class="toolbar"><div><label>Add other truck'+select('id="otherTruck" data-search="Truck"',data.trucks.filter(t=>!all.some(x=>x.truck_id===t.id)),'','Select truck','plate')+'</label>'+action('other-truck','Add other truck')+'</div></div>':'');
}
function registerScreen(){
 const kind=registerTab,m=t=>[t,MASTER[t][1]],list=[...['trucks','drivers','trailers','clients','routes'].map(m),...(tracks()?[['places','Customer places']]:[]),...['cargo','types'].map(m),...(tracks()?[['trackers','Trackers']]:[])];
 if(!list.some(x=>x[0]===kind)){registerTab='trucks';return registerScreen()}
 return '<div class="tabs" role="group">'+list.map(([v,l])=>'<button type="button" data-action="register-tab" data-value="'+v+'" aria-pressed="'+(v===kind)+'">'+l+'</button>').join('')+'</div>'+(MASTER[kind]?masterScreen(kind):trackScreen(kind));
}
function masterScreen(kind){
 if(!master){loadMaster();return masterError?'<div class="empty">'+esc(masterError)+' '+action('master-again','Try again')+'</div>':'<div class="empty">Loading…</div>'}
 return masterHtml(master,kind,{q:registerSearch,gap:masterGap,bases:data.allBases,extra:allocatedTo,date:data.date});
}
async function loadMaster(){
 if(masterLoading||masterError)return;
 const who=liveSession?.userId;masterLoading=true;
 try{const m=await rpc('ct_master_data',{});if(liveSession?.userId===who&&data)master=m}
 catch(e){masterError=plain(e.message)}
 finally{masterLoading=false}
 // A page change that is still on its way must not be undone.
 if(data&&page==='registers'&&location.hash==='#registers')render();
}
async function editMaster(tab,id){
 // Always from the current record, so an old window never overwrites a newer change.
 master=await rpc('ct_master_data',{});
 const form=masterForm(master,tab,id,data.allBases),got=await ask(form);if(!got)return;
 const p=form.payload(got);
 if(form.askKind(got)){
  const kind=await ask({title:'What is this Wialon place?',message:'It is not used yet. Visits are recorded only after you say what it is.',ok:'Save',fields:[{id:'as',label:'Choose one',type:'choice',required:true,options:[{value:'loading',label:'Port, berth, shed or loading point'},{value:'customer',label:'Customer place'}]}]});
  if(!kind)return notify('Not saved.');p.other_as=kind.as;
 }
 await rpc('ct_master_save',{p});
 await fetchWorkspace(data.date,data.base);if(snap)loadSnap(true);
 notify(p.name+' is saved.');
}
/** Put a moving truck on the running allocation from an alert or an Ethos trip. */
async function assignJob(id,first=''){
 const t=data.trucks.find(x=>x.id===id);if(!t)return notify('This truck is not active. Check Master data.',true);
 const selected=truckCards(snap).find(x=>x.truck===id);
 const files=filesForTruck(id,data,snap,first);if(!files.length)return notify('No open Ethos job file was found. Press Refresh, or send the truck to the supervisor.',true);
 const line=data.lines.filter(l=>l.truck_id===id&&l.date===data.date).at(-1),driver=line?.driver_id||t.usual_driver_id||'',places=[{value:'',label:'Leave for dispatch'},...data.places.map(p=>({value:p.id,label:(onGps(p.id)?'📍 ':'')+p.name}))];
 const base=operating(id)?.base||data.base,got=await ask({title:'Assign a job to '+t.plate,message:(selected?.move?'Journey '+fmt(selected.move.started)+'. ':'')+'Call the driver first. The selected base takes responsibility for the truck. Dispatch completes the rest.',ok:'Assign job',fields:[
  {id:'file',label:'Job file (★ = likely, from this truck’s Ethos trips and past jobs)',type:'search',required:true,value:files[0].rank?files[0].value:'',options:files},
  {id:'driver',label:'Driver',type:'search',size:4,value:driver,options:[{value:'',label:'Not known yet'},...data.drivers.map(d=>({value:d.id,label:d.full_name}))]},
  {id:'from',label:'From',type:'search',size:4,value:'',options:places},{id:'to',label:'To',type:'search',size:4,value:'',options:places},
  {id:'base',label:'Operating base after assignment',type:'choice',value:base,required:true,options:data.bases.map(b=>({value:b.id,label:b.name}))},
  {id:'note',label:'What did the driver say?',type:'textarea',rows:2,required:true}]});
 if(!got)return;
 const p={base,...got,truck:id,journey:selected?.earlier?null:selected?.journey?.move_id,still_out:{}};
 for(let i=0;i<4;i++){
  const r=await rpc('ct_assign_job',{p});
  if(r?.ok){await fetchWorkspace(data.date,data.base);await loadSnap(true);notify(t.plate+' is on the '+name(data.allBases,p.base||base)+' allocation of '+r.date+' with '+p.file+'. Dispatch completes the other details.');return}
  if(!r?.still_out?.length)throw Error(msg(r));
  if(r.still_out.length)throw Error("Resolve prior work in Shift closing or continue the existing job first.");
 }
 throw Error('The older job is still open. Ask dispatch to check it.');
}
async function alertStep(a,id){
 const c=truckCards(snap).find(x=>x.truck===id);if(!c)return notify('This alert is already closed.');
 if(a==='approve-move'){
  const got=await ask({title:'Approve '+c.plate+' without a job',message:(c.move?'Journey '+fmt(c.move.started)+'. ':'')+'For fuel, workshop or yard. The alert closes and the approval is recorded with your name.',ok:'Approve',fields:[{id:'purpose',label:'Why is it moving?',type:'choice',required:true,options:[['Fuelling','Fuel'],['Workshop','Workshop'],['Yard movement','Yard'],['Inspection','Inspection'],['Repositioning','Going to another base']].map(([value,label])=>({value,label}))},{id:'hours',label:'Allowed for how many hours?',type:'number',step:'any',value:'2',required:true},{id:'note',label:'Note',type:'textarea',rows:2,required:true}],check:v=>Number(v.hours)>0&&Number(v.hours)<=24?'':'Enter up to 24 hours.'});
  if(!got)return;await rpc('ct_approve_movement',{p:{truck:id,journey:c.journey?.move_id,purpose:got.purpose,note:got.note,due:new Date(Date.now()+got.hours*3600000).toISOString()}});await loadSnap(true);return notify(c.plate+' is approved.');
 }
 const sup=a==='to-supervisor',got=await ask({title:(sup?'Send ':'Close ')+c.plate+(sup?' to the supervisor':''),message:sup?'The supervisor sees it at the top of Alerts and must answer within 30 minutes.':'Use this when you checked and nothing more is needed.',ok:sup?'Send':'Close alert',fields:[{id:'note',label:sup?'What did you find?':'What did you check?',type:'textarea',rows:2,required:true}]});
 if(!got)return;await rpc('ct_truck_cases',{p:{truck:id,op:sup?'supervisor':'checked',ids:caseIds(c),note:got.note}});await loadSnap(true);notify(c.plate+(sup?' is with the supervisor.':' is closed.'));
}
const allocatedTo=(field,id)=>[...new Set(data.lines.filter(l=>l.date===data.date&&l[field]===id).map(l=>field==='truck_id'?name(data.bases,l.base_id)+' · '+(l.slot==='day'?'whole day':l.slot+' shift'):name(data.trucks,l.truck_id,'plate')))].join(', ')||'—';
const inShift=(s,fn)=>{const was=shift;shift=s;try{return fn()}finally{shift=was}};
const days=d=>Math.max(0,Math.round((Date.parse(data.date)-Date.parse(d))/86400000));
const partyOf=w=>[w.customer||w.customer_name||w.ethos_customer,w.consignee||w.ethos_consignee].filter(Boolean).join(' → ')||'—';
const openSide=()=>(data.continuity?.side_work||[]).filter(w=>w.state==='open');
const receiptFor=s=>(data.continuity?.receipts||[]).find(r=>r.shift===s);
const shiftStarted=s=>Date.now()>=Date.parse(data.date+'T'+{'1st':'06:00','2nd':'15:30','3rd':'23:00'}[s]+':00+03:00');
function sidePanel(id,editable){
 const w=openSide().find(x=>x.truck_id===id);
 if(w)return '<div class="notice side"><b>Secondary work open</b> since '+esc(w.started_date)+' '+esc(w.started_shift)+' shift · '+esc(partyOf(w))+(w.route?' · '+esc(w.route):'')+'. The main job stays reserved.'+(editable?' '+action('side-finish','Finish secondary work','',false,'data-side="'+esc(w.id)+'" data-truck="'+esc(id)+'"'):'')+'</div>';
 return editable?'<div class="actions">'+action('side-start','Start secondary work','',false,'data-truck="'+esc(id)+'"')+'</div>':'';
}
function receiptPanel(s,editable){
 const carry=(data.handover?.carry||[]).filter(h=>h.target_shift===s),r=receiptFor(s);
 if(r)return '<div class="notice good">'+(r.supervisor_override?'Supervisor override by ':'Handover confirmed by ')+esc(r.confirmed_by_name||'staff')+' · '+esc(fmt(r.confirmed_at))+' · '+r.items.length+' truck(s)'+(r.note?' · '+esc(r.note):'')+'</div>';
 if(!carry.length||shiftState().closed)return '';
 const buttons=editable?action('receive','Confirm handover','primary')+(data.capabilities.reopen?action('override-receipt','Supervisor override','danger'):''):'';
 return '<div class="notice todo"><b>'+carry.length+' truck(s) handed over to this shift.</b> '+carry.map(h=>esc(name(data.trucks,h.truck_id,'plate'))+' '+badge(HANDOVER_STATES[h.state])).join(' ')+'<p>Confirm the incoming handover to save truck reports or close this shift.</p>'+buttons+'</div>';
}
function task(done,title,detail,button=''){return '<li class="task '+(done?'done':'')+'"><span class="mark" aria-hidden="true">'+(done?'✓':'!')+'</span><div><b>'+esc(title)+'</b><small>'+detail+'</small></div>'+button+'</li>'}
function drawNav(){
 let group='';$('nav').innerHTML=PAGES.filter(p=>data.pages[p.id]).map(p=>(p.group!==group?'<div class="navlabel">'+esc(group=p.group)+'</div>':'')+'<button type="button" data-page="'+p.id+'">'+esc(p.label)+'</button>').join('');
}
function menu(open){$('sidebar').classList.toggle('open',open);$('menu').setAttribute('aria-expanded',open);$('menu').textContent=open?'Close':'Menu'}
$('menu').addEventListener('click',()=>menu(!$('sidebar').classList.contains('open')));
/** Opens a page if the person has it; links from the two earlier sites still work. */
function openPage(p){
 if(p==='jobs'&&views.jobs?.tab==='review')views.jobs=freshState();
 const old=!Object.hasOwn(names,p)&&OLD_PAGES[p];if(p==='drivers')registerTab='drivers';if(p==='dataquality')registerTab='trackers';
 page=old||p;if(!Object.hasOwn(names,page))page='today';if(data&&!data.pages[page]){page='today';return false}return true;
}
// ---- Live trucks ----
let tripReview=null,reviewSeq=0;
async function refreshReview(){
 const seq=++reviewSeq,who=liveSession?.userId;
 tripReview=null;
 if(!data?.capabilities.review||!who)return;
 render();
 try{
  const result=await rpc('ct_trip_review',{});
  if(seq===reviewSeq&&liveSession?.userId===who)tripReview=review(result);
 }catch{if(seq===reviewSeq)tripReview={error:'Could not verify the current records. Check your access or retry.'}}
 if(seq===reviewSeq&&data&&page==='jobs')render();
}
async function loadSnap(force=false){
 if(!data||!tracks()||snapLoading||!force&&Date.now()-snapAt<55000)return;
 const who=liveSession?.userId,first=!snap;snapLoading=true;
 try{const s=await liveSnapshot();if(liveSession?.userId===who&&data){snap=s;snapError=''}}
 catch(e){if(liveSession?.userId===who){snapError=plain(e.message);if(e instanceof LiveAuthError){keep();liveForget();clearView();$('loginError').textContent=e.message}}}
 finally{snapLoading=false;snapAt=Date.now()}
 if(!data||saving)return;
 const typing=$('content').contains(document.activeElement)&&/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
 if((first||force||!typing)&&!access&&(page==='today'||page==='registers'||page==='reports'||TRACKING.includes(page)))render();
 if(truckOpen)openTruck(truckOpen);
}
setInterval(()=>{if(data&&!document.hidden&&(TRACKING.includes(page)||page==='today'))loadSnap()},60000);
function trackScreen(kind=page){
 if(!snap)return snapError?'<div class="empty">'+esc(snapError)+' '+action('track-refresh','Try again')+'</div>':'<div class="empty">Loading the trucks…</div>';
 snap.reviewAllowed=Boolean(data.capabilities.review&&snap.ethosAllowed);
 snap.review=snap.reviewAllowed?tripReview:null;
 snap.canAssign=data.capabilities.assign;snap.driverOf=t=>{const l=data.lines.filter(x=>x.truck_id===t.id&&x.date===data.date).at(-1),v=data.trucks.find(x=>x.id===t.id),who=data.drivers.find(x=>x.id===(l?.driver_id||v?.usual_driver_id));return who?{name:who.full_name,phone:who.phone}:null};
 return freshLine(snap,snapError)+(kind==='alerts'?pendingMatches(snap,data):'')+deskHtml(kind,snap)+trackingHtml(kind,snap,track());
}
async function deskAction(op,d){
 const p=await deskActionForm(op,d,snap,ask);
 if(!p)return;
 await rpc('ct_track_action',{p});
 await loadSnap(true);
 notify('Saved. Automatic checks refresh every minute.');
}
const PLACE_KINDS=[['customer','Customer (waiting time is counted)'],['loading','Port, rail or loading point'],['yard','Our yard'],['border','Border'],['other','Other / not used']].map(([value,label])=>({value,label}));
async function editPlace(id,makeCustomer){
 const g=[...snap.qualityGeofences,...snap.otherPlaces].find(x=>x.id===id);if(!g)return notify('This place is no longer listed. Press Refresh.',true);
 const customer=v=>v.kind==='customer';
 const got=await ask({title:g.name,message:'This name comes from Wialon. Your answers apply to every truck at this place.'+(g.mapping==='Ambiguous'?' It is linked to more than one customer; choose the right one.':''),ok:'Save',fields:[
  {id:'kind',label:'What is this place?',type:'choice',required:true,value:makeCustomer?'customer':g.siteType,options:PLACE_KINDS},
  {id:'client',label:'Customer',type:'search',value:g.clientId,options:v=>customer(v)?[{value:'',label:'Not decided yet'},...(data.clients||[]).map(c=>({value:c.id,label:c.name}))]:[{value:'',label:'Not needed'}]},
  {id:'hours',label:'Free hours here (empty = the customer’s usual free time)',type:'number',step:'any',value:g.ownHours==null?'':String(g.ownHours)}],
  check:v=>!customer(v)?'':v.hours!==''&&!(Number(v.hours)>=0&&Number(v.hours)<=240)?'Free hours must be from 0 to 240.':v.hours!==''&&!v.client?'Choose the customer before the free hours.':''});
 if(!got)return;
 const yes=customer(got);
 await rpc('ct_customer_place',{p:{site:id,kind:got.kind,client:yes?got.client:'',hours:yes?got.hours:'',seen:{kind:g.siteType,client:g.clientId,hours:g.ownHours}}});
 await loadSnap(true);notify(g.name+' is saved.');
}
async function placeAction(a,id){
 if(a==='place-edit')return editPlace(id);
 const got=await ask({title:'Add a customer place',message:'Choose a place that already exists in Wialon. A new place must first be drawn in Wialon; it appears here after the next sync.',ok:'Next',fields:[{id:'place',label:'Wialon place',type:'search',required:true,options:snap.otherPlaces.map(g=>({value:g.id,label:g.name}))}]});
 if(got)await editPlace(got.place,true);
}
let truckOpen='';
function closeTruck(){truckOpen='';$('truckPanel')?.remove()}
function openTruck(id){
 const t=data.trucks.find(x=>x.id===id);if(!t)return;
 const lines=data.lines.filter(l=>l.truck_id===id&&l.date===data.date&&l.base_id===data.base),l=lines.at(-1),w=(data.continuity?.open_work||[]).find(x=>x.truck_id===id);
 const today=lines.map(x=>{const j=data.jobs.find(q=>q.id===x.job_id);return [j&&jobClientName(j),j&&name(data.places,j.from_place_id)+' → '+name(data.places,j.to_place_id),x.job_file].filter(Boolean).join(' · ')});
 if(!today.length&&w)today.push(['Carried forward',partyOf(w),w.from_place,w.to_place,w.job_file].filter(Boolean).join(' · '));
 const at=snap?.trucks.find(x=>x.id===id),can=data.capabilities,report=can.enter&&data.pages.shift&&inShift(defaultShift(),()=>shiftContext().all.some(x=>x.truck_id===id));
 const html=truckHtml({truck:t,driver:name(data.drivers,l?.driver_id||t.usual_driver_id,'full_name'),trailer:name(data.trailers,l?.trailer_id||t.usual_trailer_id,'plate'),base:name(data.allBases,l?.base_id||operating(id)?.base||(w?data.base:t.base_id)),date:data.date,today,open:w?.since,snap,tracking:tracks(),
  buttons:(report?action('goto','Report this truck','primary',false,'data-to="shift" data-shift="'+defaultShift()+'" data-truck="'+esc(id)+'"'):'')+(at?.lat!=null&&data.pages.map?action('truck-map','Show on map','',false,'data-truck="'+esc(id)+'"'):'')});
 let d=$('truckPanel');if(!d){d=document.createElement('dialog');d.id='truckPanel';d.className='panel';d.setAttribute('aria-label','Truck '+t.plate);d.addEventListener('close',closeTruck);d.addEventListener('click',e=>{if(e.target===d)closeTruck()});$('workspace').append(d)}
 d.innerHTML=html;if(!d.open)d.showModal();truckOpen=id;loadSnap();
}
/** On a phone each table row becomes a card with its column names; a registration opens the truck. */
function finishTables(root){
 const plates=new Map(data.trucks.map(t=>[t.plate,t.id]));
 for(const t of root.querySelectorAll('table')){
  const heads=[...t.querySelectorAll('thead th')].map(x=>x.textContent);
  for(const tr of t.querySelectorAll('tbody tr'))[...tr.children].forEach((td,i)=>{
   if(tr.children.length===heads.length)td.dataset.label=heads[i];
   const n=td.firstChild,id=n?.nodeType===3&&plates.get(n.data.trim());if(id){const b=document.createElement('button');b.type='button';b.className='plate';b.dataset.action='truck';b.dataset.truck=id;b.textContent=n.data.trim();n.replaceWith(b,' ')}
  });
 }
}
$('find').addEventListener('input',()=>{
 const q=$('find').value.toLowerCase().replace(/\s+/g,''),out=[],seen=new Set(),add=(id,label,hint)=>{const k=id+label;if(id&&!seen.has(k)&&out.length<8){seen.add(k);out.push('<button type="button" data-action="truck" data-truck="'+esc(id)+'"><b>'+esc(label)+'</b><small> '+esc(hint)+'</small></button>')}},hit=v=>String(v||'').toLowerCase().replace(/\s+/g,'').includes(q);
 if(q.length>1&&data){
  for(const t of data.trucks)if(hit(t.plate))add(t.id,t.plate,name(data.drivers,t.usual_driver_id,'full_name'));
  for(const d of data.drivers)if(hit(d.full_name)){const id=data.lines.find(l=>l.date===data.date&&l.driver_id===d.id)?.truck_id||data.trucks.find(t=>t.usual_driver_id===d.id)?.id;if(id)add(id,d.full_name,name(data.trucks,id,'plate'))}
  for(const l of data.lines)if(hit(l.job_file))add(l.truck_id,name(data.trucks,l.truck_id,'plate'),l.job_file);
  for(const j of snap?.jobs||[])if(hit(j.reference)||hit(j.customer))add(j.truck,j.truckPlate,fileText(j.reference)+' · '+j.customer);
 }
 $('found').innerHTML=out.join('')||(q.length>1?'<p>Nothing found.</p>':'');$('found').hidden=q.length<2;
});
document.addEventListener('click',e=>{if(!e.target.closest('.find'))$('found').hidden=true;if(!e.target.closest('#sidebar,#menu'))menu(false)});
function todayScreen(){
 const b=baseObj(),caps=data.capabilities,live=currentShift(),current=b.has_shifts&&data.date===live.date?live.shift:'',open=data.continuity?.open_work||[],side=openSide(),tasks=[];
 const go=goButton;
 if(data.date!==operationalDate())tasks.push(task(false,'You are viewing '+data.date,'The current working day is '+operationalDate()+'.',action('goto-now','Go to today')));
 for(const [key,d] of drafts)if(d.editing){const [day,base,s]=key.split('|');tasks.push(task(false,'Unsaved allocation',esc(day+' · '+name(data.allBases,base)+' · '+slotName(s)),action('open-draft','Open','',false,'data-draft="'+esc(key)+'" data-to="allocation"')))}
 for(const [key,x] of shiftStates){const n=new Set([...Object.keys(x.edits||{}),...Object.keys(x.handoverEdits||{})]).size;if(n){const [day,base,s]=key.split('|');tasks.push(task(false,n+' unsaved truck report(s)',esc(day+' · '+name(data.allBases,base)+' · '+slotName(s)),action('open-draft','Open','',false,'data-draft="'+esc(key)+'" data-to="shift"')))}}
 const saved=data.saves.length,lines=data.lines.filter(l=>l.date===data.date&&l.base_id===data.base);
 const drivers=new Map(lines.map(l=>[l.truck_id,l.driver_id])),planned=drivers.size;
 for(const w of stillOut(data,'day'))if(!drivers.has(w.truck_id))drivers.set(w.truck_id,w.driver||w.plan?.driver_id);
 for(const t of data.fleet||[])if(t.carry&&!drivers.has(t.id))drivers.set(t.id,undefined);
 const continuing=drivers.size-planned,noDriver=[...drivers.values()].filter(v=>v!==undefined&&!v).length;
 tasks.push(task(saved>0,saved?'Allocation saved':continuing?'Continuing work · no new plan saved':'No allocation saved for this day',
  esc(drivers.size+' trucks · '+planned+' on the plan · '+continuing+' continuing'+(noDriver?' · '+noDriver+' without a driver':'')),go('allocation','Open allocation')));
 const added=data.jobs.filter(j=>j.date===data.date&&j.base_id===data.base&&j.tracking_by).map(j=>({...j,trucks:data.lines.filter(l=>l.job_id===j.id)})).filter(j=>j.trucks.length&&missingOf(j).length);
 if(added.length&&caps.allocate)tasks.push(task(false,added.length+(added.length===1?' truck':' trucks')+' added by tracking: complete the details',added.map(j=>esc(j.trucks.map(t=>name(data.trucks,t.truck_id,'plate')).join(', ')+' needs '+missingOf(j).join(', '))).join('<br>'),action('added-open','Open allocation','',false,'data-value="'+esc(added[0].slot)+'"')));
 let reported='';
 if(data.date<=data.today)for(const s of b.has_shifts?SHIFTS.filter(shiftStarted):['Day'])inShift(s,()=>{
  const c=shiftContext(),missing=c.all.filter(t=>b.has_shifts?!c.state.handover[t.truck_id]:!c.state.records[t.truck_id]?.length&&!c.carry.some(l=>l.truck_id===t.truck_id)),n=c.all.length;
  if(!n&&s!==current)return;
  if(s===current||s==='Day')reported=(n-missing.length)+' / '+n;
  const pending=b.has_shifts&&!receiptFor(s)&&c.handoverCarry.length>0&&!c.state.closed;
  if(pending)tasks.push(task(false,'Confirm the handover to the '+s+' shift',esc(c.handoverCarry.length+' truck(s) carried forward'),go('shift','Review','data-shift="'+s+'"')));
  const ended=b.has_shifts&&Date.now()>=shiftEnd(data.date,s);
  const plates=missing.slice(0,8).map(t=>esc(name(data.trucks,t.truck_id,'plate'))).join(', ')+(missing.length>8?' and '+(missing.length-8)+' more':'');
  tasks.push(task(c.state.closed||!pending&&!missing.length&&!ended,(s==='Day'?'Day report':s+' shift')+': '+(c.state.closed?'closed':pending?'handover pending':missing.length?missing.length+' of '+n+' trucks have no report':ended?'ready to close':'all trucks reported'),missing.length?plates:esc(n+' trucks'),go('shift',missing.length?'Report trucks':'Open','data-shift="'+s+'"')));
 });
 const y=yesterdayReport?.rows.find(o=>o.base_id===data.base);
 if(y&&Number(y.totals.expected))tasks.unshift(task(!!y.signed&&!y.changed,y.changed?'Yesterday’s report changed after signing':y.signed?'Yesterday’s report is signed':'Sign yesterday’s report (due 09:00)',esc(y.totals.trips+' trips'+(Number(y.totals.missing)?' · '+y.totals.missing+' with no report':'')+(y.signed||!y.blockers.length?'':' · '+y.blockers.join(' '))),action('daily-go','Open report','',false,'data-date="'+yesterdayReport.date+'"')));
 tasks.push(task(!open.length&&!side.length,open.length||side.length?(open.length+side.length)+' unfinished job(s)':'No unfinished jobs from earlier days',open.length?esc(open.slice(0,8).map(w=>w.plate).join(', ')+(open.length>8?' and '+(open.length-8)+' more':'')):'',open.length||side.length?go('unfinished','Open list'):''));
 tasks.sort((a,b)=>a.includes('class="task done')-b.includes('class="task done'));
 const big=(p,label,value,warn)=>data.pages[p]&&snap?'<button type="button" class="metric '+(warn?'warn':'')+'" data-page="'+p+'"><small>'+label+'</small><strong>'+value+'</strong></button>':'';
 return (snap&&data.pages.alerts?centre(snap,ctGroup,ctLimit,b,snapError):'')+'<div class="metrics"><div class="metric"><small>'+(current?'Current shift':'Reporting')+'</small><strong>'+esc(current?current+' shift':b.has_shifts?data.date:'Whole day')+'</strong><small>'+esc(current?SHIFT_TIMES[current]:'')+'</small></div><div class="metric"><small>Trucks reported now</small><strong>'+esc(reported||'—')+'</strong></div>'+(data.pages.unfinished?'<button type="button" class="metric '+(open.length?'warn':'')+'" data-page="unfinished"><small>Unfinished jobs</small><strong>'+(open.length+side.length)+'</strong></button>':'')+(snap?big('map','Trucks moving',snap.trucks.filter(t=>t.status==='Moving').length)+big('delays','Late at customers',snap.trucks.filter(late).length,snap.trucks.some(late))+big('alerts','Open cases',(snap.desk?.cases||[]).filter(c=>!c.closed).length)+big('alerts','Live alerts',alerts(snap).filter(a=>a.kind==='act').reduce((n,a)=>n+a.rows.length,0)):'')+'</div><h2>To do</h2><ul class="tasks">'+tasks.join('')+'</ul>';
}
const goButton=(p,label,extra='')=>data.pages[p]?action('goto',label,'',false,'data-to="'+p+'" '+extra):'';
function unfinishedScreen(){
 const open=data.continuity?.open_work||[],side=openSide(),go=goButton,caps=data.capabilities,live=currentShift(),current=baseObj().has_shifts&&data.date===live.date?live.shift:'';
 if(!open.length&&!side.length)return '<div class="empty">No earlier work carried into '+esc(data.date)+' at '+esc(baseObj().name)+'.</div>';
 return (open.length?'<h2>Unfinished jobs from earlier days</h2><p class="muted">Review only. Record work and resolve the job in Shift closing.</p><div class="tablewrap"><table><thead><tr><th>Truck</th><th>Since</th><th>Client / consignee</th><th>Route</th><th>Driver</th><th>Last status</th><th>Notes</th><th></th></tr></thead><tbody>'+open.map(w=>'<tr><td>'+esc(w.plate)+'</td><td>'+esc(w.since)+' <small>'+days(w.since)+' day(s)</small></td><td>'+esc(partyOf(w))+(w.job_file?'<small> '+esc(w.job_file)+'</small>':'')+'</td><td>'+esc((w.from_place||'—')+' → '+(w.to_place||'—'))+'</td><td>'+esc(w.driver||'—')+'</td><td>'+(w.on_road?badge(w.state==='standby'?'Standby · journey open':'On the road','warn'):w.state?badge(HANDOVER_STATES[w.state],['breakdown','waiting_fuel'].includes(w.state)?'warn':''):badge('No status reported','warn'))+(w.lines>1?' '+badge(w.lines+' open lines · review','warn'):'')+(w.planned?' '+badge('Also on this day’s plan'):'')+'</td><td>'+esc(w.remarks||'')+'</td><td>'+go('shift','Open shift report','data-shift="'+defaultShift()+'" data-truck="'+esc(w.truck_id)+'"')+'</td></tr>').join('')+'</tbody></table></div>':'')
 +(side.length?'<h2>Secondary work still open</h2><div class="tablewrap"><table><thead><tr><th>Truck</th><th>Started</th><th>Client / consignee</th><th>Route / work</th><th>Notes</th><th></th></tr></thead><tbody>'+side.map(w=>'<tr><td>'+esc(w.plate)+'</td><td>'+esc(w.started_date+' · '+w.started_shift)+'</td><td>'+esc(partyOf(w))+'</td><td>'+esc(w.route||'—')+'</td><td>'+esc(w.remarks||'')+'</td><td>'+go('shift','Open truck','data-truck="'+esc(w.truck_id)+'" '+(current?'data-shift="'+current+'"':''))+'</td></tr>').join('')+'</tbody></table></div>':'');
}
// ---- WhatsApp report: paste, review every truck, save ----
function pasteScreen(){
 const top='<div class="toolbar"><h2>Paste a WhatsApp report</h2><div>'+action('paste-close','Back to shift')+'</div></div>';
 if(!paste.reports)return top+'<label>Copy the report message in WhatsApp and paste it here. Several messages are fine.<textarea id="pasteText" rows="12" placeholder="DATE 22/12/2026 REPORT\nMSC CONTAINERS\n1st shift\nKDX 000A = 2 trips">'+esc(paste.text)+'</textarea></label><div class="actions">'+action('paste-read','Read report','primary')+'</div><p class="muted">Nothing is saved until you check each truck and press Save.</p>';
 const state=shiftState();
 return top+paste.reports.map((r,ri)=>{
  const same=(!r.date||r.date===data.date)&&(!r.shift||!baseObj().has_shifts||r.shift===shift),said=r.totalTrips??r.totalContainers;
  const head='<div class="jobhead"><h2>'+esc(r.title||'Shift report')+'</h2><span>'+esc((r.date||'No date')+' · '+(r.shift?r.shift+' shift':'no shift'))+' '+(r.agrees===null?badge('No total in message'):r.agrees?badge('Total matches: '+said,'good'):badge('Message says '+said+', lines add up to '+r.readTrips,'warn'))+'</span></div>';
  if(r.kind==='allocation')return '<article class="job">'+head+'<div class="jobbody"><p>This is an allocation list, not a trip report. In Truck allocation, use “Add several trucks” and paste it there.</p></div></article>';
  if(!same)return '<article class="job">'+head+'<div class="jobbody"><p>This report is for another date or shift than the one open ('+esc(data.date+' · '+shift)+').</p>'+action('paste-scope','Open '+(r.date||data.date)+' · '+(r.shift||shift),'primary',false,'data-report="'+ri+'"')+'</div></article>';
  const warn=!r.date||!r.shift&&baseObj().has_shifts?'<div class="notice error">The message has no '+(!r.date?'date':'shift')+'. It will be saved to '+esc(data.date+' · '+slotName(shift))+'. Check that this is right.</div>':'';
  const rows=r.rows.map((w,wi)=>{
   const a='data-report="'+ri+'" data-prow="'+wi+'"',had=(state.records[w.truck_id]||[]).filter(x=>x.mode==='worked').length;
   return '<tr class="'+(w.use?'':'skip')+'"><td><input type="checkbox" aria-label="Include '+esc(w.plate)+'" '+a+' data-pfield="use" '+(w.use?'checked':'')+'></td><td>'+(w.known?esc(name(data.trucks,w.truck_id,'plate')):'<small>'+esc(w.plate)+' not found</small>'+select('data-search="Truck" aria-label="Truck" '+a+' data-pfield="truck_id"',data.trucks,w.truck_id,'Choose truck','plate'))+(had?'<small>'+had+' line(s) already saved</small>':'')+'</td><td><input type="number" min="0" aria-label="Trips" '+a+' data-pfield="trips" value="'+esc(w.trips??'')+'">'+(w.trips===0?'<select aria-label="NIL reason" '+a+' data-pfield="nil_reason">'+opt('','NIL reason…',w.nil_reason)+NIL_REASONS.map(x=>opt(x,capital(x),w.nil_reason)).join('')+'</select>':'')+'</td><td><input type="number" min="0" aria-label="Units" '+a+' data-pfield="units" value="'+esc(w.units??'')+'"></td><td><select aria-label="Unit type" '+a+' data-pfield="unit_type">'+opt('','—',w.unit_type)+['containers','coils','bags'].map(x=>opt(x,capital(x),w.unit_type)).join('')+'</select></td><td>'+(baseObj().has_shifts?'<select aria-label="Status at handover" '+a+' data-pfield="state">'+opt('','Choose…',w.state)+Object.entries(HANDOVER_STATES).filter(([k])=>k!=='available').map(([k,v])=>opt(k,v,w.state)).join('')+'</select>':'—')+'</td><td><input aria-label="Notes" '+a+' data-pfield="note" value="'+esc(w.note||'')+'">'+(w.error?'<small class="alert">'+esc(w.error)+'</small>':'')+'</td></tr>';
  }).join('');
  return '<article class="job">'+head+'<div class="jobbody">'+warn+(r.unread.length?'<div class="notice">Not read, please check: '+esc(r.unread.join(' / '))+'</div>':'')+(baseObj().has_shifts?'<label class="inline">Set the handover status for all trucks<select data-report="'+ri+'" data-pall>'+opt('','Choose…','')+Object.entries(HANDOVER_STATES).filter(([k])=>k!=='available').map(([k,v])=>opt(k,v,'')).join('')+'</select></label>':'')+'<div class="tablewrap"><table><thead><tr><th>Use</th><th>Truck</th><th>Trips</th><th>Units</th><th>Unit type</th><th>Status at handover</th><th>Notes</th></tr></thead><tbody>'+rows+'</tbody></table></div><div class="actions">'+action('paste-save','Save '+r.rows.filter(w=>w.use).length+' line(s)','primary',!r.rows.some(w=>w.use),'data-report="'+ri+'"')+'</div></div></article>';
 }).join('')+'<div class="actions">'+action('paste-again','Paste another report')+'</div>';
}
function preparePaste(){
 const state=shiftState();
 for(const r of paste.reports)for(const w of r.rows){
  if(w.ready)continue;w.ready=true;w.known=!!w.truck_id;w.truck_id||=w.suggest;w.nil_reason||='';
  // A truck that already has trips in this shift starts unticked, so pasting twice cannot double the count.
  w.use=w.known&&!(state.records[w.truck_id]||[]).some(x=>x.mode==='worked');
  w.state=state.handover[w.truck_id]?.state||'';
 }
}
async function savePaste(r){
 const state=shiftState(),groups=new Map();
 for(const w of r.rows.filter(w=>w.use)){
  w.error='';
  if(!w.truck_id)w.error='Choose the truck.';
  else if(w.trips==null||w.trips==='')w.error='Enter the trips, or 0 for NIL.';
  else if(Number(w.trips)===0&&!w.nil_reason)w.error='Choose the NIL reason.';
  else if(baseObj().has_shifts&&!w.state)w.error='Choose the status at handover.';
  else if(state.edits[w.truck_id]||state.handoverEdits[w.truck_id])w.error='This truck has unsaved edits in the shift page. Save or discard them first.';
  if(!w.error){if(!groups.has(w.truck_id))groups.set(w.truck_id,[]);groups.get(w.truck_id).push(w)}
 }
 let saved=0;
 for(const [id,ws] of groups){
  const rows=[...(state.records[id]||[]),...ws.map(w=>({...blankTrip(w.unit_type),mode:Number(w.trips)===0?'nil':'worked',trips:Number(w.trips),units:w.units??'',nil_reason:Number(w.trips)===0?w.nil_reason:'',remarks:[r.title,w.note].filter(Boolean).join(' · ')}))];
  const problems=validateTrips(rows,state.records,id,true);
  if(problems.length){ws.forEach(w=>w.error=problems.join(' '));continue}
  const at=ws.at(-1).state;
  try{await persistTrip(id,rows,{records:state.records,handover:state.handover,handoverEdits:at?{[id]:{...state.handover[id],state:at}}:{}},false);saved+=ws.length;r.rows=r.rows.filter(w=>!ws.includes(w))}
  catch(e){ws.forEach(w=>w.error=e.message)}
 }
 return saved;
}
// ---- Staff accounts ----
const roleOf=u=>roleFor(levelsOf(u.permissions,u.pages),u.permissions.includes('any_date'));
function staffScreen(){
 if(!data.capabilities.staff)return '<div class="empty">Only an administrator can manage staff accounts.</div>';
 if(access)return accessScreen();
 if(!staffList)return '<div class="empty">Loading…</div>';
 return '<div class="toolbar"><small>'+staffList.filter(u=>u.active).length+' active account(s)</small>'+action('staff-add','+ Add staff member','primary')+'</div><div class="tablewrap"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Bases</th><th>Status</th><th></th></tr></thead><tbody>'+staffList.map(u=>'<tr><td>'+esc(u.full_name||'—')+'</td><td>'+esc(u.email)+'</td><td>'+esc(ROLES[roleOf(u)]?.label||(u.permissions.length?'Custom':'—'))+'</td><td>'+esc(u.all_bases?'All bases':u.bases.map(b=>name(data.allBases,b)).join(', ')||'—')+'</td><td>'+(!u.ready?badge('Set-up not finished','warn'):!u.active?badge('Switched off','warn'):u.must_change_password?badge('Temporary password'):badge('Active','good'))+'</td><td><div class="actions">'+action('staff-edit',u.ready?'Edit':'Finish set-up','',false,'data-user="'+esc(u.id)+'"')+(u.id===liveSession.userId?'':action('staff-reset','Reset password','',false,'data-user="'+esc(u.id)+'"'))+'</div></td></tr>').join('')+'</tbody></table></div>'+storageHtml(storage);
}
let storage=null,storageBusy=false;
async function loadStorage(){if(storageBusy||!data?.capabilities.staff)return;storageBusy=true;try{storage=await rpc('ct_storage_status',{})}catch{storage={failed:true}}finally{storageBusy=false}if(['staff','today'].includes(page)&&!access&&!saving)render()}
async function downloadBackup(source){
 const say=t=>notify(t),made=await collect(source,rpc,(i,n)=>say('Making the backup file… '+i+' of '+n+'. Keep this page open.'));
 const file=await pack(made.text),link=document.createElement('a'),url=URL.createObjectURL(file);
 link.href=url;link.download='auto-trucks-'+(source==='live'?'backup-'+new Date().toLocaleDateString('en-CA',{timeZone:'Africa/Nairobi'}):source.replaceAll('_','-'))+'.json.gz';link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
 const kept=await ask({title:'Is the file in your downloads?',message:link.download+' · '+made.rows.toLocaleString('en')+' records. Move it to your company Google Drive now.',ok:'Yes, I have it',cancel:'No'});
 if(!kept)return notify('The backup was not recorded. Download it again when you are ready.');
 await rpc('ct_backup_done',{p:{source,tables:made.tables,rows:made.rows,bytes:file.size}});
 notify('Backup recorded. Keep the file in your company Google Drive.');await loadStorage();
}
async function loadStaff(){try{staffList=await rpc('ct_staff_list',{})}catch(e){staffList=[];notify(e.message,true)}if(page==='staff')render()}
async function staffService(body){
 const token=await liveEnsureToken();
 const res=await fetch(LIVE_CONFIG.url+'/functions/v1/staff-accounts',{method:'POST',headers:{apikey:LIVE_CONFIG.publishableKey,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)});
 const out=await res.json().catch(()=>null);if(!res.ok||!out?.password)throw Error(out?.error||'The account service is unavailable.');return out;
}
const showPassword=(who,password)=>ask({title:'Temporary password for '+who,message:'Give it to them privately. It is shown only now, and they must change it when they sign in.',ok:'Done',cancel:'',fields:[{id:'p',label:'Temporary password',value:password}]});
/** The administrator's page-by-page choice for one person. A role is only a starting point. */
function editStaff(u){
 const fresh=!u||!u.permissions.length&&!u.pages?.length;
 access={user:u||null,id:u?.id||'',own:u?.id===liveSession.userId,password:'',full_name:u?.full_name||'',email:u?.email||'',levels:fresh?{today:'see'}:levelsOf(u.permissions,u.pages),anyDate:!!u?.permissions.includes('any_date'),bases:u?.all_bases?['*']:[...(u?.bases||[])],active:!u||!u.ready||u.active};
 render();window.scrollTo(0,0);
}
function accessScreen(){
 const a=access,role=roleFor(a.levels,a.anyDate),off=a.own?'disabled':'';let group='';
 const radio=(field,value,label,on,extra='',dis='')=>'<label class="pick"><input type="radio" name="'+field+extra+'" data-acc="'+field+'" data-key="'+extra+'" value="'+esc(value)+'" '+(on?'checked':'')+' '+dis+'><span>'+esc(label)+'</span></label>';
 const seen=PAGES.filter(p=>a.levels[p.id]);
 return '<div class="toolbar"><h2>'+(a.user?esc(a.user.full_name||a.user.email):'New staff member')+'</h2>'+action('staff-back','Back to the list')+'</div><div class="access"><div>'
 +'<section class="card"><div class="fields"><label>Full name<input data-acc="full_name" value="'+esc(a.full_name)+'"></label><label>Email address<input type="email" data-acc="email" value="'+esc(a.email)+'" '+(a.id?'disabled':'')+'></label>'+(a.user&&!a.own?'<label>Account<select data-acc="active">'+opt('on','Can sign in',a.active?'on':'off')+opt('off','Switched off',a.active?'on':'off')+'</select></label>':'')+'</div><h3>Bases</h3><div class="picks">'+[{id:'*',name:'All bases'},...data.allBases].map(b=>'<label class="pick"><input type="checkbox" data-acc="base" value="'+esc(b.id)+'" '+(a.bases.includes(b.id)?'checked':'')+'><span>'+esc(b.name)+'</span></label>').join('')+'</div></section>'
 +'<section class="card"><h3>Start from a role</h3>'+(a.own?'<p class="muted">You cannot change your own pages, so that you never lock yourself out.</p>':'')+'<div class="picks roles">'+Object.entries(ROLES).map(([k,r])=>'<label class="pick"><input type="radio" name="role" data-acc="role" value="'+k+'" '+(role===k?'checked':'')+' '+off+'><span>'+esc(r.label)+'<small>'+esc(r.hint)+'</small></span></label>').join('')+'</div></section>'
 +'<section class="card"><h3>Then choose each page</h3>'+PAGES.filter(p=>p.levels.length>1).map(p=>(p.group!==group?'<h4>'+esc(group=p.group)+'</h4>':'')+'<div class="pagerow"><b id="pg-'+p.id+'">'+esc(p.label)+'</b><div class="picks" role="radiogroup" aria-labelledby="pg-'+p.id+'">'+p.levels.map(l=>radio('level',l,levelName(p,l),(a.levels[p.id]||'')===l,p.id,off)).join('')+'</div></div>').join('')
 +'<label class="choice"><input type="checkbox" data-acc="anyDate" '+(a.anyDate?'checked':'')+' '+off+'><span>Can change any date<small>Without this, only yesterday, today and tomorrow.</small></span></label></section></div>'
 +'<aside class="card seen" aria-live="polite"><h3>What '+esc(a.full_name||'this person')+' will see</h3><ul>'+seen.map(p=>'<li>'+esc(p.label)+(a.levels[p.id]==='work'?' '+badge('can work','good'):'')+'</li>').join('')+'</ul><p class="muted">'+(PAGES.length-seen.length?'Hidden: '+esc(PAGES.filter(p=>!a.levels[p.id]).map(p=>p.label).join(', '))+'.':'Nothing is hidden.')+'</p>'+action('staff-save','Save','primary')+'</aside></div>';
}
async function saveAccess(){
 const a=access,name=a.full_name.trim();
 if(!name)return notify('Enter the full name.',true);if(!a.bases.length)return notify('Choose at least one base.',true);
 if(!a.own&&!PAGES.some(p=>p.id!=='today'&&a.levels[p.id]))return notify('Choose a role or at least one page.',true);
 if(!a.id){const made=await staffService({action:'create',email:a.email});a.id=made.id;a.password=made.password}
 const rights=a.own?{permissions:a.user.permissions,pages:a.user.pages}:permissionsFor(a.levels,a.anyDate),temporary=a.password;
 try{await rpc('ct_staff_save',{p:{id:a.id,full_name:name,...rights,all_bases:a.bases.includes('*'),bases:a.bases.filter(b=>b!=='*'),active:a.active,temporary_password:!!temporary||!!a.temporary}})}
 finally{if(temporary){a.password='';a.temporary=true;await showPassword(name,temporary)}}
 access=null;staffList=null;notify(name+' is saved.'+(a.active?' The change applies the next time they open or reload the system.':''));
}
// ---- Daily management report ----
const addDays=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
function dailyScreen(){
 if(!daily||daily.loading)return '<div class="empty">Working out the figures…</div>';
 if(daily.error)return '<div class="empty">'+esc(daily.error)+'</div>';
 return dailyHtml({d:daily.report,overview:daily.overview,baseName:baseObj().name,view:dailyView,open:dailyOpen,canReport:data.capabilities.enter});
}
async function loadDaily(){
 const of=data,mine=daily={loading:true};
 try{const [report,overview]=await Promise.all([rpc('ct_daily_report',{p_base:of.base,p_date:of.date}),of.bases.length>1?rpc('ct_daily_overview',{p_date:of.date}):[]]);if(daily===mine)daily={report,overview}}
 catch(e){if(daily===mine)daily={error:/Not authorized/.test(e.message)?'Your account cannot open the daily report for this day.':e.message}}
 if(data===of&&page==='daily')render();
}
// The supervisor is reminded on the Today page until yesterday is signed.
async function loadYesterday(){
 if(!data.capabilities.reopen||data.date!==operationalDate())return;
 const of=data,date=addDays(of.date,-1);yesterdayReport={date,rows:[]};
 try{const rows=await rpc('ct_daily_overview',{p_date:date});if(data===of){yesterdayReport={date,rows};if(page==='today')render()}}catch{/* a reminder only */}
}
async function signDaily(){
 const d=daily.report,last=d.versions[0],missing=Number(d.live.totals.missing);
 const got=await ask({title:last?'Sign a corrected report':'Sign the daily report',message:baseObj().name+' · '+longDate(d.live.date)+' · '+d.live.totals.trips+' trips. '+(last?'Version '+last.version+' stays on record. '+d.changes.length+' truck answer(s) changed.':'You confirm that these figures are complete and correct.'),ok:'Sign report',fields:[
  ...(last?[{id:'reason',label:'Reason for the correction',required:true}]:[]),{id:'note',label:missing?'Explain the '+missing+' truck shift(s) with no report':'Note for management (optional)',type:'textarea',required:missing>0}]});
 if(!got)return;
 busy(true);notify('Signing…');
 try{const out=await rpc('ct_sign_daily_report',{p:{base_id:data.base,date:data.date,fingerprint:d.live.fingerprint,...got}});notify('Signed. This is version '+out.version+'.')}
 catch(e){notify(e.message,true)}
 busy(false);daily=null;render();
}
async function shareDaily(){
 const text=summaryText({d:daily.report,baseName:baseObj().name});
 const got=await ask({title:'WhatsApp summary',message:'Check it, then copy and paste it into the group. Nothing is sent from here.',ok:'Copy text',cancel:'Close',fields:[{id:'text',label:'Summary',type:'textarea',rows:14,value:text}]});
 if(!got)return;
 try{await navigator.clipboard.writeText(got.text);notify('Summary copied. Paste it into WhatsApp.')}catch{notify('The browser did not allow copying. Open the summary again, select the text and copy it.',true)}
}
// A job note is separate from each truck's dispatch remarks.
let showTruckRemarks=false;
function reportRows(){
 if(page==='reports'&&controlReport())return reportData(reportKind,ctReport);
 if(TRACKING.includes(page)||page==='registers')return trackingRows(page==='registers'?registerTab:page,snap,track());
 if(reportKind==='gps'&&page==='reports')return trackingRows('km',snap,track());
 if(page==='daily')return csvRows(daily.report.versions.find(v=>String(v.version)===dailyView)?.report||daily.report.live);
 if(reportKind==='allocation'){
  const groups=groupsFrom(data,data.date,data.base,slot);
  const planned=new Set(groups.flatMap(j=>j.trucks.map(t=>t.truck_id)));
  return {headers:['Client (Ethos)','Consignee','Job type','From','To','Job file','Truck','Trailer','Driver','Status','Remarks'],rows:groups.flatMap(j=>j.trucks.filter(t=>t.truck_id).map(t=>[jobClientName(j),consigneeName(j),name(data.types,j.job_type_id),name(data.places,j.from_place_id),name(data.places,j.to_place_id),t.file===NO_FILE?'No job file created':t.file===PENDING_FILE?'Pending confirmation':t.file||'Not selected',name(data.trucks,t.truck_id,'plate'),name(data.trailers,t.trailer_id,'plate'),name(data.drivers,t.driver_id,'full_name'),name(data.statuses,t.truck_status_id||j.status_id),showTruckRemarks?t.remarks||'':''])).concat(stillOut(data,slot).filter(w=>!planned.has(w.truck_id)).map(w=>[w.customer||'—',w.consignee||'—',w.plan?name(data.types,w.plan.job_type_id):'—',w.from_place||'—',w.to_place||'—',w.job_file||'—',w.plate,'—',w.driver||'—',w.label,'Carried forward'+(w.since?' · Since '+w.since:'')]))};
 }
 if(['day','week'].includes(reportKind)){const sum=data.workSummary||{};return {headers:['Work type','Client (Ethos)','Consignee','Job file','Completed trips','Distinct trucks on this job'],rows:(sum.rows||[]).filter(r=>r.period===reportKind).map(r=>[r.kind==='secondary'?'Secondary / shunting':'Primary',r.customer,r.consignee,r.job_file,r.trips,r.trucks])}}
 const ctx=shiftContext();return {headers:['Truck','Client (Ethos)','Consignee','Activity','Job file','Handover status','Result','Trips','Units','Unit type','DN / gate pass','Container','Weight (t)','NIL reason','Remarks'],rows:ctx.all.flatMap(t=>{const lines=ctx.state.records[t.truck_id]||[],h=ctx.state.handover[t.truck_id],previous=ctx.handoverCarry.find(x=>x.truck_id===t.truck_id),hs=HANDOVER_STATES[h?.state||previous?.state]||'Not reported';if(!lines.length)return [[name(data.trucks,t.truck_id,'plate'),jobClientName(t.job),consigneeName(t.job),'Primary',t.job_file||t.file||'—',hs,ctx.carry.some(l=>l.truck_id===t.truck_id)?'On road from earlier shift':h?'Status recorded · no completed trips':'Not reported',0,'','','','','','',h?.remarks||previous?.remarks||'']];return lines.map(l=>[name(data.trucks,t.truck_id,'plate'),l.activity_kind==='secondary'?(l.activity_customer_name||name(data.customers,l.activity_ethos_customer)):jobClientName(t.job),l.activity_kind==='secondary'?(l.activity_ethos_consignee||'—'):consigneeName(t.job),l.activity_kind==='secondary'?'Secondary / shunting':'Primary',l.activity_kind==='secondary'?(l.activity_job_file===NO_FILE?'No job file created':l.activity_job_file===PENDING_FILE?'Pending':l.activity_job_file):t.job_file||t.file||'—',hs,l.mode==='road'?'Still on road':l.mode==='nil'?'NIL':'Trips completed',l.mode==='worked'?counts([l]).trips:0,l.units??'',l.unit_type,l.dn_or_gate_pass,l.container_no,l.weight_t??'',l.nil_reason,[l.activity_route,l.remarks,h?.remarks].filter(Boolean).join(' · ')])})}
}
function unassignedReport(){
 const closed=reportKind==='shift'&&shiftState().closed;
 const frozen=closed?data.unassigned?.closed?.[shift]:null;
 const source=frozen?'Saved at shift closing':closed?'Reconstructed from saved daily records · original closing list unavailable':'Saved daily fleet · all shifts';
 const roster=frozen||data.unassigned?.current;
 if(!Array.isArray(roster))return null;
 const working=new Set(!frozen&&reportKind==='shift'?shiftContext().all.map(t=>t.truck_id):[]);
 const rows=roster.filter(t=>!working.has(t.id)).map(t=>[
  t.plate,t.reason?(blocked(t.reason)?'Unavailable':'Available'):'Reason pending',
  reasons[t.reason]||'Reason pending',t.notes||'',t.expected||'',t.since||''
 ]);
 return {rows,source};
}
function unassignedSection(){
 const list=unassignedReport();
 if(!list)return '<p class="error">Unassigned trucks unavailable. Reload before printing.</p>';
 const pending=list.rows.filter(r=>r[1]==='Reason pending').length;
 return '<section class="unassignedReport"><h3>Unassigned trucks · '+list.rows.length+' · '+pending+' pending reasons</h3><p>'+esc(list.source)+'</p>'+
 (list.rows.length?'<div class="tablewrap"><table><thead><tr><th>Truck</th><th>Status</th><th>Reason</th><th>Notes</th><th>Expected return</th><th>Reason since</th></tr></thead><tbody>'+
 list.rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':'<p>No unassigned trucks.</p>')+'</section>';
}
function downloadRows(){
 const o=reportRows();
 if(page!=='reports'||!['allocation','shift'].includes(reportKind))return o;
 const list=unassignedReport();
 if(!list)return null;
 const headers=[...o.headers,'Unassigned reason','Expected return','Reason since','Fleet source'];
 const rows=o.rows.map(r=>[...r,'','','','']);
 for(const [plate,status,reason,notes,expected,since] of list.rows){
  const row=Array(o.headers.length).fill('');
  row[o.headers.indexOf('Truck')]=plate;
  row[o.headers.indexOf(reportKind==='shift'?'Result':'Status')]='Unassigned · '+status;
  row[o.headers.indexOf('Remarks')]=notes;
  rows.push([...row,reason,expected,since,list.source]);
 }
 return {headers,rows};
}
function reportScreen(){
 if(reportKind==='gps'&&!tracks())reportKind='allocation';
 const kinds='<div class="tabs" role="group">'+[['allocation','Allocation'],['shift','Shift closing'],['day','Jobs done today'],['week','Jobs done this week'],...(tracks()?[['gps','GPS distance']]:[]),...(data.pages.alerts?reportOptions.filter(([id])=>id!=='detention'||data.pages.delays):[])].map(([v,l])=>'<button type="button" data-action="report-'+v+'" aria-pressed="'+(v===reportKind)+'">'+l+'</button>').join('')+'</div>';
 const remarks=reportKind==='allocation'?'<label><input type="checkbox" data-show-remarks '+(showTruckRemarks?'checked':'')+'> Include truck remarks in report, PDF and CSV</label>':'';
 const out='<div class="actions">'+remarks+action('export','Download list')+action('print','Print / Save PDF','primary')+'</div>';
 if(controlReport()){
  if(ctScope!==data)loadControlReport();
  if(!ctReport)return kinds+'<p>'+esc(ctError||'Loading tracking report…')+'</p>';
  const o=reportRows();
  return kinds+out+'<h2>'+controlReport()[1]+' · '+esc(baseObj().name)+' · '+esc(data.date)+'</h2><p>Midnight to midnight EAT, through the latest check. Waiting hours are split by day. Verify missing terms and stop times before billing. A dash indicates unavailable evidence.</p><div class="tablewrap"><table><thead><tr>'+o.headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+o.rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(v??'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'+(o.rows.length?'':'<p>No records in this period.</p>');
 }
 if(reportKind==='gps')return kinds+out+'<div class="reporthead"><h2>AUTO TRUCKS — GPS DISTANCE</h2><p>All bases · last 7 days</p></div>'+(snap?trackingHtml('km',snap,{...freshState(),limit:500}):trackScreen());
 const o=reportRows(),sum=data.workSummary||{},isSummary=['day','week'].includes(reportKind),s=reportKind==='allocation'?slotName(slot):reportKind==='day'?'All shifts · daily':reportKind==='week'?(sum.week_start||'Monday')+' to '+data.date:slotName(shift);
 return kinds+out+'<div class="reporthead"><h2>AUTO TRUCKS — '+esc(reportKind==='allocation'?'TRUCK ALLOCATION':isSummary?'COMPLETED WORK SUMMARY':'SHIFT CLOSING REPORT')+'</h2><p>'+esc(baseObj().name)+' · '+esc(data.date)+' · '+esc(s)+'</p><p class="source">CONTROL TOWER · '+esc(reportKind==='allocation'?(data.saves.some(x=>x.slot===slot)?'Saved allocation':o.rows.length?'Earlier work · no new plan saved':'Not saved'):(isSummary?(reportKind==='week'&&!sum.week_complete?'Partial week (date permissions) · ':'')+'Completed trips only · includes open reports':shiftState().closed?'Closed shift':'Open shift'))+'</p></div>'+(isSummary?'<div class="metrics"><div class="metric"><small>Completed trips</small><strong>'+esc(reportKind==='day'?sum.daily_trips:sum.weekly_trips)+'</strong></div><div class="metric"><small>Distinct trucks</small><strong>'+esc(reportKind==='day'?sum.daily_trucks:sum.weekly_trucks)+'</strong></div></div>':'')+'<div class="tablewrap"><table><thead><tr>'+o.headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+o.rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'+(isSummary?'':unassignedSection());
}
const SCREENS={today:todayScreen,allocation:allocationScreen,shift:shiftScreen,unfinished:unfinishedScreen,daily:dailyScreen,reports:reportScreen,registers:registerScreen,staff:staffScreen};
function render(){
 if(!data)return;
 if(!data.pages[page])openPage(page);
 if(location.hash.slice(1)!==page)history.replaceState(null,'','#'+page);
 $('title').textContent=names[page];document.title=names[page]+' | Auto Trucks';document.querySelectorAll('#nav [data-page]').forEach(b=>{const on=b.dataset.page===page;b.classList.toggle('active',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')});
 $('scope').hidden=TRACKING.includes(page)||page==='staff';
 $('content').innerHTML=(page==='today'&&data.capabilities.staff?storageNote(storage):'')+(SCREENS[page]||trackScreen)();
 finishTables($('content'));searchable($('content'));if(page==='staff'&&!staffList&&!access&&data.capabilities.staff)loadStaff();if(['staff','today'].includes(page)&&!storage)loadStorage();
 if(page==='daily'&&!daily)loadDaily();if(page==='today'&&!yesterdayReport)loadYesterday();
 if($('map')&&snap)mountMap($('map'),mapPoints(snap,track()),mapState,{tiles:LIVE_CONFIG.mapTiles,color:t=>truckState(t)[1],onTruck:openTruck,
  onGroup:async items=>{const got=await ask({title:items.length+' trucks here',ok:'Open',fields:[{id:'v',label:'Truck',type:'search',required:true,options:items.map(t=>({value:t.id,label:t.registration,hint:truckState(t)[0]}))}]});if(got)openTruck(got.v)}});
 if(page==='today'||page==='registers'||page==='reports'&&reportKind==='gps'||TRACKING.includes(page))loadSnap();
}
window.addEventListener('hashchange',()=>{const p=location.hash.slice(1);if(data&&!saving&&p!==page){access=null;notify(openPage(p)?'':'That page is not switched on for you.');render()}});
function findJob(k){return allocation().groups.find(j=>j.key===k)}
function ctxFallback(id){return shiftContext().handoverCarry.find(x=>x.truck_id===id)}
function ensureEdit(id){const s=shiftState();s.seen[id]??=seenOf(id);if(!s.edits[id])s.edits[id]=structuredClone(s.records[id]||[]);s.openTruck=id;return s.edits[id]}
$('content').addEventListener('input',e=>{if(e.target.dataset.fld)fleetInput(e.target)});
$('content').addEventListener('change',e=>{
 const el=e.target,d=el.dataset;
 if('showRemarks' in d){showTruckRemarks=el.checked;render();return}
 if(d.fld){fleetInput(el);return}
 if(d.acc&&access){
  const v=el.value,a=access;
  if(d.acc==='role'){a.levels={...ROLES[v].levels};a.anyDate=!!ROLES[v].anyDate}
  else if(d.acc==='level')a.levels[d.key]=v;else if(d.acc==='anyDate')a.anyDate=el.checked;else if(d.acc==='active')a.active=v==='on';
  else if(d.acc==='base')a.bases=v==='*'?(el.checked?['*']:[]):el.checked?[...a.bases.filter(b=>b!=='*'),v]:a.bases.filter(b=>b!==v);else{a[d.acc]=v;return}
  const again='[data-acc="'+d.acc+'"]'+(el.type==='checkbox'||el.type==='radio'?'[value="'+CSS.escape(v)+'"]':'')+(d.key?'[data-key="'+d.key+'"]':'');render();$('content').querySelector(again)?.focus({preventScroll:true});return;
 }
 if('dailyView' in d){dailyView=el.value;render();return}
 if(paste?.reports&&d.report!==undefined){
  const r=paste.reports[d.report];
  if('pall' in d){r.rows.forEach(w=>{w.state=el.value})}
  else{const w=r.rows[d.prow];w[d.pfield]=d.pfield==='use'?el.checked:['trips','units'].includes(d.pfield)?(el.value===''?null:Number(el.value)):el.value;if(d.pfield==='truck_id')w.use=!!el.value;w.error=''}
  render();return;
 }
 if(d.jfield&&allocation().editing&&data.capabilities.allocate){
  const j=findJob(d.job);if(!j)return;j[d.jfield]=el.value;
  if(['ethos_customer','ethos_consignee'].includes(d.jfield)){j.file='';for(const t of j.trucks)t.file='';if(d.jfield==='ethos_customer')j.ethos_customer_name=(data.customers||[]).find(c=>c.id===el.value)?.name||'';render()}
  if(['cargo_type_id','from_place_id','to_place_id'].includes(d.jfield))render();
  if(d.jfield==='file'){for(const t of j.trucks)t.file=el.value;render()}
 }else if(d.rfield&&allocation().editing&&data.capabilities.allocate){const j=findJob(d.job),t=j?.trucks.find(x=>x.key===d.row);if(!t)return;t[d.rfield]=el.value;
  if(d.rfield==='truck_id'){delete t.continues;const truck=data.trucks.find(x=>x.id===el.value);t.driver_id=truck?.usual_driver_id||'';t.trailer_id=truck?.usual_trailer_id||'';if(!t.file)t.file=j.file;render()}
 }else if(d.hfield&&data.capabilities.enter&&!shiftState().closed){const s=shiftState(),old=s.handoverEdits[d.htruck]||s.handover[d.htruck]||shiftContext().handoverCarry.find(h=>h.truck_id===d.htruck)||{};s.seen[d.htruck]??=seenOf(d.htruck);s.handoverEdits[d.htruck]={...old,[d.hfield]:el.value};s.openTruck=d.htruck;}else if(d.tripfield&&data.capabilities.enter&&!shiftState().closed){const rows=ensureEdit(d.triptruck),r=rows.find(x=>x.key===d.tripkey);if(!r)return;r[d.tripfield]=el.value;if(d.tripfield==='mode'){if(r.mode!=='worked')r.activity_kind='primary';render()}if(['activity_ethos_customer','activity_ethos_consignee'].includes(d.tripfield)){r.activity_job_file='';render()}if(d.tripfield==='activity_kind')render()}
 keep();
});
$('content').addEventListener('input',e=>{
 if(e.target.dataset.acc&&['full_name','email'].includes(e.target.dataset.acc)&&access){access[e.target.dataset.acc]=e.target.value;return}
 if(e.target.id==='trackSearch'){const st=track();st.q=e.target.value;st.limit=60;mapState=page==='map'?{}:mapState;render();const f=$('trackSearch');f?.focus();f?.setSelectionRange(st.q.length,st.q.length);return}
 if(e.target.id==='registerSearch'){registerSearch=e.target.value;render();const f=$('registerSearch');f?.focus();f?.setSelectionRange(registerSearch.length,registerSearch.length)}});
$('workspace').addEventListener('click',async e=>{
 const b=e.target.closest('[data-action],[data-page]');if(!b||b.disabled||!data||saving)return;
 const d=b.dataset;if(d.page){openPage(d.page);access=null;registerSearch='';if(page==='staff')staffList=null;menu(false);notify();render();window.scrollTo(0,0);return}
 const a=d.action;
 if(a==='fleet-transfer'||a==='fleet-save'||a==='fleet-assign')return fleetAction(b);
 if(a==='truck'){$('found').hidden=true;$('find').value='';openTruck(d.truck);return}
 if(a==='truck-close'){closeTruck();return}
 if(b.closest('#truckPanel'))closeTruck();
 if(a==='truck-map'){const t=snap.trucks.find(x=>x.id===d.truck);page='map';Object.assign(track(),{q:t.registration,group:''});mapState={};render();window.scrollTo(0,0);return}
 if(a==='ct-duty'){
  if(!await sure('Take the current '+baseObj().name+' shift?','You will own new alerts, unassigned cases and outstanding duty cases for this base. Review and acknowledge each incident separately.','Take shift'))return;
  try{const n=await rpc('ct_take_shift',{p_base:d.id});await loadSnap(true);notify('Shift accepted · '+n+' cases taken.')}
  catch(e){notify(e.message,true);await loadSnap(true)}
  return;
 }
 if(a==='ct-group'||a==='ct-more'){if(a==='ct-more')ctLimit=Infinity;else {ctGroup=ctGroup===d.id?'':d.id;ctLimit=12}render();return}
 if(a==='ct-case'){
  page='alerts';Object.assign(track(),{tab:'',group:'',q:'',limit:Infinity});render();const id=snap?.desk?.cases?.find(c=>c.id===d.id)?.truck,card=document.querySelector('[data-card="'+CSS.escape(id||'')+'"]');
  if(card){
   const box=card.closest('details');if(box)box.open=true;
   const incident=card.querySelector('[data-incident="'+CSS.escape(d.id)+'"]');
   const target=incident&&card.querySelectorAll('[data-incident]').length>1?incident:card;
   if(target===incident)incident.closest('details').open=true;
   target.scrollIntoView({block:'center'});target.classList.add('ct-focus');
  }
  return;
 }
 if(a==='draft-match'||a==='confirm-match'){
  const file=data.files.find(f=>f.name===d.file);if(!file)return;
  const message=[file.name,file.customerName,file.consignee,file.description].filter(Boolean).join(' · ');
  if(a==='draft-match'&&allocation().editing&&data.capabilities.allocate){
   const job=findJob(d.id);if(!job)return;
   if(await sure('Apply to unfilled trucks in this draft?',message,'Use in draft')){useInDraft(job,file);keep();render()}
  }else if(a==='confirm-match'){
   const j=snap.desk.pending.find(x=>x.id===d.id);
   const answer=await ask({title:'Confirm for '+snap.trucks.find(t=>t.id===j.truck)?.registration,message,fields:[{id:'note',label:'Evidence checked',type:'textarea',required:true}],ok:'Attach file'});
   if(answer)try{await rpc('ct_track_action',{p:{op:'confirm',id:j.id,truck:j.truck,cargo:j.cargo_type_id,file:file.name,seen:j.seen,note:answer.note}});await loadSnap(true);notify('Confirmed. Reload the allocation before editing.')}catch(e){notify(e.message,true)}
  }
  return;
 }
 if(reportOptions.some(([k])=>a==='report-'+k)){reportKind=a.slice(7);ctScope=null;render();return}
 if(a==='master-again'){masterError='';render();return}
 if(a==='master-gap'){masterGap=d.id;if(d.tab)registerTab=d.tab;registerSearch='';render();return}
 if(a==='master-edit'||a==='place-link'){try{await editMaster(a==='place-link'?'routes':d.tab,d.id||'')}catch(e){notify(e.message,true)}return}
 if(a==='assign-job'){try{await assignJob(d.truck,d.file||'')}catch(e){notify(e.message,true)}return}
 if(['approve-move','to-supervisor','checked'].includes(a)){try{await alertStep(a,d.truck)}catch(e){notify(e.message,true);await loadSnap(true)}return}
 if(a==='place-edit'||a==='place-add'){try{await placeAction(a,d.place)}catch(e){notify(e.message,true)}return}
 if(a.startsWith('desk-')){try{await deskAction(a.slice(5),d)}catch(e){notify(e.message,true)}return}
 if(a==='track-refresh'){notify('Refreshing…');await loadSnap(true);notify();render();return}
 if(a==='review-refresh'){await refreshReview();return}
 if(a==='trip-decide'){
  const row=tripReview?.rows?.find(r=>r.ref===d.ref);
  if(!row||!data.capabilities.review)return;
  const session=liveSession?.userId;
  const got=await ask({title:row.plate+' · '+row.date,message:row.route+' · '+row.issue+' · '+row.evidence,ok:'Save review',
   fields:[{id:'decision',label:'Decision',type:'choice',value:row.decision,required:true,options:['Open','Escalated','Documented','Non-delivery','Shunt logged'].map(value=>({value,label:value}))},
    ...(row.origin?[{id:'note',label:'Optional • save verified route example with a linked Ethos note (Documented only)',type:'text'}]:[]),
    {id:'evidence',type:'textarea',label:'Document reference or reason',value:row.reason,required:true}],
    check:v=>v.evidence.trim().length<3||v.evidence.trim().length>500?'Enter 3 to 500 characters.':''});
  if(!got||session!==liveSession?.userId)return;
  try{await rpc('ct_trip_decide',{p:{ref:row.ref,revision:row.revision,origin:row.origin,destination:row.destination,...got}});await refreshReview();notify('Review saved. Ethos is unchanged.')}
  catch(err){notify(err.message,true)}return
 }
 if(a==='track-tab'){Object.assign(track(),{tab:d.value,group:'',q:'',limit:60});if(d.value==='review')await refreshReview();else render();return}
 if(a==='track-group'){Object.assign(track(),{group:d.value,limit:60});mapState={};render();return}
 if(a==='track-more'){track().limit+=100;render();return}
 if(a==='register-tab'){registerTab=d.value;registerSearch='';masterGap='';render();return}
 if(a==='goto'||a==='goto-now'||a==='open-draft'){
  if(a!=='goto'){const [day,base]=a==='open-draft'?d.draft.split('|'):[operationalDate(),data.base];if(day!==data.date||base!==data.base){$('date').value=day;$('base').value=base;await changeScope(false);if(data.date!==day||data.base!==base)return}}
  if(a==='open-draft'){const s=d.draft.split('|')[2];if(d.to==='shift')shift=s;else slot=s}
  if(d.shift){shift=d.shift;paste=null}if(a!=='goto-now')page=d.to;if(d.truck)shiftState().openTruck=d.truck;
  render();window.scrollTo(0,0);if(d.truck)document.querySelector('details[data-truck="'+CSS.escape(d.truck)+'"]')?.scrollIntoView();return;
 }
 if(a.startsWith('daily-')){
  if(a==='daily-open'){dailyOpen=dailyOpen===d.metric?'':d.metric;render();$('dailyBehind')?.scrollIntoView({block:'nearest'});return}
  if(a==='daily-sign')return signDaily();
  if(a==='daily-copy')return shareDaily();
  const date=a==='daily-go'?d.date:a==='daily-day'?addDays(data.date,Number(d.step)):data.date,base=d.base||data.base;
  $('date').value=date;$('base').value=base;await changeScope(false);if(data.date===date&&data.base===base){page='daily';render();window.scrollTo(0,0)}return;
 }
 if(a==='resolve-job'&&page==='shift'&&data.capabilities.enter)return resolveInShift(b,d.truck,d.line);
 if(a==='override-receipt'&&data.capabilities.enter&&data.capabilities.reopen){
  const got=await ask({title:'Supervisor override',message:'Allow reporting without normal acceptance. Your name, time and reason will appear in the shift history.',ok:'Record override',fields:[{id:'note',label:'Reason for override',type:'textarea',required:true}]});
  if(got){
   const note=got.note?.trim();
   if(!note||note.length>500)return notify('Enter a reason of up to 500 characters.',true);
   await writeAction(b,()=>rpc('ct_override_handover',{p_base:data.base,p_date:data.date,p_shift:shift,p_note:note}),'Supervisor override recorded.');
  }
  return;
 }
 if(a==='receive'){
  const got=await ask({title:'Confirm handover to the '+shift+' shift',message:'You confirm that these trucks and their status were handed over to you.',ok:'Confirm handover',fields:[{id:'note',label:'Anything missing or different? (optional)',type:'textarea'}]});
  if(got)await writeAction(b,()=>rpc('ct_confirm_handover',{p_base:data.base,p_date:data.date,p_shift:shift,p_note:got.note||null}),'Handover confirmed.');return;
 }
 if(a==='side-start'||a==='side-finish')shiftState().openTruck=d.truck;
 if(a==='side-start'){
  const list=(items,label='name')=>[{value:'',label:'None'},...(items||[]).map(x=>({value:x.id,label:x.label||x[label]}))];
  const got=await ask({title:'Start secondary work · '+name(data.trucks,d.truck,'plate'),message:'Use this for local work that may continue into the next shift. The main job stays reserved.',ok:'Start',fields:[
   {id:'ethos_customer',label:'Client (Ethos)',type:'search',options:list(data.customers)},{id:'ethos_consignee',label:'Consignee (Ethos)',type:'search',options:list(data.consignees)},
   {id:'job_file',label:'Job file',type:'search',options:v=>[{value:NO_FILE,label:'No job file created'},{value:PENDING_FILE,label:'Pending confirmation'},...(v.ethos_customer||v.ethos_consignee?matchingFiles(v,data.files):[]).map(f=>({value:f.name,label:f.name,hint:[f.customerName,f.consignee].filter(Boolean).join(' → ')}))]},
   {id:'route',label:'Route or work'},{id:'remarks',label:'Notes'}],check:v=>!v.ethos_customer&&!v.ethos_consignee?'Choose a client or consignee.':!v.job_file?'Choose the job file, or No job file created.':''});
  if(got)await writeAction(b,()=>rpc('ct_side_work_start',{p:{...got,base_id:data.base,date:data.date,shift,truck_id:d.truck}}),'Secondary work started.');return;
 }
 if(a==='side-finish'){
  const got=await ask({title:'Finish secondary work',ok:'Save',fields:[{id:'outcome',label:'Result',type:'choice',required:true,value:'done',options:[{value:'done',label:'Offloading confirmed in this shift'},{value:'cancelled',label:'Cancelled'}]},{id:'trips',label:'Completed trips (counted in this shift)',type:'number',value:'1'},{id:'note',label:'Notes (needed if cancelled)'}],check:v=>v.outcome==='done'?(/^([1-9]|[1-4]\d|50)$/.test(v.trips)?'':'Enter 1 to 50 completed trips.'):v.note.trim()?'':'Enter why it was cancelled.'});
  if(got)await writeAction(b,()=>rpc('ct_side_work_finish',{p:{...got,confirmed_offloaded:got.outcome==='done',id:d.side,date:data.date,shift}}),'Secondary work saved.');return;
 }
 if(a.startsWith('paste-')){
  if(a==='paste-open')paste={text:'',reports:null};
  if(a==='paste-close')paste=null;
  if(a==='paste-again')paste={text:'',reports:null};
  if(a==='paste-read'){paste.text=$('pasteText').value;const reports=readReports(paste.text,data.trucks);if(!reports.length)return notify('No truck registrations were found in this text.',true);paste.reports=reports;preparePaste()}
  if(a==='paste-scope'){const r=paste.reports[d.report];if(r.date&&r.date!==data.date){$('date').value=r.date;await changeScope(false);if(data.date!==r.date)return}if(r.shift&&baseObj().has_shifts)shift=r.shift;for(const x of paste.reports)for(const w of x.rows){w.ready=false;if(!w.known)w.truck_id=''}preparePaste()}
  if(a==='paste-save'){
   const r=paste.reports[d.report];
   if(r.rows.some(w=>w.use&&Number(w.trips)>0)&&!await sure('Confirm offloads','Only count confirmed offloads in '+data.date+' · '+slotName(shift)+'. Check the actual journeys for double-container loads.','Confirm offloads'))return;
   busy(true);notify('Saving…');
   try{const n=await savePaste(r),left=r.rows.filter(w=>w.use).length;if(!r.rows.length)paste.reports=paste.reports.filter(x=>x!==r);
    if(!paste.reports.length)paste=null;await fetchWorkspace(data.date,data.base);
    notify(n+' line(s) saved.'+(left?' '+left+' need attention, shown in red.':''),left>0)}
   catch(e){notify(e.message,true)}finally{busy(false)}
   return;
  }
  notify();render();return;
 }
 if(a==='open-storage'){access=null;openPage('staff');render();return}
 if(a==='backup'){
  if(saving)return;busy(true);
  try{await downloadBackup(d.id)}catch(e){notify('The backup was not finished. '+e.message,true)}finally{busy(false)}
  render();return;
 }
 if(a.startsWith('staff-')){
  if(a==='staff-back'){access=null;notify();render();return}
  if(a==='staff-add'||a==='staff-edit'){notify();editStaff(staffList?.find(x=>x.id===d.user));return}
  const u=staffList?.find(x=>x.id===d.user);busy(true);
  try{
   if(a==='staff-reset'){if(await sure('Reset password?',u.full_name+' will need a new temporary password.','Reset password')){const r=await staffService({action:'reset',id:u.id});await showPassword(u.full_name||u.email,r.password);notify('Password reset.')}}
   else await saveAccess();
  }catch(e){notify(e.message,true)}finally{busy(false)}
  if(!access)staffList=null;render();return;
 }
 if(a==='added-open'){slot=d.value;page='allocation';notify();render();window.scrollTo(0,0);return}
 if(a==='slot'){slot=d.value;notify();render();return}
 if(a==='shift'){shift=d.value;notify();render();return}
 if(['report-allocation','report-shift','report-day','report-week','report-gps'].includes(a)){reportKind=a.slice(7);showTruckRemarks=false;page='reports';render();return}
 if(a==='print'){window.print();return}
 if(['export','fleet-export','fleet-history'].includes(a)){if(page==='daily'&&!daily?.report||(TRACKING.includes(page)||page==='registers'||reportKind==='gps'&&page==='reports')&&!snap)return;const o=a==='export'?downloadRows():fleetReport(a==='fleet-history');if(!o)return notify('Unassigned trucks unavailable. Reload before downloading.',true);const csv=v=>{let s=String(v??'');if(/^[\s\uFEFF]*[=+@-]/.test(s)&&isNaN(Number(s))||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};const content=[o.headers,...o.rows].map(r=>r.map(csv).join(',')).join('\r\n');const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download='auto-trucks-'+(a!=='export'?a+'-'+data.base:page==='daily'?'daily-report-'+data.base:page==='reports'?reportKind:page==='registers'?registerTab:page)+'-'+data.date+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),3000);return}
 if(['edit-allocation','discard-allocation','add-job','remove-job','copy-previous','save-allocation','add-line','add-many','remove-line','apply-file','continue-job'].includes(a)){
  if(!data.capabilities.allocate)return notify('Your account cannot edit allocations for this base/date.',true);
  const st=allocation();
  if(a==='edit-allocation'){st.before=structuredClone(st.groups);st.editing=true;notify('Editing allocation. Save to commit changes.');keep();render();return}
  if(!st.editing)return;
  if(a==='discard-allocation'){st.groups=st.before||groupsFrom(data,data.date,data.base,slot);drafts.delete(allocKey(slot));keep();notify();render();return}
  if(a==='add-job'){const j=newJob();j.status_id=data.statuses.find(x=>x.name==='Allocated')?.id||'';st.groups.push(j)}
  if(a==='remove-job')st.groups=st.groups.filter(x=>x.key!==d.job);
  if(a==='continue-job'){const w=stillOut(data,slot).find(x=>x.truck_id===d.truck&&!x.auto);if(!w)return;const j=continueJob(st.groups,w,data,data.statuses.find(x=>x.name==='Allocated')?.id||'');notify(w.plate+' continues its job.'+(j.trucks.find(t=>t.truck_id===w.truck_id)?.file?'':' Choose the job file.')+' Press Save allocation when you are done.')}
  if(a==='copy-previous'){
   const old=groupsFrom(data,data.prev,data.base,slot);if(!old.length)return notify('No accessible allocation in this slot on the previous day.',true);
   const {groups,left}=tidyCopy(copyGroups(old,data.statuses.find(x=>x.name==='Allocated')?.id||''),stillOut(data,slot));if(groups.some(j=>j.trucks.some(t=>isBlocked(t.truck_id))))return notify('Previous plan includes unavailable trucks. Review before copying.',true);st.groups.push(...groups);
   notify('Copied the previous day. Choose the job files.'+(left.length?' Not copied, because they are still on the road: '+left.join(', ')+'.':''));
  }
  if(a==='add-line'){const j=findJob(d.job);if(j){const t=newLine();t.file=j.file;j.trucks.push(t)}}
  if(a==='add-many'){
   const j=findJob(d.job);if(!j)return;const used=new Set(st.groups.flatMap(x=>x.trucks.map(t=>t.truck_id)));
   const got=await ask({title:'Add several trucks',message:'Paste registrations from WhatsApp, tick trucks below, or both. Usual drivers and trailers are filled in.',ok:'Add trucks',fields:[{id:'text',label:'Paste registrations',type:'textarea',rows:4},{id:'ids',label:'Trucks not yet in this allocation',type:'checks',options:data.trucks.filter(t=>!used.has(t.id)&&!isBlocked(t.id)).map(t=>({value:t.id,label:t.plate}))}]});
   if(!got)return;const p=platesIn(got.text,data.trucks),ids=[...new Set([...p.found,...got.ids])].filter(id=>!used.has(id));
   if(ids.some(isBlocked))return notify('List contains unavailable trucks. Mark available first.',true);
   j.trucks=j.trucks.filter(t=>t.truck_id);
   for(const id of ids){const t=data.trucks.find(x=>x.id===id);j.trucks.push({...newLine(),truck_id:id,driver_id:t.usual_driver_id||'',trailer_id:t.usual_trailer_id||'',file:j.file})}
   if(!j.trucks.length)j.trucks.push(newLine());
   notify(ids.length+' truck(s) added.'+(p.unknown.length?' Not found: '+p.unknown.join(', ')+'.':'')+(p.found.some(id=>used.has(id))?' Trucks already in this allocation were skipped.':''),p.unknown.length>0);
  }
  if(a==='remove-line'){const j=findJob(d.job);if(j)j.trucks=j.trucks.filter(t=>t.key!==d.row)}
  if(a==='apply-file'){const j=findJob(d.job);if(j)j.trucks.forEach(t=>t.file=j.file)}
  if(a==='save-allocation'){
   if(st.groups.some(j=>j.trucks.some(t=>isBlocked(t.truck_id)||fleetEdits.has(fleetKey(t.truck_id)))))return notify('Save reasons and release unavailable trucks before assigning them.',true);
   const errors=validateAllocation(st.groups,data,slot);if(errors.length)return notify(errors.join(' · '),true);
   if(!await sure('Save this allocation?',st.groups.reduce((n,j)=>n+j.trucks.length,0)+' truck line(s) · '+data.date+' · '+slotName(slot)+moveNotice(st.groups),'Save allocation'))return;
   await writeAction(b,()=>persistAllocation(st),'Allocation saved successfully.');return;

  }
  keep();render();return;
 }
 if(['add-trip','remove-trip','save-trip','sim-arrival','other-truck','close-shift','reopen-shift'].includes(a)){
  const s=shiftState();
  if(a==='close-shift'){
   if(!data.capabilities.close||s.closed)return;
   const ctx=shiftContext(),missing=ctx.all.filter(t=>baseObj().has_shifts?!s.handover[t.truck_id]:!s.records[t.truck_id]?.length&&!ctx.carry.some(l=>l.truck_id===t.truck_id));if(missing.length)return notify('Save truck handover / report: '+missing.map(t=>name(data.trucks,t.truck_id,'plate')).join(', '),true);
   if(Object.keys(s.edits).length||Object.keys(s.handoverEdits).length)return notify('Save or resolve unsaved truck reports before closing.',true);
   if(!ctx.all.length&&!Object.keys(s.records).length)return notify('No eligible trucks or trip reports. Review the allocation before closing.',true);
   if(!await sure('Close and lock this shift?','Reports cannot be changed afterwards unless a supervisor reopens the shift.','Close shift'))return;
   await writeAction(b,async()=>{const r=await rpc('ct_close_shift_v3',{p_date:data.date,p_base:data.base,p_shift:shift});if(r?.ok===false||r===false)throw Error(msg(r));},'Shift closed and locked.');return;
  }
  if(a==='reopen-shift'){if(!data.capabilities.reopen||!s.closed)return;const reason=(await ask({title:'Reopen this shift?',ok:'Reopen',fields:[{id:'v',label:'Reason',required:true}]}))?.v;if(!reason)return;await writeAction(b,async()=>{const r=await rpc('reopen_shift',{p_date:data.date,p_base:data.base,p_shift:shift,p_reason:reason.trim()});if(r?.ok===false||r===false)throw Error(msg(r));},'Shift reopened.');return}

  if(!data.capabilities.enter||s.closed)return notify('This shift is locked or your account cannot enter trips.',true);
  const id=d.truck||d.triptruck;
  if(a==='other-truck'){const k=$('otherTruck')?.value;if(!k)return notify('Choose a truck.',true);s.extras.push(k);s.openTruck=k}
  if(a==='add-trip')ensureEdit(id).push(blankTrip(d.unit));
  if(a==='remove-trip')s.edits[id]=ensureEdit(id).filter(r=>r.key!==d.tripkey);
  if(a==='sim-arrival'){if(s.edits[id]||s.handoverEdits[id])return notify('Save this truck report before confirming offload.',true);const form=await ask({title:'Confirm offload',message:'Enter actual offload time in Kenya for '+data.date+' · '+slotName(shift)+'. A gate arrival alone cannot count.',fields:[{id:'time',type:'datetime-local',required:true,label:'Actual offload (EAT)'}],ok:'Confirm offloaded'});if(!form)return;await writeAction(b,async()=>{const r=await rpc('ct_confirm_offload',{p_at:form.time+':00+03:00',p_line:d.road,p_date:data.date,p_base:data.base,p_shift:shift});if(r?.ok===false||r===false)throw Error(msg(r));},'Offload recorded.');return}

  if(a==='save-trip'){
   const rows=s.edits[id]||s.records[id]||[];const h=s.handoverEdits[id]||s.handover[id]||ctxFallback(id);if(baseObj().has_shifts&&!h?.state)return notify('Choose the closing truck status first.',true);if(h&&!s.handoverEdits[id]&&!s.handover[id]){s.seen[id]??=seenOf(id);s.handoverEdits[id]=h}const errors=validateTrips(rows,s.records,id,baseObj().has_shifts);if(errors.length)return notify(errors.join(' · '),true);
   if(rows.some(r=>r.mode==='worked')&&!await sure('Confirm offloads','All completed trips were offloaded in '+data.date+' · '+slotName(shift)+'. For a load still travelling or awaiting offload, use the on-road option.','Confirm offloads'))return;
   await writeAction(b,()=>persistTrip(id,rows,s),'Truck report saved successfully.');return;
  }
  keep();render();
 }
});
openPage(location.hash.slice(1));
if(liveResume()){
 $('signIn').disabled=true;$('signIn').textContent='Loading…';
 fetchWorkspace().catch(e=>{if(e instanceof LiveAuthError||/expired|sign in/i.test(e.message))liveForget();$('loginError').textContent=e.message}).finally(()=>{$('signIn').disabled=false;$('signIn').textContent='Sign in'});
}
