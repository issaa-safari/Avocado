const LIVE_GPS_STALE_MINS=15, LIVE_REFRESH_MS=120000, LIVE_ERP_STALE_MINS=45;
const liveIso=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():'';
const liveStr=v=>v==null?'':String(v);
const liveNumber=v=>v===null||v===''||v===undefined?null:Number.isFinite(Number(v))?Number(v):null;
const liveMap=(arr,key='id')=>new Map(arr.map(r=>[String(r[key]),r]));
const liveDay=v=>{if(!v||!Number.isFinite(Date.parse(v)))return '';return new Date(new Date(v).getTime()+3*3600000).toISOString().slice(0,10)};
const liveDateStart=d=>new Date(d+'T00:00:00+03:00').toISOString();
const liveAgo=(at,now)=>at?Math.max(0,(now-Date.parse(at))/3600000):null;
const liveLatest=(arr,key,ts)=>{const m=new Map();for(const r of arr){const k=String(r[key]);if(!m.has(k)||Date.parse(r[ts]||'')>Date.parse(m.get(k)[ts]||''))m.set(k,r)}return m};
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
export function liveNormalize(raw,nowMs=Date.now()){
 raw={steps:[],shiftLines:[],...raw};
 const now=new Date(nowMs).toISOString(),today=liveDay(now),trucksSrc=raw.trucks,driverIndex=liveMap(raw.drivers),clientIndex=liveMap(raw.clients),placeIndex=liveMap(raw.places),statusIndex=liveMap(raw.statuses),jobIndex=liveMap(raw.jobs),truckIndex=liveMap(trucksSrc),posIndex=liveLatest(raw.positions,'truck_id','at'),geofenceIndex=liveMap(raw.geofences,'wialon_id');
 const truckName=id=>truckIndex.get(String(id))?.plate||'Unmapped truck';
 const driverName=id=>driverIndex.get(String(id))?.full_name||'Unassigned';
 const geoMaps=new Map();
 for(const m of raw.clientGeofences){const k=String(m.wialon_geofence_id);if(!geoMaps.has(k))geoMaps.set(k,[]);geoMaps.get(k).push(m)}
 const byClientGeo=new Map([...geoMaps].filter(([k,ms])=>ms.length===1&&clientIndex.get(String(ms[0].client_id))?.active!==false&&clientIndex.has(String(ms[0].client_id))).map(([k,ms])=>[k,ms[0]]));
 const stepsByLine=new Map(),shiftByLine=new Map();
 for(const step of raw.steps){if(step.voided_at||!step.line_id)continue;const k=String(step.line_id);if(!stepsByLine.has(k))stepsByLine.set(k,[]);stepsByLine.get(k).push(step)}
 for(const line of raw.shiftLines){if(!line.allocation_truck_id||line.activity_kind==='secondary')continue;const k=String(line.allocation_truck_id);if(!shiftByLine.has(k))shiftByLine.set(k,[]);shiftByLine.get(k).push(line)}

 const noteMap=liveMap(raw.notes,'name'),orderMap=liveMap(raw.orders,'name');
 const handovers=liveMap(raw.handovers||[],'line');
 const openWork=liveMap(raw.openWork||[],'line');
 const timelines=new Map();
 const conflicts=new Map();
 const noteLinks=new Map(),tripLinks=new Map();
 for(const l of raw.links){if(l.cancelled||l.state==='rejected'||!l.line_id)continue;const m=l.kind==='note'?noteLinks:tripLinks;const k=String(l.line_id);if(!m.has(k))m.set(k,[]);m.get(k).push(l)}
 const jobs=[];
 for(const a of raw.allocations){
  const job=jobIndex.get(String(a.job_id));if(!job||!truckIndex.has(String(a.truck_id))||a.status==='replaced')continue;
  const s=statusIndex.get(String(a.truck_status_id||job.status_id));const status=s?.name||'Allocated';
  const linked=(noteLinks.get(String(a.id))||[]).filter(l=>noteMap.has(String(l.ethos_name)));
  const recordedSteps=(stepsByLine.get(String(a.id))||[]).filter(x=>String(x.truck_id)===String(a.truck_id)).sort((x,y)=>String(x.at).localeCompare(String(y.at)));
  const reviewedShifts=(shiftByLine.get(String(a.id))||[]).filter(x=>String(x.truck_id)===String(a.truck_id));
  const stepAt=name=>liveIso(recordedSteps.find(x=>x.step===name)?.at);
  const recordedOffloaded=recordedSteps.some(x=>x.step==='offloaded')||['Offloaded','On Way Back','Back in Yard','Completed'].includes(status);
  const reportedTrips=reviewedShifts.reduce((s,x)=>s+(!x.on_road&&!x.nil_reason?Math.max(0,Number(x.trips)||0):0),0);
  const recordedTripLinks=(tripLinks.get(String(a.id))||[]).filter(l=>l.state==='confirmed'&&String(l.truck_id||a.truck_id)===String(a.truck_id)&&raw.erpTrips.some(t=>t.name===l.ethos_name&&t.docstatus===1&&t.status!=='Cancelled'&&String(t.truck_id)===String(a.truck_id)));

  const verified=linked.find(l=>l.state==='confirmed'&&String(l.truck_id||a.truck_id)===String(a.truck_id)&&noteMap.get(String(l.ethos_name))?.docstatus===1&&!noteMap.get(String(l.ethos_name))?.is_return&&String(noteMap.get(String(l.ethos_name))?.truck_id)===String(a.truck_id));
  const candidate=linked.find(l=>['sure','suggested','check'].includes(l.level)&&noteMap.get(String(l.ethos_name))?.docstatus===1&&!noteMap.get(String(l.ethos_name))?.is_return);
  const deliveryEvidence=!raw.ethosAllowed?'Restricted':verified?'Confirmed link':candidate?'Candidate link':'No confirmed link';
  const cust=clientIndex.get(String(job.client_id));
  // Only operational evidence can extend a plan beyond its allocation day.
  const onRoad=reviewedShifts.some(x=>x.on_road&&!x.arrived_at);
  const closed=s?.is_final||['Completed','Cancelled','Replaced','Back in Yard'].includes(status);
  const finish=liveIso(a.finished_at)||liveIso(recordedSteps.find(x=>x.step==='back_in_yard')?.at);
  const active=a.status==='active'&&!closed&&!finish;
  const carry=active&&(onRoad||recordedSteps.some(x=>['loading','on_way','arrived','offloaded','on_way_back'].includes(x.step))||['Loading','On Way','Arrived','Offloaded','On Way Back'].includes(status));
  // A closed handover can supply progress even while dispatch still says Allocated.
  // Show breakdown / standby for review, without inferring a journey from them.
  const incoming=handovers.get(String(a.id));
  const handover=active&&incoming&&incoming.truck===a.truck_id&&incoming?.base===(a.base_id||job.base_id)?incoming:null;
  const carryFrom=handover&&['loading','on_road','at_customer','offloading'].includes(handover.state)
   ? liveIso(handover.reportedAt) : '';
  const slot=a.slot||job.slot;
  const shifted=raw.shiftBases?.some(b=>b.id===(a.base_id||job.base_id)&&b.has_shifts);
  const startTime={'1st':'06:00','2nd':'15:30','3rd':'23:00'}[slot]||(shifted?'06:00':'00:00');
  const endTime={'1st':'15:30','2nd':'23:00','3rd':'06:00'}[slot]||(shifted?'06:00':'00:00');
  const start=[liveIso(job.date+'T'+startTime+':00+03:00'),stepAt('on_way'),liveIso(a.created_at)].filter(Boolean).sort().at(-1);
  const until=new Date(Date.parse(job.date+'T'+endTime+':00+03:00')+(endTime<=startTime?86400000:0)).toISOString();
  const truckKey=String(a.truck_id);
  if(!timelines.has(truckKey))timelines.set(truckKey,[]);
  if(!['Cancelled','Replaced'].includes(status)){
   timelines.get(truckKey).push({id:String(a.id),date:job.date,start,until,finish,active,carry,carryFrom});
  }
  jobs.push({handover:handover?.label||'',openSince:openWork.get(String(a.id))?.since||'',carryover:Boolean(carry||handover||active&&openWork.has(String(a.id)))&&job.date<today,id:String(a.id),file:a.job_file||'',fileState:a.job_file_state||'',reference:a.job_file||String(job.id).slice(0,8),truck:String(a.truck_id),truckPlate:truckName(a.truck_id),driver:driverName(a.driver_id),customer:cust?.name||job.ethos_customer_name||job.ethos_customer||job.ethos_consignee||'No customer set',consignee:job.ethos_consignee||'',origin:placeIndex.get(String(job.from_place_id))?.name||'Unknown',destination:placeIndex.get(String(job.to_place_id))?.name||'Unknown',status,source:'Auto Trucks allocation',date:job.date,dispatchAt:stepAt('on_way'),arrivalAt:stepAt('arrived')||(s?.step==='arrived'?liveIso(a.step_at):''),departureAt:stepAt('on_way_back'),deliveryEvidence,finishedAt:liveIso(a.finished_at),recordedOffloaded,reportedTrips,confirmedNote:Boolean(verified),confirmedTripCount:recordedTripLinks.length,confirmedNoteStatus:verified?noteMap.get(String(verified.ethos_name))?.status||'Unknown':'',progressSteps:recordedSteps.map(x=>({step:x.step,at:liveIso(x.at),source:x.source||'Unknown',site:x.site_name||''})),slot:a.slot||job.slot||'',baseId:a.base_id||job.base_id||'',dispatchStateAt:liveIso(a.step_at||a.updated_at),clientId:job.client_id||'',allocationId:job.id,deliveryNote:verified?.ethos_name||candidate?.ethos_name||''})
 }
 const byLine=liveMap(jobs);
 function assignmentAt(truck,at,current=false){
  const day=liveDay(at);
  if(!day)return null;
  const candidates=(timelines.get(truck)||[]).filter(line=>{
   if(line.date>day||line.start>at||line.finish&&at>=line.finish)return false;
   if(current&&!line.active)return false;
   return at<line.until||line.carry||Boolean(line.finish)||(line.carryFrom&&line.carryFrom<=at);
  });
  // Overlapping windows require review. Never guess from the last edit time.
  if(current&&candidates.length>1){
   const refs=candidates.map(line=>{
    const job=byLine.get(line.id);
    return [job.reference,job.date,job.slot,job.baseId].filter(Boolean).join(' · ');
   });
   conflicts.set(truck,refs.join(' / '));
  }
  return candidates.length===1?byLine.get(candidates[0].id):null;
 }
 const allVisitsByTruck=new Map();for(const v of raw.visits){let key=String(v.truck_id);if(!allVisitsByTruck.has(key))allVisitsByTruck.set(key,[]);allVisitsByTruck.get(key).push(v)}
 const activeStops=liveLatest(raw.stops,'truck_id','ended_at');
 // Retain individual lines as evidence, but flag overlapping open work once per truck.
 const byTruck=new Map();
 for(const j of jobs)if(j.carryover||j.openSince){
  if(!byTruck.has(j.truck))byTruck.set(j.truck,[]);
  byTruck.get(j.truck).push(j);
 }
 for(const group of byTruck.values()){
  const n=Math.max(group.length,...group.map(j=>Number(openWork.get(j.id)?.lines)||0));
  if(n>1)for(const j of group)j.reviewLines=n;
 }
 const trucks=trucksSrc.map(t=>{
  const id=String(t.id),p=posIndex.get(id),job=assignmentAt(id,now,true),lat=liveNumber(p?.lat),lon=liveNumber(p?.lon),speed=liveNumber(p?.speed),fix=liveIso(p?.at),age=liveAgo(fix,nowMs);
  const stale=age==null||age*60>LIVE_GPS_STALE_MINS;
  const lastMoving=Boolean(t.wialon_unit_id&&fix&&stale&&speed>2);
  const matches=raw.geofences.filter(g=>geoContains(g,lat,lon)).sort((a,b)=>({customer:0,loading:1,yard:2,border:3,other:4}[a.site_type]??5)-({customer:0,loading:1,yard:2,border:3,other:4}[b.site_type]??5));
  const geo=matches[0];
  const visits=allVisitsByTruck.get(id)||[];
  const open=geo?visits.filter(v=>v.ongoing&&String(v.geofence_id)===String(geo.wialon_id)&&v.arrived_at&&Date.parse(v.arrived_at)<=Date.parse(fix)).sort((a,b)=>Date.parse(b.arrived_at)-Date.parse(a.arrived_at))[0]:null;
  // Open visit must agree with the current GPS position. Unknown arrivals remain unknown.
  let arrival=open?liveIso(open.arrived_at):'',dwell=arrival?liveAgo(arrival,Date.parse(fix)):null;
  const stop=activeStops.get(id);
  let stopHours=null;
  if(!stale&&speed!=null&&speed<=2&&stop&&stop.ended_at&&fix&&Math.abs(Date.parse(fix)-Date.parse(stop.ended_at))<=LIVE_GPS_STALE_MINS*60000&&liveNumber(stop.lat)!=null&&liveNumber(stop.lon)!=null&&lat!=null&&lon!=null&&geoDistance(lat,lon,Number(stop.lat),Number(stop.lon))<=250){stopHours=liveNumber(stop.minutes)!=null?Number(stop.minutes)/60:null}
  let status=!t.wialon_unit_id?'No tracker link':!fix?'No GPS fix':stale?(age>=24?'Offline':'GPS stale'):speed==null?'Unknown motion':speed>2?'Moving':geo?.site_type==='customer'?'At customer':geo?.site_type==='yard'?'At yard':geo&&['loading','border'].includes(geo.site_type)?'At site':stopHours!=null&&stopHours>=1?'Idle':'Stationary';
  if(status==='Idle')dwell=stopHours;
  if(['Moving','Offline','GPS stale','No GPS fix','No tracker link'].includes(status)){dwell=null;arrival=''}
  const mapped=geo?byClientGeo.get(String(geo.wialon_id)):null;
  const inferredClient=mapped?clientIndex.get(String(mapped.client_id)):undefined;
  const customer=geo?.site_type==='customer'?(inferredClient?.name||geo?.name||'Unmapped customer'):'';
  const clientHours=liveNumber(mapped?.free_hours)??liveNumber(inferredClient?.free_hours);
  const sla=clientHours!=null&&clientHours>=0?clientHours:null;
  const watched=raw.desk?.visits?.find(w=>w.truck===id&&!w.departed);
  const inside=geo?.site_type==='customer'&&Boolean(t.wialon_unit_id);
  const atCustomer=Boolean(watched||inside);
  if(atCustomer){
   arrival=watched?.arrived||liveIso(open?.arrived_at)||'';
   const end=watched?.stop_rule==='offload'?watched.offload:watched?.stop_rule==='paperwork'?watched.paperwork:null;
   dwell=arrival?liveAgo(arrival,end?Date.parse(end):nowMs):null;
  }
  return {id,continuing:byTruck.has(id),atCustomer,visit:watched||null,lastMoving,assignmentConflict:conflicts.has(id),conflictingJobs:conflicts.get(id)||'',registration:t.plate,driverId:String(job?.driver?raw.allocations.find(a=>String(a.id)===job.id)?.driver_id||t.usual_driver_id||'':t.usual_driver_id||''),driver:job?.driver||driverName(t.usual_driver_id),status,location:geo?.name||p?.place||'No current GPS fix',lat,lon,speed,dwell,customer:watched?.customer||watched?.place||customer,jobId:job?.id||'',updatedAt:fix,arrival,sla:watched?watched.free_hours:sla,slaSource:sla!==null?'Configured customer SLA':'SLA not configured / mapping unresolved',fixState:!t.wialon_unit_id?'No tracker link':!fix?'No GPS fix':stale?(age>=24?'Offline 24h+':'Stale GPS fix'):'Recent GPS fix',stopEvidence:status==='Idle'?'Recent completed stop, still stationary; verify continuity':arrival?'Matched open geofence visit':'Arrival or stop duration unverified',baseId:t.base_id||'',ownership:t.ownership||'',wialonLinked:Boolean(t.wialon_unit_id),geofenceType:geo?.site_type||'',lastFixAgeMinutes:age==null?null:Math.round(age*60),customerMapping:geo?.site_type==='customer'?(mapped?'Mapped':(geoMaps.get(String(geo.wialon_id))||[]).length>1?'Ambiguous':'Unmapped'):'Not applicable'}
 });
 const driverAssignments=new Map(trucks.filter(t=>t.driverId).map(t=>[t.driverId,t]));
 const drivers=raw.drivers.map(d=>{const t=driverAssignments.get(String(d.id));return {id:String(d.id),name:d.full_name,truck:t?.id||'',truckPlate:t?.registration||'Unassigned',phone:'Not displayed',status:t?'Assigned':'Unassigned',baseId:d.base_id||''}});
 const erpTrips=raw.erpTrips.filter(x=>x.docstatus!==2&&x.status!=='Cancelled').map(t=>{
  const tid=t.truck_id?String(t.truck_id):'',dn=noteMap.get(String(t.dn_name)),so=orderMap.get(String(t.so_name)),link=raw.links.find(l=>l.kind==='trip'&&l.ethos_name===t.name&&!l.cancelled&&l.state!=='rejected');
  const job=link?.line_id?jobs.find(j=>j.id===String(link.line_id)&&j.truck===tid):null;
  const docConflict=Boolean(dn&&((dn.company&&t.company&&dn.company!==t.company)||(dn.plate&&t.plate&&String(dn.plate).replace(/[^A-Za-z0-9]/g,'').toUpperCase()!==String(t.plate).replace(/[^A-Za-z0-9]/g,'').toUpperCase())));
  const confirmedLink=Boolean(!docConflict&&job&&link?.state==='confirmed'&&t.docstatus===1&&(!link.truck_id||String(link.truck_id)===tid));
  return {id:t.name,job:t.so_name||'',truck:tid,truckPlate:tid?truckName(tid):(t.plate||'Unmapped'),jobId:job?.id||'',jobReference:job?.reference||'',customer:dn?.customer_name||so?.customer_name||dn?.customer||'Unmapped',origin:job?.origin||'Not recorded',destination:job?.destination||so?.job_location||'Not recorded',start:liveIso(t.departure_time),end:'',distance:null,status:liveStr(t.status)||'Unknown',deliveryNote:t.dn_name||'',noteStatus:dn?.status||'Not available',linkState:confirmedLink?'Confirmed allocation link':link?.state==='confirmed'?'Confirmed link conflict · review':link?link.level||'Unconfirmed':'No allocation link',confirmedLink,documentState:docConflict?'Document link conflict · review':dn?.docstatus===1&&!dn.is_return?'Submitted delivery note':dn?.docstatus===2?'Cancelled delivery note':dn?.is_return?'Return note':'Unverified document',source:'Ethos',sourceSystem:t.source_system||''}
 });
 const erpByTruckDay=new Map();
 erpTrips.forEach(t=>{if(t.truck&&t.start){const k=t.truck+'|'+liveDay(t.start);if(!erpByTruckDay.has(k))erpByTruckDay.set(k,[]);erpByTruckDay.get(k).push(t)}});
 const ethosFresh=raw.ethosAllowed&&raw.ethosSync?.ok&&liveAgo(raw.ethosSync.at,nowMs)*60<=LIVE_ERP_STALE_MINS;
 const trips=raw.gpsTrips.filter(t=>truckIndex.has(String(t.truck_id))).map((t,i)=>{
  const tid=String(t.truck_id),start=liveIso(t.started_at),end=liveIso(t.ended_at);
  const candidateList=erpByTruckDay.get(tid+'|'+liveDay(start))||[];
  const job=assignmentAt(tid,start);
  const km=liveNumber(t.km);
  const movementClass=km==null?'Distance unknown':km<2?'Short GPS movement':'GPS movement';
  const match=movementClass==='Short GPS movement'?'Short GPS movement':!raw.ethosAllowed?'ERP restricted':!ethosFresh?'ERP stale · unverified':candidateList.length?'ERP candidate':'GPS only · review';
  return {id:'GPS-'+tid+'-'+start+'-'+i,truck:tid,truckPlate:truckName(tid),jobId:job?.id||'',jobReference:job?.reference||'',customer:job?.customer||'Unassigned',origin:'Not supplied by trip feed',destination:'Not supplied by trip feed',start,end,distance:km,status:match,movementClass,source:'Wialon GPS',candidateCount:raw.ethosAllowed?candidateList.length:null}
 });
 const events=[];
 for(const v of raw.visits){if(!truckIndex.has(String(v.truck_id)))continue;const geo=geofenceIndex.get(String(v.geofence_id)),cg=byClientGeo.get(String(v.geofence_id)),client=cg?clientIndex.get(String(cg.client_id)):null;
  for(const [typ,at] of [['Arrival',v.arrived_at],['Departure',v.left_at]])if(at){const stamp=liveIso(at),j=assignmentAt(String(v.truck_id),stamp);events.push({id:String(v.id)+'-'+typ,truck:String(v.truck_id),truckPlate:truckName(v.truck_id),jobId:j?.id||'',customer:client?.name||'Unmapped',geofence:v.geofence_name||geo?.name||'Unknown',type:typ,at:stamp,lat:null,lon:null,source:'Wialon site visit'})}
 }
 const submitted=raw.notes.filter(n=>raw.ethosAllowed&&n.docstatus===1&&!n.is_return&&n.posting_date>=raw.startDay&&n.posting_date<=today);
 const qualityTrucks=trucks.map(t=>({id:t.id,registration:t.registration,baseId:t.baseId,link:t.wialonLinked?'Linked':'Missing tracker link',fixState:t.fixState,lastFix:t.updatedAt,location:t.location,age:t.lastFixAgeMinutes,lastSpeed:t.updatedAt&&t.wialonLinked?t.speed:null,status:t.lastMoving?'Last seen moving · overdue':t.fixState}));
 const qualityGeofences=raw.geofences.filter(g=>g.site_type==='customer').map(g=>{const ms=geoMaps.get(String(g.wialon_id))||[],m=byClientGeo.get(String(g.wialon_id)),client=m?clientIndex.get(String(m.client_id)):null,configured=m?liveNumber(m.free_hours)??liveNumber(client?.free_hours):null;return {id:String(g.wialon_id),name:g.name,customer:client?.name||'Unverified',mapping:ms.length>1?'Ambiguous':m?'Mapped':'Unmapped',status:ms.length>1?'Ambiguous':m?'Mapped':'Unmapped',sla:configured,siteType:g.site_type,clientId:ms.length===1?String(ms[0].client_id):'',ownHours:ms.length===1?liveNumber(ms[0].free_hours)??null:null}});
 const otherPlaces=raw.geofences.filter(g=>g.site_type!=='customer').map(g=>({id:String(g.wialon_id),name:g.name,siteType:g.site_type,clientId:'',ownHours:null}));
 const evidence=jobs.map(j=>({...j,status:!raw.ethosAllowed?'ERP restricted':j.recordedOffloaded&&j.confirmedNote&&j.confirmedTripCount?'Corroborated evidence':j.recordedOffloaded&&j.confirmedNote?'Operational + note evidence':j.recordedOffloaded?'Operational progress · review ERP':j.confirmedNote||j.confirmedTripCount?'ERP link · operational progress unverified':'Awaiting evidence'}));

 return {desk:raw.desk||{},environment:'production',generatedAt:now,source:'Auto Trucks Control Tower · synchronized records',trucks,drivers,jobs,trips,events,erpTrips,ethosAllowed:raw.ethosAllowed,ethosFresh,submittedNotes:submitted.map(n=>({id:n.name,date:n.posting_date,customer:n.customer_name||n.customer||'Unmapped',truck:n.truck_id?String(n.truck_id):'',status:n.status,sourceSystem:n.source_system||''})),qualityTrucks,qualityGeofences,otherPlaces,evidence,gpsSync:raw.gpsSync,ethosSync:raw.ethosSync,live:true,sourceCounts:{positions:raw.positions.length,active:trucks.length,visits:raw.visits.length},historyStart:raw.startDay}
}
