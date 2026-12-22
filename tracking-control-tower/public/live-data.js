/* Production read-only control tower. Supabase Auth + existing production RLS.
   The only production data operations are authenticated GET requests. */
const LIVE_GPS_STALE_MINS=15, LIVE_REFRESH_MS=60000, LIVE_ERP_STALE_MINS=45;
let liveSession=null,liveProfile=null,liveInFlight=false,liveError='',liveCache=new Map(),liveTimer=null,liveGeneration=0;
const liveIso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():'';
const liveStr=v=>v==null?'':String(v);
const liveNumber=v=>v===null||v===''||v===undefined?null:Number.isFinite(Number(v))?Number(v):null;
const liveMap=(arr,key='id')=>new Map(arr.map(r=>[String(r[key]),r]));
const liveDay=v=>{if(!v||!Number.isFinite(Date.parse(v)))return '';return new Date(new Date(v).getTime()+3*3600000).toISOString().slice(0,10)};
const liveDateStart=d=>new Date(d+'T00:00:00+03:00').toISOString();
const liveAgo=(at,now)=>at?Math.max(0,(now-Date.parse(at))/3600000):null;
const liveLatest=(arr,key,ts)=>{const m=new Map();for(const r of arr){const k=String(r[key]);if(!m.has(k)||Date.parse(r[ts]||'')>Date.parse(m.get(k)[ts]||''))m.set(k,r)}return m};
class LiveAuthError extends Error{}
function liveEmail(v){v=v.trim();if(v.includes('@'))return v.toLowerCase();let n=v.replace(/[^0-9]/g,'');if(n.startsWith('0')&&n.length===10)n='254'+n.slice(1);if(n.length===9&&/^[17]/.test(n))n='254'+n;if(!/^254[17][0-9]{8}$/.test(n))throw Error('Enter your Auto Trucks email or Kenyan phone number.');return n+'@phone.ops.autotrucks.co.ke'}
async function liveHttp(path,options={}){
 const res=await fetch(LIVE_CONFIG.url+path,{...options,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(25000),headers:{apikey:LIVE_CONFIG.publishableKey,Accept:'application/json',...(options.headers||{})}});
 const j=await res.json().catch(()=>null);
 if(!res.ok){if(res.status===400&&path.includes('grant_type=password'))throw new LiveAuthError('Sign-in rejected. Check your Auto Trucks email/phone and password.');if(res.status===401)throw new LiveAuthError('Your Auto Trucks session has expired or credentials were rejected. Sign in again.');if(res.status===403)throw Error('Your Auto Trucks account does not have permission for this data.');if(res.status===429)throw Error('Data service is busy. Please try again shortly.');throw Error('Data service request failed (HTTP '+res.status+').')}
 return j;
}
function liveInstallSession(j){if(!j?.access_token||!j?.refresh_token||!j?.user?.id)throw new LiveAuthError('No valid Auto Trucks session was returned.');liveSession={token:j.access_token,refresh:j.refresh_token,userId:j.user.id,expiresAt:Date.now()+Math.max(30,Number(j.expires_in)||3600)*1000}}
async function liveLogin(identity,password){
 const email=liveEmail(identity);
 const j=await liveHttp('/auth/v1/token?grant_type=password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
 liveInstallSession(j);liveCache.clear();
 await liveVerifyProfile();
}
async function liveEnsureToken(){
 if(!liveSession)throw new LiveAuthError('Sign in with your existing Auto Trucks account.');
 if(liveSession.expiresAt-Date.now()<90000){
  let j=await liveHttp('/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refresh_token:liveSession.refresh})});liveInstallSession(j)
 }
 return liveSession.token;
}
async function liveSelect(table,select,filters={},opt={}){
 if(!liveSession)throw new LiveAuthError('Sign in to continue.');
 const token=liveSession.token;const q=new URLSearchParams({select,...filters});
 const rows=[];const max=opt.max||12000;const oneLimit=filters.limit?Number(filters.limit):null;let offset=0;
 // Explicit limit/offset avoids PostgREST maximum page-size truncation.
 while(true){
  q.set('limit',String(oneLimit||1000));q.set('offset',String(offset));
  const j=await liveHttp('/rest/v1/'+table+'?'+q.toString(),{method:'GET',headers:{Authorization:'Bearer '+token}});
  if(!Array.isArray(j))throw Error('Unexpected '+table+' response.');
  rows.push(...j);
  if(oneLimit||j.length<1000)break;
  offset+=j.length;if(offset>=max)throw Error(table+' exceeded the safety limit; narrow the date range.');
 }
 return rows;
}
async function liveVerifyProfile(){
 await liveEnsureToken();
 const rows=await liveSelect('profiles','id,active,role,permissions,all_bases,bases',{id:'eq.'+liveSession.userId});
 const p=rows[0];if(!p||!p.active)throw new LiveAuthError('Your Auto Trucks account is inactive or unavailable.');
 if(!Array.isArray(p.permissions)||!p.permissions.includes('dashboard'))throw new LiveAuthError('Access denied: your existing Auto Trucks account needs Dashboard permission. Ask your Auto Trucks administrator.');
 // Do not use the browser-supplied role to bypass RLS. The API itself enforces each SELECT.
 if(liveProfile?.permissions?.includes('job_control')&&!p.permissions.includes('job_control'))throw new LiveAuthError('Your ERP permission changed. Sign in again to refresh access.');liveProfile=p;return p;
}
async function liveCached(name,fn,ttl,force=false){
 const prev=liveCache.get(name);
 if(!force&&prev&&Date.now()-prev.at<ttl)return prev.value;
 const value=await fn();liveCache.set(name,{at:Date.now(),value});return value;
}
function geoDistance(a,b,c,d){let r=Math.PI/180;const h=Math.sin((c-a)*r/2)**2+Math.cos(a*r)*Math.cos(c*r)*Math.sin((d-b)*r/2)**2;return 6371000*2*Math.asin(Math.min(1,Math.sqrt(h)))}
function geoContains(g,lat,lon){
 if(!Number.isFinite(lat)||!Number.isFinite(lon))return false;
 if(g.shape==='circle'&&liveNumber(g.lat)!=null&&liveNumber(g.lon)!=null&&liveNumber(g.radius_m)>0)return geoDistance(lat,lon,Number(g.lat),Number(g.lon))<=Number(g.radius_m);
 if(g.shape==='polygon'&&Array.isArray(g.points)&&g.points.length>=3){
  // Existing Wialon sync stores each point as [latitude, longitude].
  let inside=false;
  for(let i=0,j=g.points.length-1;i<g.points.length;j=i++){const [yi,xi]=g.points[i].map(Number),[yj,xj]=g.points[j].map(Number);if(![yi,xi,yj,xj].every(Number.isFinite))return false;if(((yi>lat)!==(yj>lat))&&(lon<(xj-xi)*(lat-yi)/(yj-yi)+xi))inside=!inside}
  return inside;
 }
 return false;
}
function liveNormalize(raw,nowMs=Date.now()){
 const now=new Date(nowMs).toISOString(),today=liveDay(now),trucksSrc=raw.trucks,driverIndex=liveMap(raw.drivers),clientIndex=liveMap(raw.clients),placeIndex=liveMap(raw.places),statusIndex=liveMap(raw.statuses),jobIndex=liveMap(raw.jobs),truckIndex=liveMap(trucksSrc),posIndex=liveLatest(raw.positions,'truck_id','at'),geofenceIndex=liveMap(raw.geofences,'wialon_id');
 const truckName=id=>truckIndex.get(String(id))?.plate||'Unmapped truck';
 const driverName=id=>driverIndex.get(String(id))?.full_name||'Unassigned';
 const byClientGeo=new Map(raw.clientGeofences.map(g=>[String(g.wialon_geofence_id),g]));
 const noteMap=liveMap(raw.notes,'name'),orderMap=liveMap(raw.orders,'name');
 const allocationMap=liveMap(raw.allocations);
 const noteLinks=new Map(),tripLinks=new Map();
 for(const l of raw.links){if(l.cancelled||l.state==='rejected'||!l.line_id)continue;const m=l.kind==='note'?noteLinks:tripLinks;const k=String(l.line_id);if(!m.has(k))m.set(k,[]);m.get(k).push(l)}
 const jobs=[];
 for(const a of raw.allocations){
  const job=jobIndex.get(String(a.job_id));if(!job||!truckIndex.has(String(a.truck_id))||a.status==='replaced')continue;
  const s=statusIndex.get(String(a.truck_status_id||job.status_id));const status=s?.name||'Allocated';
  const linked=(noteLinks.get(String(a.id))||[]).filter(l=>noteMap.has(String(l.ethos_name)));
  const verified=linked.find(l=>l.state==='confirmed'&&noteMap.get(String(l.ethos_name))?.docstatus===1&&!noteMap.get(String(l.ethos_name))?.is_return);
  const candidate=linked.find(l=>l.level==='sure'||l.level==='suggested');
  const deliveryEvidence=!raw.ethosAllowed?'Restricted':verified?'Confirmed link':candidate?'Candidate link':'No confirmed link';
  const cust=clientIndex.get(String(job.client_id));
  jobs.push({id:String(a.id),reference:a.job_file||String(job.id).slice(0,8),truck:String(a.truck_id),truckPlate:truckName(a.truck_id),driver:driverName(a.driver_id),customer:cust?.name||'Unassigned customer',origin:placeIndex.get(String(job.from_place_id))?.name||'Unknown',destination:placeIndex.get(String(job.to_place_id))?.name||'Unknown',status,source:'Auto Trucks allocation',date:job.date,dispatchAt:'',arrivalAt:s?.step==='arrived'?liveIso(a.step_at):'',departureAt:'',deliveryEvidence,finishedAt:liveIso(a.finished_at),dispatchStateAt:liveIso(a.step_at||a.updated_at),clientId:job.client_id||'',allocationId:job.id,deliveryNote:verified?.ethos_name||candidate?.ethos_name||''})
 }
 const recentJob=liveLatest(jobs.filter(j=>j.date===today&&!['Completed','Cancelled','Replaced'].includes(j.status)),'truck','dispatchStateAt');
 const allVisitsByTruck=new Map();for(const v of raw.visits){let key=String(v.truck_id);if(!allVisitsByTruck.has(key))allVisitsByTruck.set(key,[]);allVisitsByTruck.get(key).push(v)}
 const activeStops=liveLatest(raw.stops,'truck_id','ended_at');
 const trucks=trucksSrc.map(t=>{
  const id=String(t.id),p=posIndex.get(id),job=recentJob.get(id),lat=liveNumber(p?.lat),lon=liveNumber(p?.lon),speed=liveNumber(p?.speed),fix=liveIso(p?.at),age=liveAgo(fix,nowMs);
  const stale=age==null||age*60>LIVE_GPS_STALE_MINS;
  const matches=raw.geofences.filter(g=>geoContains(g,lat,lon)).sort((a,b)=>({customer:0,loading:1,yard:2,border:3,other:4}[a.site_type]??5)-({customer:0,loading:1,yard:2,border:3,other:4}[b.site_type]??5));
  const geo=matches[0];
  const visits=allVisitsByTruck.get(id)||[];
  const open=geo?visits.filter(v=>v.ongoing&&String(v.geofence_id)===String(geo.wialon_id)&&v.arrived_at&&Date.parse(v.arrived_at)<=Date.parse(fix)).sort((a,b)=>Date.parse(b.arrived_at)-Date.parse(a.arrived_at))[0]:null;
  // Open visit must agree with the current GPS position. Unknown arrivals remain unknown.
  let arrival=open?liveIso(open.arrived_at):'',dwell=arrival?liveAgo(arrival,Date.parse(fix)):null;
  const stop=activeStops.get(id);
  let stopHours=null;
  if(!stale&&speed!=null&&speed<=2&&stop&&stop.ended_at&&fix&&Math.abs(Date.parse(fix)-Date.parse(stop.ended_at))<=LIVE_GPS_STALE_MINS*60000&&liveNumber(stop.lat)!=null&&liveNumber(stop.lon)!=null&&lat!=null&&lon!=null&&geoDistance(lat,lon,Number(stop.lat),Number(stop.lon))<=250){stopHours=liveNumber(stop.minutes)!=null?Number(stop.minutes)/60:null}
  let status=stale?'Offline':speed==null?'Unknown motion':speed>2?'Moving':geo?.site_type==='customer'?'At customer':geo?.site_type==='yard'?'At yard':geo&&['loading','border'].includes(geo.site_type)?'At site':stopHours!=null&&stopHours>=1?'Idle':'Stationary';
  if(status==='Idle')dwell=stopHours;
  if(status==='Moving'||status==='Offline')dwell=null;
  const mapped=geo?byClientGeo.get(String(geo.wialon_id)):null;
  const inferredClient=mapped?clientIndex.get(String(mapped.client_id)):undefined;
  const customer=status==='At customer'?(inferredClient?.name||geo?.name||'Unmapped customer'):'';
  const clientHours=liveNumber(mapped?.free_hours)??liveNumber(inferredClient?.free_hours);
  const sla=clientHours!=null&&clientHours>=0?clientHours:4;
  return {id,registration:t.plate,driverId:String(job?.driver?raw.allocations.find(a=>String(a.id)===job.id)?.driver_id||t.usual_driver_id||'':t.usual_driver_id||''),driver:job?.driver||driverName(t.usual_driver_id),status,location:geo?.name||p?.place||'No current GPS fix',lat,lon,speed,dwell,customer,jobId:job?.id||'',updatedAt:fix,arrival,sla,slaSource:clientHours!=null&&clientHours>=0?'Configured customer SLA':'Illustrative 4-hour review threshold',fixState:!fix?'No GPS fix':stale?'Stale GPS fix':'Recent GPS fix',stopEvidence:status==='Idle'?'Recent completed stop, still stationary; verify continuity':arrival?'Matched open geofence visit':'Arrival or stop duration unverified',baseId:t.base_id||'',ownership:t.ownership||'',wialonLinked:Boolean(t.wialon_unit_id),geofenceType:geo?.site_type||''}
 });
 const driverAssignments=new Map(trucks.filter(t=>t.driverId).map(t=>[t.driverId,t]));
 const drivers=raw.drivers.map(d=>{const t=driverAssignments.get(String(d.id));return {id:String(d.id),name:d.full_name,truck:t?.id||'',truckPlate:t?.registration||'Unassigned',phone:'Not displayed',status:t?'Assigned':'Unassigned',baseId:d.base_id||''}});
 const erpTrips=raw.erpTrips.filter(x=>x.docstatus!==2&&x.status!=='Cancelled').map(t=>{
  const tid=t.truck_id?String(t.truck_id):'',dn=noteMap.get(String(t.dn_name)),so=orderMap.get(String(t.so_name)),link=raw.links.find(l=>l.kind==='trip'&&l.ethos_name===t.name&&!l.cancelled&&l.state!=='rejected');
  const job=link?.line_id?jobs.find(j=>j.id===String(link.line_id)):null;
  return {id:t.name,truck:tid,truckPlate:tid?truckName(tid):(t.plate||'Unmapped'),jobId:job?.id||'',jobReference:job?.reference||'',customer:dn?.customer_name||so?.customer_name||dn?.customer||'Unmapped',origin:job?.origin||'Not recorded',destination:job?.destination||so?.job_location||'Not recorded',start:liveIso(t.departure_time),end:'',distance:null,status:liveStr(t.status)||'Unknown',deliveryNote:t.dn_name||'',noteStatus:dn?.status||'Not available',linkState:link?link.state==='confirmed'?'Confirmed allocation link':link.level||'Unconfirmed':'No allocation link',source:'Ethos',sourceSystem:t.source_system||''}
 });
 const erpByTruckDay=new Map();
 erpTrips.forEach(t=>{if(t.truck&&t.start){const k=t.truck+'|'+liveDay(t.start);if(!erpByTruckDay.has(k))erpByTruckDay.set(k,[]);erpByTruckDay.get(k).push(t)}});
 const ethosFresh=raw.ethosAllowed&&raw.ethosSync?.ok&&liveAgo(raw.ethosSync.at,nowMs)*60<=LIVE_ERP_STALE_MINS;
 const trips=raw.gpsTrips.filter(t=>truckIndex.has(String(t.truck_id))).map((t,i)=>{
  const tid=String(t.truck_id),start=liveIso(t.started_at),end=liveIso(t.ended_at);
  const candidateList=erpByTruckDay.get(tid+'|'+liveDay(start))||[];
  const job=currentJobForTrip(jobs,tid,liveDay(start));
  const match=raw.ethosAllowed?(candidateList.length?'ERP candidate':ethosFresh?'GPS only · review':'ERP stale · unverified'):'ERP restricted';
  return {id:'GPS-'+tid+'-'+start+'-'+i,truck:tid,truckPlate:truckName(tid),jobId:job?.id||'',jobReference:job?.reference||'',customer:job?.customer||'Unassigned',origin:'Not supplied by trip feed',destination:'Not supplied by trip feed',start,end,distance:liveNumber(t.km),status:match,source:'Wialon GPS',candidateCount:candidateList.length}
 });
 const events=[];
 for(const v of raw.visits){if(!truckIndex.has(String(v.truck_id)))continue;const geo=geofenceIndex.get(String(v.geofence_id)),cg=byClientGeo.get(String(v.geofence_id)),client=cg?clientIndex.get(String(cg.client_id)):null;
  for(const [typ,at] of [['Arrival',v.arrived_at],['Departure',v.left_at]])if(at){const stamp=liveIso(at),j=currentJobForTrip(jobs,String(v.truck_id),liveDay(stamp));events.push({id:String(v.id)+'-'+typ,truck:String(v.truck_id),truckPlate:truckName(v.truck_id),jobId:j?.id||'',customer:client?.name||'Unmapped',geofence:v.geofence_name||geo?.name||'Unknown',type:typ,at:stamp,lat:null,lon:null,source:'Wialon site visit'})}
 }
 const invoices=raw.notes.filter(n=>n.docstatus===1&&!n.is_return);
 const delivered=invoices.filter(n=>n.status==='Completed'&&n.posting_date>=raw.startDay&&n.posting_date<=today);
 return {environment:'production',generatedAt:now,source:'Existing Supabase Auto · read-only',trucks,drivers,jobs,trips,events,erpTrips,ethosAllowed:raw.ethosAllowed,ethosFresh,completedNotes:delivered.map(n=>({id:n.name,date:n.posting_date,customer:n.customer_name||n.customer||'Unmapped',truck:n.truck_id?String(n.truck_id):''})),gpsSync:raw.gpsSync,ethosSync:raw.ethosSync,live:true,sourceCounts:{positions:raw.positions.length,active:trucks.length,visits:raw.visits.length},historyStart:raw.startDay}
}
function currentJobForTrip(jobs,truck,day){const js=jobs.filter(x=>x.truck===truck&&x.date===day&&x.status!=='Cancelled'&&x.status!=='Replaced');return js.length===1?js[0]:null}
async function liveSnapshot(force=false){
 const profile=await liveVerifyProfile();const ethosAllowed=profile.permissions.includes('job_control');
 const now=Date.now(),today=liveDay(new Date(now).toISOString()),startDay=liveDay(new Date(now-6*86400000).toISOString()),start=liveDateStart(startDay);
 let c=(name,table,cols,filters={},ttl=300000)=>liveCached(name,()=>liveSelect(table,cols,filters),ttl,force);
 // Master registries and ERP refresh every five minutes; positions/visits refresh every minute.
 const queries={
 trucks:c('trucks','trucks','id,plate,base_id,type,ownership,active,usual_driver_id,wialon_unit_id',{active:'eq.true',order:'plate.asc'}),
 drivers:c('drivers','drivers','id,full_name,base_id,active',{active:'eq.true',order:'full_name.asc'}),
 clients:c('clients','clients','id,name,free_hours,active',{order:'name.asc'}),
 places:c('places','places','id,name',{order:'name.asc'}),
 statuses:c('statuses','statuses','id,name,step,is_final,problem',{order:'sort_order.asc'}),
 geofences:c('geofences','gps_geofences','wialon_id,name,site_type,shape,lat,lon,radius_m,points',{order:'name.asc'}),
 clientGeofences:c('clientGeofences','client_geofences','client_id,wialon_geofence_id,free_hours',{order:'wialon_geofence_id.asc'}),
 positions:c('positions','gps_last_position','truck_id,at,lat,lon,place,speed',{order:'at.desc'},LIVE_REFRESH_MS-5000),
 jobs:c('jobs','allocation_jobs','id,date,client_id,from_place_id,to_place_id,status_id,updated_at',{date:'gte.'+startDay,order:'date.desc,id.asc'},300000),
 allocations:c('allocations','allocation_trucks','id,job_id,date,truck_id,driver_id,status,truck_status_id,job_file,step_at,updated_at,finished_at',{date:'gte.'+startDay,order:'date.desc,id.asc'},300000),
 visits:c('visits','site_visits','id,truck_id,geofence_id,geofence_name,site_type,arrived_at,left_at,hours,ongoing',{or:'(arrived_at.gte.'+start+',ongoing.eq.true)',order:'arrived_at.desc,id.asc'},LIVE_REFRESH_MS-5000),
 stops:c('stops','gps_stops','truck_id,started_at,ended_at,minutes,place,lat,lon',{ended_at:'gte.'+new Date(now-4*3600000).toISOString(),order:'ended_at.desc,truck_id.asc'},LIVE_REFRESH_MS-5000),
 gpsTrips:c('gpsTrips','gps_trips','truck_id,started_at,ended_at,km',{started_at:'gte.'+start,order:'started_at.desc,truck_id.asc'},300000),
 gpsSync:c('gpsSync','gps_sync_log','at,ok,mode',{order:'at.desc',limit:'1'},LIVE_REFRESH_MS-5000).then(rs=>rs[0]||null)
 };
 if(ethosAllowed){
  queries.notes=c('notes','ethos_delivery_notes','name,docstatus,status,so_name,truck_id,plate,customer,customer_name,posting_date,is_return,source_system',{posting_date:'gte.'+startDay,order:'posting_date.desc,name.asc'});
  queries.erpTrips=c('erpTrips','ethos_delivery_trips','name,docstatus,status,so_name,dn_name,plate,truck_id,departure_time,source_system',{departure_time:'gte.'+start,order:'departure_time.desc,name.asc'});
  queries.links=c('links','ethos_links','kind,ethos_name,truck_id,rec_date,job_id,line_id,level,state,cancelled',{rec_date:'gte.'+startDay,order:'rec_date.desc,ethos_name.asc'});
  queries.ethosSync=c('ethosSync','ethos_sync_log','at,ok,mode',{order:'at.desc',limit:'1'},300000).then(rs=>rs[0]||null);
 }
 const names=Object.keys(queries),values=await Promise.all(Object.values(queries));const raw=Object.fromEntries(names.map((n,i)=>[n,values[i]]));raw.ethosAllowed=ethosAllowed;raw.startDay=startDay;raw.notes??=[];raw.erpTrips??=[];raw.links??=[];raw.ethosSync??=null;raw.orders=[];
 // Retrieve referenced delivery notes posted before the period, rather than silently marking them missing.
 if(ethosAllowed){const known=new Set(raw.notes.map(n=>n.name));const missing=[...new Set(raw.erpTrips.map(t=>t.dn_name).filter(s=>typeof s==='string'&&/[A-Za-z0-9]/.test(s)&&s.length<120&&!/[",()]/.test(s)&&!known.has(s)))];let groups=[];for(let i=0;i<missing.length;i+=50)groups.push(missing.slice(i,i+50));if(groups.length){const extra=(await Promise.all(groups.map(batch=>c('notes-extra-'+batch.join('|'),'ethos_delivery_notes','name,docstatus,status,so_name,truck_id,plate,customer,customer_name,posting_date,is_return,source_system',{name:'in.('+batch.map(s=>'"'+s+'"').join(',')+')',order:'name.asc'})))).flat();raw.notes=[...raw.notes,...extra]}}
 // Fetch only referenced sales orders, avoiding broad customer/financial data reads.
 if(ethosAllowed){const orderNames=[...new Set(raw.erpTrips.map(t=>t.so_name).filter(s=>typeof s==='string'&&/^[\w .:/-]{1,100}$/.test(s)))];if(orderNames.length){let batches=[];for(let i=0;i<orderNames.length;i+=50)batches.push(orderNames.slice(i,i+50));raw.orders=(await Promise.all(batches.map((batch,i)=>c('orders-'+batch.join('|'),'ethos_sales_orders','name,customer_name,job_location',{name:'in.('+batch.map(s=>'"'+s+'"').join(',')+')',order:'name.asc'})))).flat()}}
 return liveNormalize(raw,now)
}
