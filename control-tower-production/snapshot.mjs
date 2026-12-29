import {liveNormalize} from './engine.mjs';
import {levelsOf,TRACKING} from './public/access.mjs';
import {currentShift,HANDOVER_STATES} from './public/dispatch-model.mjs';
const URL_BASE='https://fsdecqszibvqgmkvwgai.supabase.co';
const PUBLIC_KEY='sb_publishable_D1HIGQxEZnGNAEI6Rfs_zg_oA_s5_22';
const DAY_MS=86400000;
const eatDay=d=>new Date(d+3*3600000).toISOString().slice(0,10);
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Authorization'}});
class HttpError extends Error{constructor(status,message){super(message);this.status=status}}
export async function buildSnapshot(request,{fetcher=fetch,now=Date.now()}={}){
 try{
  if(request.method!=='GET')return json({error:'Method not allowed'},405);
  const header=request.headers.get('Authorization')||'';
  const match=header.match(/^Bearer ([A-Za-z0-9._-]{20,8192})$/);
  if(!match)return json({error:'Sign in to view tracking data.'},401);
  const token=match[1];
  const headers={apikey:PUBLIC_KEY,Authorization:'Bearer '+token,Accept:'application/json'};
  let calls=0;
  const api=async path=>{
   if(++calls>46)throw new HttpError(503,'Data snapshot reached its request limit. Try again later.');
   // Only relative fixed endpoints, never user-supplied destination or credentials in query string.
   const res=await fetcher(URL_BASE+path,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(12000)});
   if(res.status===401)throw new HttpError(401,'Session expired. Sign in again.');
   if(res.status===403)throw new HttpError(403,'Your Control Tower account does not have permission for these records.');
   if(!res.ok)throw new HttpError(502,'The synchronized data service is temporarily unavailable.');
   return res.json();
  };
  const user=await api('/auth/v1/user');
  if(!user?.id||!/^[0-9a-f-]{36}$/i.test(user.id))throw new HttpError(401,'Invalid account session.');
  const select=async(table,fields,filters={},max=12000)=>{
   const q=new URLSearchParams({select:fields,...filters});const result=[];const limit=filters.limit?Number(filters.limit):1000;
   for(let offset=0;;offset+=limit){q.set('limit',String(limit));q.set('offset',String(offset));const rows=await api('/rest/v1/'+table+'?'+q);
    if(!Array.isArray(rows))throw new HttpError(502,'Unexpected response from synchronized data.');
    result.push(...rows);if(filters.limit||rows.length<limit)return result;
    if(result.length>=max)throw new HttpError(503,'Data snapshot exceeded its row limit; no incomplete totals returned.');
   }
  };
  const profile=(await select('profiles','id,active,permissions,pages,bases,all_bases,must_change_password',{id:'eq.'+user.id,limit:'1'}))[0];
  if(!profile?.active||!Array.isArray(profile.permissions))throw new HttpError(403,'Your account is not active. Ask your administrator.');
  const levels=levelsOf(profile.permissions,profile.pages);
  if(!TRACKING.some(p=>levels[p]))throw new HttpError(403,'Truck tracking is not switched on for your account.');
  // Ethos documents are readable only with the dashboard permission.
  const allowed=profile.permissions.includes('dashboard');
  const startDay=eatDay(now-6*DAY_MS),start=new Date(startDay+'T00:00:00+03:00').toISOString();
  // Use dispatch's shift date and authorized RPC. Do not read the private handover table.
  async function incomingHandovers(){
   if(!profile.all_bases&&!profile.bases?.length)return [];
   const {date,shift}=currentShift(now);
   const bases=await select('bases','id,has_shifts',{active:'eq.true',has_shifts:'eq.true',order:'id.asc'});
   const authorized=bases.filter(b=>profile.all_bases||profile.bases.includes(b.id));
   const groups=await Promise.all(authorized.map(async base=>{
    const params=new URLSearchParams({p_base:base.id,p_date:date});
    const context=await api('/rest/v1/rpc/ct_handover_context?'+params);
    return context.carry.filter(h=>h.target_shift===shift&&h.allocation_truck_id&&
     h.base_id===base.id&&Object.hasOwn(HANDOVER_STATES,h.state)).map(h=>({
      line:h.allocation_truck_id,truck:h.truck_id,base:base.id,state:h.state,
      label:HANDOVER_STATES[h.state],reportedAt:h.reported_at
     }));
   }));
   return groups.flat();
  }
  // Unfinished jobs of any age, including those older than the seven-day window.
  async function unfinishedWork(){
   const {date}=currentShift(now);
   const bases=(await select('bases','id,has_shifts',{active:'eq.true',order:'id.asc'})).filter(b=>profile.all_bases||profile.bases?.includes(b.id));
   return (await Promise.all(bases.map(b=>api('/rest/v1/rpc/ct_continuity_context?'+new URLSearchParams({p_base:b.id,p_date:date}))))).flatMap(c=>c.open_work.map(w=>({line:w.line_id,since:w.since,lines:w.lines})));
  }
  const q={
   desk:(levels.alerts||levels.delays)?api('/rest/v1/rpc/ct_tracking_desk'):Promise.resolve({}),
   shiftBases:select('bases','id,has_shifts',{active:'eq.true',order:'id.asc'}),
   openWork:unfinishedWork(),
   handovers:incomingHandovers(),
   trucks:select('trucks','id,plate,base_id,type,ownership,active,usual_driver_id,wialon_unit_id',{active:'eq.true',order:'plate.asc,id.asc'}),
   drivers:select('drivers','id,full_name,base_id,active',{active:'eq.true',order:'full_name.asc,id.asc'}),
   clients:select('clients','id,name,free_hours,active',{order:'name.asc,id.asc'}),
   places:select('places','id,name',{order:'name.asc,id.asc'}),
   statuses:select('statuses','id,name,step,is_final,problem',{order:'sort_order.asc'}),
   geofences:select('gps_geofences','wialon_id,name,site_type,shape,lat,lon,radius_m,points',{order:'name.asc,wialon_id.asc'}),
   clientGeofences:select('client_geofences','client_id,wialon_geofence_id,free_hours,role',{order:'wialon_geofence_id.asc,id.asc'}),
   positions:select('gps_last_position','truck_id,at,lat,lon,place,speed',{order:'at.desc,truck_id.asc'}),
   jobs:select('allocation_jobs','id,date,base_id,slot,client_id,ethos_customer,ethos_customer_name,ethos_consignee,from_place_id,to_place_id,status_id,updated_at',{date:'gte.'+startDay,order:'date.desc,id.asc'}),
   allocations:select('allocation_trucks','id,job_id,date,base_id,slot,truck_id,driver_id,status,truck_status_id,job_file,job_file_state,created_at,step_at,updated_at,finished_at,finished_how',{date:'gte.'+startDay,order:'date.desc,id.asc'}),
   visits:select('site_visits','id,truck_id,geofence_id,geofence_name,site_type,arrived_at,left_at,hours,ongoing',{or:'(arrived_at.gte.'+start+',ongoing.eq.true)',order:'arrived_at.desc,id.asc'}),
   stops:select('gps_stops','truck_id,started_at,ended_at,minutes,place,lat,lon',{ended_at:'gte.'+new Date(now-4*3600000).toISOString(),order:'ended_at.desc,truck_id.asc'}),
   gpsTrips:select('gps_trips','truck_id,started_at,ended_at,km',{started_at:'gte.'+start,order:'started_at.desc,truck_id.asc,ended_at.asc'}),
   gpsSync:select('gps_sync_log','at,ok,mode',{mode:'eq.positions',order:'at.desc',limit:'1'}).then(r=>r[0]||null),
   steps:select('truck_steps','id,line_id,truck_id,kind,step,at,source,site_name,voided_at',{date:'gte.'+startDay,voided_at:'is.null',order:'at.asc,id.asc'}),
   shiftLines:select('trip_lines','id,date,truck_id,allocation_truck_id,activity_kind,trips,units,on_road,nil_reason,arrived_at',{date:'gte.'+startDay,order:'date.asc,id.asc'})
  };
  if(allowed){
   q.notes=select('ethos_delivery_notes','name,docstatus,status,so_name,truck_id,plate,customer,customer_name,posting_date,is_return,source_system,company',{posting_date:'gte.'+startDay,order:'posting_date.desc,name.asc'});
   q.erpTrips=select('ethos_delivery_trips','name,docstatus,status,so_name,dn_name,plate,truck_id,departure_time,source_system,company',{departure_time:'gte.'+start,order:'departure_time.desc,name.asc'});
   q.links=select('ethos_links','kind,ethos_name,truck_id,rec_date,job_id,line_id,level,state,cancelled',{rec_date:'gte.'+startDay,order:'rec_date.desc,id.asc'});
   q.ethosSync=select('ethos_sync_log','at,ok,mode',{order:'at.desc',limit:'1'}).then(r=>r[0]||null);
  }
  const names=Object.keys(q),values=await Promise.all(Object.values(q));
  const raw={...Object.fromEntries(names.map((n,i)=>[n,values[i]])),ethosAllowed:allowed,startDay,orders:[]};
  raw.notes??=[];raw.erpTrips??=[];raw.links??=[];raw.ethosSync??=null;
  const loaded=new Set(raw.allocations.map(a=>a.id)),older=raw.openWork.map(w=>w.line).filter(id=>!loaded.has(id));
  for(let i=0;i<older.length;i+=50){
   const rows=await select('allocation_trucks','id,job_id,date,base_id,slot,truck_id,driver_id,status,truck_status_id,job_file,job_file_state,created_at,step_at,updated_at,finished_at,finished_how',{id:'in.('+older.slice(i,i+50).join(',')+')',order:'id.asc'});
   raw.allocations.push(...rows);
   const known=new Set(raw.jobs.map(j=>j.id)),need=[...new Set(rows.map(a=>a.job_id))].filter(id=>!known.has(id));
   if(need.length)raw.jobs.push(...await select('allocation_jobs','id,date,base_id,slot,client_id,ethos_customer,ethos_customer_name,ethos_consignee,from_place_id,to_place_id,status_id,updated_at',{id:'in.('+need.join(',')+')',order:'id.asc'}));
  }
  if(allowed){
   const validID=s=>typeof s==='string'&&/^[\w .:/-]{1,120}$/.test(s);
   const known=new Set(raw.notes.map(n=>n.name));
   const missing=[...new Set([...raw.erpTrips.map(t=>t.dn_name),...raw.links.filter(l=>l.kind==='note').map(l=>l.ethos_name)].filter(s=>validID(s)&&!known.has(s)))];
   const orderNames=[...new Set(raw.erpTrips.map(t=>t.so_name).filter(validID))];
   const batches=a=>{const b=[];for(let i=0;i<a.length;i+=50)b.push(a.slice(i,i+50));return b};
   const toFilter=b=>'in.('+b.map(s=>'"'+s+'"').join(',')+')';
   if(missing.length)raw.notes.push(...(await Promise.all(batches(missing).map(b=>select('ethos_delivery_notes','name,docstatus,status,so_name,truck_id,plate,customer,customer_name,posting_date,is_return,source_system,company',{name:toFilter(b),order:'name.asc'})))).flat());
   if(orderNames.length)raw.orders=(await Promise.all(batches(orderNames).map(b=>select('ethos_sales_orders','name,customer_name,job_location',{name:toFilter(b),order:'name.asc'})))).flat();
  }
  return json(liveNormalize(raw,now));
 }catch(err){
  if(err instanceof HttpError)return json({error:err.message},err.status);
  // Do not log tokens, records, request headers, or backend error detail.
  return json({error:'Unable to assemble a complete authorized snapshot. Please retry.'},502);
 }
}
