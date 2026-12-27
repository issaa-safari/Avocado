export const NO_FILE='__NO_FILE__';
export const PENDING_FILE='__NOT_SURE__';
export const HANDOVER_STATES={available:'Job resolved',waiting_load:'Waiting to load',gatepass:'Loaded / awaiting gate pass',empty_return:'Returning empty',on_road:'On the way',at_customer:'At customer premises',waiting_fuel:'Waiting for fuel',loading:'Loading',offloading:'Offloading',waiting_job:'Waiting for main job',breakdown:'Breakdown / workshop',standby:'Standby'};
export const SHIFT_TIMES={'1st':'06:00–15:30','2nd':'15:30–23:00','3rd':'23:00–06:00 (+1 day)'};
export function currentShift(now=Date.now()){const m=new Date(now+10800000),n=m.getUTCHours()*60+m.getUTCMinutes();return {shift:n<360||n>=1380?'3rd':n<930?'1st':'2nd',date:new Date(m.getTime()-(n<360?86400000:0)).toISOString().slice(0,10)}}
// Same instants as app.ct_shift_end, which refuses an earlier close.
export function shiftEnd(date,shift){const end={'1st':'15:30','2nd':'23:00','3rd':'06:00'}[shift];return end?Date.parse(date+'T'+end+':00+03:00')+(shift==='3rd'?86400000:0):0}
export const SHIFTS=['1st','2nd','3rd'];
export const SLOTS=['day',...SHIFTS];
const key=()=>crypto.randomUUID();
export const newLine=()=>({key:key(),truck_id:'',driver_id:'',trailer_id:'',remarks:'',truck_status_id:'',file:''});
export const newJob=()=>({key:key(),job_type_id:'',client_id:'',ethos_customer:'',ethos_consignee:'',cargo_type_id:'',from_place_id:'',to_place_id:'',status_id:'',vessel:'',note:'',file:'',trucks:[newLine()]});
export function groupsFrom(data,date,base,slot){
 return data.jobs.filter(j=>j.date===date&&j.base_id===base&&j.slot===slot&&!['Cancelled','Replaced'].includes(data.statuses.find(s=>s.id===j.status_id)?.name)).map(j=>{
  const trucks=data.lines.filter(x=>x.job_id===j.id&&x.status==='active').map(x=>({...x,key:x.id,file:x.job_file||(x.job_file_state==='none_yet'?NO_FILE:x.job_file_state==='not_sure'?PENDING_FILE:''),originalFile:x.job_file||(x.job_file_state==='none_yet'?NO_FILE:x.job_file_state==='not_sure'?PENDING_FILE:'')}));
  return {...j,key:j.id,originalClient:j.client_id,originalCustomer:j.ethos_customer||'',originalConsignee:partyKey(j.ethos_consignee),ethos_customer:j.ethos_customer||'',ethos_consignee:partyKey(j.ethos_consignee),file:trucks.length&&trucks.every(t=>t.file===trucks[0].file)?trucks[0].file:'',trucks};
 }).filter(j=>j.trucks.length);
}
// A copied plan is new work: it starts at Allocated and never inherits yesterday's progress.
export function copyGroups(groups,allocatedId=''){return groups.map(j=>({...structuredClone(j),key:key(),id:undefined,status_id:allocatedId,originalClient:undefined,originalCustomer:undefined,originalConsignee:undefined,file:'',trucks:j.trucks.map(t=>({...structuredClone(t),key:key(),id:undefined,truck_status_id:'',file:'',originalFile:undefined}))}))}
export function effectiveSlot(groups,shift){
 if(shift==='Day')return 'day';const have=new Set(groups.map(j=>j.slot));
 if(have.has(shift))return shift;if(have.has('day'))return 'day';
 return SHIFTS.filter(s=>have.has(s)&&SHIFTS.indexOf(s)<SHIFTS.indexOf(shift)).at(-1)||'day';
}
export const partyKey=v=>String(v??'').trim().replace(/\s+/g,' ').toUpperCase();
export function partiesUnchanged(j){return (j.ethos_customer||'')===(j.originalCustomer||'')&&partyKey(j.ethos_consignee)===(j.originalConsignee||'')&&j.originalClient===j.client_id}
export function matchingFiles(job,files){
 const cust=job.ethos_customer||'',con=partyKey(job.ethos_consignee);
 if(!cust&&!con)return files.filter(o=>job.client_id&&o.clientId===job.client_id);
 return files.filter(o=>(!cust||o.customerId===cust)&&(!con||o.consigneeId===con));
}
export function validateAllocation(groups,data,slot){
 const errs=[],truckMap=new Map(),driver=new Map(),trailer=new Map();
 const validFile=(j,t)=>{
  const f=t.file||j.file;
  if(!f)return false;if(f===NO_FILE||f===PENDING_FILE)return true;
  if(partiesUnchanged(j)&&f===t.originalFile)return true;
  return matchingFiles(j,data.files).some(o=>o.name===f);
 };
 const others=data.lines.filter(t=>t.date===data.date&&t.status==='active'&&!(t.slot===slot&&t.base_id===data.base)&&!['Cancelled','Replaced'].includes(data.statuses.find(s=>s.id===data.jobs.find(j=>j.id===t.job_id)?.status_id)?.name));
 for(const j of groups){
  if(!j.job_type_id)errs.push('Choose a job type.');
  if(Array.isArray(data.customers)&&!j.ethos_customer&&!j.ethos_consignee&&(!j.id||j.originalCustomer||j.originalConsignee))errs.push('Choose an Ethos client or consignee.');
  if(!j.trucks.length)errs.push('Every job needs at least one truck.');
  for(const t of j.trucks){
   if(!t.truck_id){errs.push('Select a truck for each allocation line.');continue}
   const plate=data.trucks.find(k=>k.id===t.truck_id)?.plate||t.truck_id;
   if(truckMap.has(t.truck_id))errs.push(plate+' has been allocated twice in this slot.');
   truckMap.set(t.truck_id,true);
   if(others.some(x=>x.truck_id===t.truck_id&&x.base_id!==data.base))errs.push(plate+' already allocated at another base. Resolve the existing allocation before saving.');
   // Same rule as the database: one truck per slot, and one base per day. Another shift at this base is allowed.
   for(const [field,map,label] of [['driver_id',driver,'Driver'],['trailer_id',trailer,'Trailer']]){
    const value=t[field];if(!value)continue;
    if(map.has(value)&&map.get(value)!==t.truck_id||others.some(x=>x[field]===value&&x.base_id!==data.base))errs.push(label+' is already assigned to another truck: '+plate+'.');
    map.set(value,t.truck_id);
   }
   if(!validFile(j,t))errs.push(plate+': choose an eligible job file or explicitly select No job file created.');
  }
 }
 return [...new Set(errs)];
}
export const shiftKey=(date,shift)=>Math.round(Date.parse(date+'T00:00:00Z')/86400000)*10+({Day:1,'1st':1,'2nd':2,'3rd':3,Night:3}[shift]||0);
export function shiftExpected(groups,data,shift){
 const slot=effectiveSlot(groups,shift);
 const base=data.bases.find(b=>b.id===data.base);
 if(base.has_shifts&&Array.isArray(data.handover?.expected))return {slot,rows:data.handover.expected.filter(x=>x.shift===shift).map(x=>({...x.allocation,truck_id:x.truck_id,job:x.job}))};
 // Older workspaces without the handover RPC only reported shunting at shift bases.
 return {slot,rows:groups.filter(j=>j.slot===slot&&(!base.has_shifts||data.types.find(t=>t.id===j.job_type_id)?.is_shunting)).flatMap(j=>j.trucks.filter(x=>x.truck_id).map(t=>({...t,job:j})))};
}
export function isCarry(l,date,shift){
 if(!l.started_date)return false;const start=shiftKey(l.started_date,l.started_shift),here=shiftKey(date,shift);
 // A load that offloaded later still answers for the shift it left in.
 return l.arrived_at?start<=here&&shiftKey(l.date,l.shift)>here:start<here;
}
export function existingTrip(l){
 return {key:l.id||key(),mode:l.on_road?'road':l.nil_reason?'nil':'worked',trips:l.on_road?(l.road_trips??0):(l.trips??0),units:l.on_road?l.road_units:l.units,unit_type:l.unit_type||'',container_no:l.container_no||'',dn_or_gate_pass:l.dn_or_gate_pass||'',weight_t:l.on_road?l.road_weight_t:l.weight_t,remarks:l.remarks||'',nil_reason:l.nil_reason||'',activity_kind:l.activity_kind||'primary',activity_ethos_customer:l.activity_ethos_customer||'',activity_customer_name:l.activity_customer_name||'',activity_ethos_consignee:l.activity_ethos_consignee||'',activity_job_file:l.activity_job_file||(l.activity_file_state==='none_yet'?NO_FILE:l.activity_file_state==='not_sure'?PENDING_FILE:''),activity_route:l.activity_route||''};
}
export function blankTrip(unit=''){return {key:key(),mode:'worked',trips:'',units:'',unit_type:unit||'',container_no:'',dn_or_gate_pass:'',weight_t:'',remarks:'',nil_reason:'',activity_kind:'primary',activity_ethos_customer:'',activity_ethos_consignee:'',activity_job_file:'',activity_route:''}}
export function normalizeTrip(r){
 const n=v=>v===''||v==null?null:Number(v);let trips=n(r.trips),units=n(r.units),weight=n(r.weight_t);
 if(r.mode==='nil')return {...r,trips:0,units:null,weight_t:null,container_no:'',dn_or_gate_pass:''};
 // Two containers on one truck are one trip. A single number fills both, as the database does.
 if(r.unit_type==='containers'){if(units===1&&trips==null)trips=1;units??=trips}
 if(r.unit_type==='bags'&&trips==null&&units>0)trips=Math.max(1,Math.round(units/600));
 return {...r,trips,units,weight_t:weight};
}
export function validateTrips(rows,all,truckId,allowEmpty=false){
 const errors=[],dn=new Set();
 if(!rows.length&&!allowEmpty)errors.push('Enter a trip, a NIL reason, or mark Still on the road.');
 if(rows.some(x=>x.mode==='nil')&&rows.length!==1)errors.push('A NIL report cannot be combined with trip rows.');
 for(const raw of rows){const r=normalizeTrip(raw);
  if(r.activity_kind==='secondary'){if(r.mode!=='worked')errors.push('Secondary work must be a completed trip.');if(!r.activity_ethos_customer&&!r.activity_ethos_consignee)errors.push('Choose the secondary client or consignee.');if(!r.activity_job_file)errors.push('Choose the secondary job file or No job file created.');}
  if(r.mode==='nil'){if(!r.nil_reason)errors.push('Choose a NIL reason.');if(r.nil_reason==='other'&&!r.remarks.trim())errors.push('Enter the other NIL reason.');continue}
  if(r.unit_type==='containers'&&r.units>1&&r.trips==null)errors.push('Enter actual journeys. Two containers carried together count as one trip.');
  if(!Number.isInteger(r.trips)||r.trips<=0)errors.push('Trips must be a positive whole number.');
  if(r.units!==null&&(!Number.isFinite(r.units)||r.units<0))errors.push('Units must be non-negative.');
  if(r.weight_t!==null&&(!Number.isFinite(r.weight_t)||r.weight_t<0))errors.push('Weight must be non-negative.');
  const ref=r.dn_or_gate_pass.trim().toUpperCase();
  if(ref&&(dn.has(ref)||Object.entries(all).some(([id,rs])=>id!==truckId&&rs.some(x=>x.dn_or_gate_pass.trim().toUpperCase()===ref))))errors.push('Duplicate DN / gate pass: '+ref);
  dn.add(ref);
 }
 return [...new Set(errors)];
}
export const counts=(lines)=>lines.map(normalizeTrip).reduce((a,r)=>({containers:a.containers+(r.mode==='worked'&&r.unit_type==='containers'?(r.units||0):0),trips:a.trips+(r.mode==='worked'?(r.trips||0):0),weight:a.weight+(r.mode==='worked'?(r.weight_t||0):0),road:a.road+(r.mode==='road'?1:0),nil:a.nil+(r.mode==='nil'?1:0)}),{containers:0,trips:0,weight:0,road:0,nil:0});
