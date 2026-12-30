import {levelsOf} from './public/access.mjs';
/* Production read model. Control Tower JWT/RLS; no mutating methods, no secret keys. */
const ROOT='https://fsdecqszibvqgmkvwgai.supabase.co';
const PUBLIC_KEY='sb_publishable_D1HIGQxEZnGNAEI6Rfs_zg_oA_s5_22';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Authorization'}});
class GateError extends Error{constructor(status,msg){super(msg);this.status=status}}
export const BASE_FILE=s=>String(s||'').trim().toUpperCase().replace(/^([A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6})-\d{1,3}$/,'$1');
const revision=s=>Number(String(s||'').match(/^[A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6}-(\d{1,3})$/)?.[1]||0);
export function selectFiles(orders,maps,owners){
 const override=new Map(owners.map(x=>[BASE_FILE(x.job_file),x.client_id]));
 const aliases=new Map();
 for(const m of maps){if(m.kind!=='owner'||!m.client_id)continue;const k=m.source_system+'|'+String(m.ethos_name||'').trim();if(!aliases.has(k))aliases.set(k,new Set());aliases.get(k).add(m.client_id)}
 const latest=new Map();
 for(const o of orders){if(o.docstatus===2)continue;const k=o.source_system+'|'+BASE_FILE(o.name);const prev=latest.get(k);if(!prev||revision(o.name)>revision(prev.name))latest.set(k,o)}
 const files=[];let unresolved=0;
 for(const o of latest.values()){
  if(o.docstatus!==1||['Completed','Closed','Cancelled'].includes(o.status))continue;
  const explicit=override.get(BASE_FILE(o.name));
  const a=aliases.get(o.source_system+'|'+String(o.customer_name||'').trim());
  const b=aliases.get(o.source_system+'|'+String(o.consignee||'').trim());
  const candidates=explicit?new Set([explicit]):a?.size?a:b;
  if(!candidates||candidates.size!==1){unresolved++;continue}
  files.push({name:o.name,clientId:[...candidates][0],location:o.job_location||'',status:o.status,bl:o.bl_number||'',source:o.source_system,ownerSource:explicit?'Explicit cargo owner':a?.size?'Verified customer mapping':'Verified consignee mapping'});
 }
 return {files:files.sort((x,y)=>y.name.localeCompare(x.name)),unresolved};
}
export async function dispatchWorkspace(req,{fetcher=fetch,now=Date.now()}={}){
 try{
  if(req.method!=='GET')return json({error:'Method not allowed.'},405);
  const token=(req.headers.get('Authorization')||'').match(/^Bearer ([A-Za-z0-9._-]{20,8192})$/)?.[1];
  if(!token)throw new GateError(401,'Sign in with your Auto Trucks account.');
  const headers={apikey:PUBLIC_KEY,Authorization:'Bearer '+token,Accept:'application/json'};let calls=0;
  const get=async path=>{
   if(++calls>45)throw new GateError(503,'Too many records to load safely. Narrow the date.');
   const r=await fetcher(ROOT+path,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(12000)});
   if(r.status===401)throw new GateError(401,'Session expired.');
   if(r.status===403)throw new GateError(403,'Control Tower permissions denied these records.');
   if(!r.ok)throw new GateError(502,'Control Tower records temporarily unavailable.');
   return r.json();
  };
  const read=async(table,cols,filters={},max=10000)=>{
   const q=new URLSearchParams({select:cols,...filters});const rows=[];
   for(let off=0;;off+=1000){q.set('limit',filters.limit||'1000');q.set('offset',String(off));const part=await get('/rest/v1/'+table+'?'+q);
    if(!Array.isArray(part))throw new GateError(502,'Unexpected data response.');
    rows.push(...part);if(filters.limit||part.length<1000)return rows;if(rows.length>=max)throw new GateError(503,'Record limit reached. No partial results returned.')}
  };
  const user=await get('/auth/v1/user');
  if(!user?.id||!/^[0-9a-f-]{36}$/i.test(user.id))throw new GateError(401,'Invalid session.');
  const profile=(await read('profiles','id,full_name,active,permissions,pages,bases,all_bases,must_change_password',{id:'eq.'+user.id,limit:'1'}))[0];
  if(!profile?.active||!Array.isArray(profile.permissions))throw new GateError(403,'Active Auto Trucks account required.');
  const p=new Set(profile.permissions);
  const pages=levelsOf(profile.permissions,profile.pages);
  if(!p.size&&!profile.pages?.length)throw new GateError(403,'No pages are switched on for your account. Ask your administrator.');
  const today=new Date(now+10800000).toISOString().slice(0,10),yesterday=new Date(now+10800000-86400000).toISOString().slice(0,10),tomorrow=new Date(now+10800000+86400000).toISOString().slice(0,10);
  const params=new URL(req.url).searchParams;const date=params.get('date')||today;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)throw new GateError(400,'Choose a valid date.');
  if(!['any_date','users','history','dashboard'].some(x=>p.has(x))&&date<yesterday)throw new GateError(403,'This account cannot view that date.');
  const allBases=await read('bases','id,name,has_shifts',{active:'eq.true',order:'sort_order.asc'});
  const bases=allBases.filter(b=>profile.all_bases||profile.bases?.includes(b.id));
  const base=params.get('base')||bases[0]?.id;
  if(!bases.some(b=>b.id===base))throw new GateError(403,'This account cannot work at that base.');
  const dateWritable=p.has('any_date')||(date>=yesterday&&date<=tomorrow);
  const prev=new Date(Date.parse(date+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  const isToday=date===today;
  const assign=!profile.must_change_password&&(p.has('job_control')&&!!pages.alerts||p.has('allocation.edit'));
  const view={
   trucks:read('trucks','id,plate,base_id,usual_driver_id,usual_trailer_id,wialon_unit_id,ownership,type,active',{active:'eq.true',merged_into_id:'is.null',order:'plate.asc'}),
   drivers:read('drivers','id,full_name,base_id,active'+(assign?',phone':''),{active:'eq.true',merged_into_id:'is.null',order:'full_name.asc'}),
   trailers:read('trailers','id,plate,active',{active:'eq.true',merged_into_id:'is.null',order:'plate.asc'}),
   clients:read('clients','id,name,active',{active:'eq.true',order:'name.asc'}),
   places:read('places','id,name,active',{active:'eq.true',order:'name.asc'}),
   placeSites:read('place_geofences','place_id,wialon_geofence_id',{order:'place_id.asc,wialon_geofence_id.asc'}),
   types:read('job_types','id,name,is_shunting,active',{active:'eq.true',order:'sort_order.asc'}),
   cargo:read('cargo_types','id,name,default_unit_type,active',{active:'eq.true',order:'sort_order.asc'}),
   statuses:read('statuses','id,name,is_final,system_only,active',{active:'eq.true',order:'sort_order.asc'}),
   jobs:read('allocation_jobs','id,date,base_id,slot,job_type_id,client_id,ethos_customer,ethos_customer_name,ethos_consignee,vessel,cargo_type_id,from_place_id,to_place_id,status_id,note,tracking_by,tracking_at,created_at',{date:'in.('+date+','+prev+')',order:'created_at.asc,id.asc'}),
   lines:read('allocation_trucks','id,job_id,date,base_id,slot,truck_id,trailer_id,driver_id,remarks,status,truck_status_id,job_file,job_file_state,created_at',{date:'in.('+date+','+prev+')',status:'eq.active',order:'created_at.asc,id.asc'}),
   shifts:read('shift_reports','date,base_id,shift,closed_at,closed_by_name,reopened_at,reopened_by_name,reopen_reason',{date:'eq.'+date,base_id:'eq.'+base,order:'shift.asc'}),
   trips:read('trip_lines','id,date,base_id,shift,truck_id,allocation_truck_id,trips,units,unit_type,container_no,dn_or_gate_pass,weight_t,remarks,nil_reason,on_road,road_trips,road_units,road_weight_t,started_date,started_shift,arrived_at,activity_kind,activity_ethos_customer,activity_customer_name,activity_ethos_consignee,activity_job_file,activity_file_state,activity_route,updated_at',{date:'eq.'+date,base_id:'eq.'+base,order:'created_at.asc,id.asc'}),
   road:get('/rest/v1/rpc/road_trips?'+new URLSearchParams({p_base:base})),
   arrived:read('trip_lines','id,date,shift,truck_id,started_date,started_shift,arrived_at,trips,units,unit_type,container_no,dn_or_gate_pass,weight_t',{base_id:'eq.'+base,started_date:'lte.'+date,date:'gte.'+date,arrived_at:'not.is.null',order:'date.asc,id.asc'}),
   daily:read('gps_daily','truck_id,km',{date:'eq.'+date,order:'truck_id.asc'}),
   locations:isToday?read('gps_last_position','truck_id,at,place,speed,lat,lon',{order:'truck_id.asc'}):Promise.resolve([]),
   saves:read('allocation_saves','date,base_id,slot,saved_at,saved_by_name',{date:'eq.'+date,base_id:'eq.'+base,order:'slot.asc'}),
  };
  view.handover=get('/rest/v1/rpc/ct_handover_context?'+new URLSearchParams({p_base:base,p_date:date}));
  if(!profile.must_change_password&&(pages.allocation||pages.shift||pages.reports))
   view.unassigned=get('/rest/v1/rpc/ct_report_unassigned?'+new URLSearchParams({p_base:base,p_date:date})).catch(()=>null);
  if(pages.allocation&&!profile.must_change_password) {
   view.fleet=get('/rest/v1/rpc/ct_fleet_board?'+new URLSearchParams({p_base:base,p_date:date})).catch(()=>null);
   view.ownership=get('/rest/v1/rpc/ct_base_summary?'+new URLSearchParams({p_date:date})).catch(()=>null);
  }
  else if(assign) view.ownership=get('/rest/v1/rpc/ct_base_summary?'+new URLSearchParams({p_date:date})).catch(()=>null);
  view.continuity=get('/rest/v1/rpc/ct_continuity_context?'+new URLSearchParams({p_base:base,p_date:date}));
  view.workSummary=get('/rest/v1/rpc/ct_work_summary?'+new URLSearchParams({p_base:base,p_date:date}));
  const fileAllowed=p.has('job_control')||p.has('allocation.edit')||p.has('shift.enter');
  if(p.has('job_control')||p.has('allocation.edit')) view.fileSelection=get('/rest/v1/rpc/ct_dispatch_choices');
  else if(p.has('shift.enter'))view.fileSelection=get('/rest/v1/rpc/ct_shift_activity_choices?'+new URLSearchParams({p_base:base}));
  if(!profile.must_change_password&&(p.has('job_control')&&pages.alerts||p.has('allocation.edit')&&pages.allocation))
   view.signals=get('/rest/v1/rpc/ct_file_signals?'+new URLSearchParams({p_base:base})).catch(()=>null);
  const keys=Object.keys(view),values=await Promise.all(Object.values(view));
  const data=Object.fromEntries(keys.map((k,i)=>[k,values[i]]));
  const selected=fileAllowed?data.fileSelection:{files:[],customers:[],consignees:[],customerSyncAt:null};
  delete data.fileSelection;
  return json({pages,...data,...selected,base,bases,allBases,date,prev,today,jobFilesAuthorized:fileAllowed,capabilities:{review:Boolean(profile.all_bases&&pages.jobs==='work'&&p.has('job_control')&&p.has('dashboard')&&!profile.must_change_password),assign,master:p.has('master_data'),allocate:p.has('allocation.edit')&&dateWritable,enter:p.has('shift.enter')&&dateWritable&&date<=today,close:p.has('shift.close')&&dateWritable&&date<=today,reopen:p.has('shift.reopen')&&dateWritable&&date<=today,finish:p.has('allocation.edit')||p.has('shift.enter'),staff:p.has('users'),dashboard:p.has('dashboard'),view:true,anyDate:p.has('any_date')},viewer:profile.full_name||'',mustChangePassword:profile.must_change_password===true,testOnly:false,source:'Auto Trucks Control Tower'});
 }catch(e){return json({error:e instanceof GateError?e.message:'Unable to load an authorized workspace.'},e instanceof GateError?e.status:502)}
}
