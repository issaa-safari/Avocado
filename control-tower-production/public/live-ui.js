/* Live presentation layer. No change to demo/import support or upstream records. */
const original={render,go,action,banner,delayRows,exceptions,detail,table,exportRows,reporters:{...renderers},cols:{...C},statuses:[...statuses]};
let liveClusterIds=null,liveLastUpdate='',liveLoading=false,loginNonce=0,liveMapGroups=[],liveRefreshHandle=null;
const liveStatusList=['Moving','At customer','At yard','At site','Idle','Stationary','Unknown motion','GPS stale','Offline','No GPS fix','No tracker link'];
Object.assign(palette,{'At site':'purple','Stationary':'gray','Unknown motion':'gray','GPS only · review':'amber','ERP candidate':'blue','ERP stale · unverified':'amber','ERP restricted':'gray','Confirmed link':'green','Candidate link':'amber','No confirmed link':'gray','Restricted':'gray','Unassigned':'gray','Cancelled':'gray','Allocated':'gray','Loading':'blue','On Way':'blue','On Way Back':'blue','Offloaded':'green','Back in Yard':'green','Scheduled':'blue','To Bill':'amber','Unknown':'gray','Waiting Fuel':'amber','Breakdown':'red','In Yard - Repair':'red','Standby':'amber','Confirmed allocation link':'green','No allocation link':'gray','Unconfirmed':'amber','sure':'blue','suggested':'amber','check':'amber','no_allocation':'gray'});
colors.purple='#9071d2';
const liveRef=id=>data.jobs.find(j=>j.id===id)?.reference||'—';
const liveTruckLabel=id=>data.trucks.find(t=>t.id===id)?.registration||'Unmapped';
const truckLink=(id,label)=>id&&data.trucks.some(t=>t.id===id)?link('truck',id,label||liveTruckLabel(id)):esc(label||'—');
const jobLink=(id,label)=>id&&data.jobs.some(t=>t.id===id)?link('job',id,label||liveRef(id)):esc(label||'—');
const nowDay=()=>liveDay(data.generatedAt);
const liveDates=()=>period==='weekly'?data.historyStart:nowDay();
const periodLiveRows=rows=>rows.filter(r=>{let date=liveDay(r.end||r.start);return date>=liveDates()&&date<=nowDay()});
const freshLabel=(s,limit)=>{if(!s)return ['gray','Unavailable'];const mins=(Date.now()-Date.parse(s.at))/60000;return s.ok&&mins<=limit?['green','Synced']:['amber',s.ok?'Stale feed':'Latest sync failed']};
const knownDur=v=>v==null?'Unknown':dur(v);
function liveButtons(extra=''){return button('Refresh live data','refresh','refresh')+extra}
function liveSourceBanner(){
 const g=freshLabel(data.gpsSync,LIVE_GPS_STALE_MINS),e=data.ethosAllowed?freshLabel(data.ethosSync,LIVE_ERP_STALE_MINS):['gray','Permission required'];
 const stale=Boolean(liveError)||g[0]!=='green';let message=liveError?'Last snapshot retained: '+liveError:'Refreshes every two minutes';
 return '<div class="banner live-banner '+(stale?'stale':'')+'"><span class="dot '+(stale?'amber':'green')+'"></span><div><strong>'+(liveError?'LIVE DATA · REFRESH ISSUE':'LIVE DATA · READ ONLY')+'</strong> &nbsp; '+esc(message)+'</div><div class="right">Retrieved '+esc(fmtDate(data.generatedAt))+' EAT</div></div><div class="source-flags"><div class="source-flag"><i class="dot '+g[0]+'"></i><b>Wialon positions</b>'+g[1]+' · '+esc(data.gpsSync?fmtDate(data.gpsSync.at):'No sync timestamp')+'</div><div class="source-flag"><i class="dot '+e[0]+'"></i><b>Ethos</b>'+e[1]+' · '+esc(data.ethosSync?fmtDate(data.ethosSync.at):'No accessible timestamp')+'</div><div class="source-flag"><i class="dot blue"></i><b>Viewer</b> Control Tower permissions</div></div>'
}
banner=function(){return mode==='live'?liveSourceBanner():''}
function liveDelayRows(){
 return data.trucks.filter(t=>t.status==='At customer').map(t=>({truck:t.id,truckPlate:t.registration,driver:t.driver,customer:t.customer||t.location,geofence:t.location,arrival:t.arrival||'',dwell:t.dwell,sla:t.sla,slaSource:t.slaSource,delay:t.dwell==null||t.sla==null?null:Math.max(0,t.dwell-t.sla),jobId:t.jobId,status:t.dwell==null?'Arrival unknown':t.sla==null?'SLA unverified':t.dwell>t.sla?'Delayed':'Within SLA'})).sort((a,b)=>(b.dwell??-1)-(a.dwell??-1))
}
delayRows=function(){return mode==='live'?liveDelayRows():original.delayRows()}
exceptions=function(){
 if(mode!=='live')return original.exceptions();
 const rows=[];
 for(const t of data.trucks){
  if(t.assignmentConflict)rows.push({id:'OVERLAP-'+t.id,truck:t.id,truckPlate:t.registration,customer:'—',type:'Overlapping assignments',severity:'Warning',detail:(t.conflictingJobs?t.conflictingJobs+' · ':'')+'Review dispatch times before closing or correcting an assignment.',at:data.generatedAt});
  else if(t.status==='Moving'&&!t.jobId)rows.push({id:'UNASSIGNED-'+t.id,truck:t.id,truckPlate:t.registration,customer:'—',type:'Movement without a matched assignment',severity:'Warning',detail:'Check dispatch, yard movements and shift handover.',at:t.updatedAt});
  if(['Offline','GPS stale','No GPS fix','No tracker link'].includes(t.status)){
   let detail=t.updatedAt?'Last fix '+fmtDate(t.updatedAt)+' EAT':'No GPS fix available. Verify tracker registration.';
   if(t.status==='No tracker link')detail='Verify the truck’s Wialon unit mapping.';
   if(t.lastMoving)detail+=' · Last recorded speed '+t.speed+' km/h. Verify the truck’s current position.';
   rows.push({id:'GPS-'+t.id,truck:t.id,truckPlate:t.registration,customer:'—',
    type:t.lastMoving?'Last seen moving · overdue':t.fixState,severity:t.status==='GPS stale'?'Warning':'Critical',
    detail,at:t.updatedAt||data.generatedAt});
  }
  if(t.status==='At customer'&&t.dwell!=null&&t.sla!=null&&t.dwell>t.sla)rows.push({id:'DELAY-'+t.id,truck:t.id,truckPlate:t.registration,customer:t.customer,type:'Customer dwell over threshold',severity:t.dwell>=12?'Critical':'Warning',detail:dur(t.dwell)+' at '+t.location+' · '+t.sla+'h review threshold',at:t.updatedAt});
  if(t.status==='At customer'&&t.dwell==null)rows.push({id:'ARRIVAL-'+t.id,truck:t.id,truckPlate:t.registration,customer:t.customer,type:'Arrival not verified',severity:'Warning',detail:'Current GPS point inside '+t.location+'; no matched open arrival',at:t.updatedAt});
  if(t.status==='Idle'&&t.dwell>=12)rows.push({id:'IDLE-'+t.id,truck:t.id,truckPlate:t.registration,customer:'—',type:'Extended recorded stop',severity:t.dwell>=24?'Critical':'Warning',detail:dur(t.dwell)+' recorded stop; verify continuity',at:t.updatedAt})
 }
 for(const j of (data.evidence||[]).filter(j=>j.status==='Operational progress · review ERP'&&j.date===nowDay()&&data.ethosFresh))rows.push({id:'JOBGAP-'+j.id,truck:j.truck,truckPlate:j.truckPlate,customer:j.customer,type:'Operational progress without confirmed ERP evidence',severity:'Warning',detail:'Existing dispatch progress indicates offloading or completion; verify documentation before drawing a delivery conclusion.',at:j.dispatchStateAt||data.generatedAt});
 for(const t of data.trucks.filter(t=>t.status==='At customer'&&t.sla==null))rows.push({id:'SLA-'+t.id,truck:t.id,truckPlate:t.registration,customer:t.customer,type:'Unverified customer SLA',severity:'Warning',detail:'Customer mapping or waiting-time allowance is unresolved. Delay cannot be verified.',at:t.updatedAt||data.generatedAt});
 return rows.sort((a,b)=>(a.severity==='Critical'?0:1)-(b.severity==='Critical'?0:1)||String(b.at).localeCompare(String(a.at)));
}
const liveC={
 truck:[['Truck','registration',r=>truckLink(r.id,r.registration)],['Driver','driver'],['Status','status',r=>tag(r.status)],['Latest location','location'],['Tracker health','fixState',r=>tag(r.fixState)],['GPS coordinates','lat',r=>r.lat==null||r.lon==null?'—':esc(r.lat.toFixed(5)+', '+r.lon.toFixed(5))],['Last speed','speed',r=>r.speed==null?'—':r.speed+' km/h'],['Recorded dwell / stop','dwell',r=>knownDur(r.dwell)],['Job','jobId',r=>r.assignmentConflict?tag('Overlap · review'):jobLink(r.jobId)],['Last GPS update (EAT)','updatedAt',r=>fmtDate(r.updatedAt)]],
 job:[['Allocation date','date'],['Job file / reference','reference',r=>jobLink(r.id,r.reference)],['Truck','truckPlate',r=>truckLink(r.truck,r.truckPlate)],['Driver','driver'],['Customer','customer'],['Origin','origin'],['Destination','destination'],['Dispatch status','status',r=>tag(r.status)],['Status updated','dispatchStateAt',r=>fmtDate(r.dispatchStateAt)],['Recorded arrival','arrivalAt',r=>fmtDate(r.arrivalAt)],['ERP evidence','deliveryEvidence',r=>tag(r.deliveryEvidence)],['Primary trips','reportedTrips'],['Incoming handover','handover'],['Unfinished since','openSince',r=>r.openSince?esc(r.openSince):'—']],
 trip:[['GPS trip','id',r=>link('trip',r.id,'GPS · '+fmtTime(r.start))],['Truck','truckPlate',r=>truckLink(r.truck,r.truckPlate)],['Job','jobReference',r=>jobLink(r.jobId,r.jobReference)],['Customer','customer'],['Start (EAT)','start',r=>fmtDate(r.start)],['End (EAT)','end',r=>fmtDate(r.end)],['km','distance',r=>r.distance==null?'—':r.distance.toFixed(1)],['Movement class','movementClass'],['ERP candidates','candidateCount'],['Reconciliation','status',r=>tag(r.status)]],
 delay:[['Truck','truckPlate',r=>truckLink(r.truck,r.truckPlate)],['Customer / geofence','customer'],['Geofence','geofence'],['Arrival (EAT)','arrival',r=>fmtDate(r.arrival)],['Verified dwell','dwell',r=>knownDur(r.dwell)],['Configured SLA (h)','sla',r=>r.sla==null?'Unverified':esc(r.sla)],['Delay over threshold','delay',r=>r.delay==null?'Unknown':r.delay?'<b class="red-text">'+dur(r.delay)+'</b>':'—'],['Job','jobId',r=>jobLink(r.jobId)],['Status','status',r=>r.status==='Delayed'?'<span class="tag red">Delayed</span>':r.status==='Within SLA'?'<span class="tag green">Within SLA</span>':tag(r.status)]],
 event:[['Event type','type',r=>tag(r.type)],['Truck','truckPlate',r=>truckLink(r.truck,r.truckPlate)],['Customer','customer'],['Geofence','geofence'],['Time (EAT)','at',r=>fmtDate(r.at)],['Job','jobId',r=>jobLink(r.jobId)]],
 exception:[['Exception','type',r=>link('exception',r.id,r.type)],['Truck','truckPlate',r=>truckLink(r.truck,r.truckPlate)],['Customer','customer'],['Severity','severity',r=>tag(r.severity)],['Description','detail'],['Last observed','at',r=>fmtDate(r.at)]],
 driver:[['Driver ID','id',r=>link('driver',r.id,'DRV-'+r.id.slice(0,8))],['Name','name',r=>link('driver',r.id,r.name)],['Assigned truck','truckPlate',r=>truckLink(r.truck,r.truckPlate)],['Base','baseId'],['Status','status',r=>tag(r.status)]],
 erp:[['Ethos trip','id'],['Truck','truckPlate',r=>truckLink(r.truck,r.truckPlate)],['Customer','customer'],['Departure (EAT)','start',r=>fmtDate(r.start)],['Ethos status','status',r=>tag(r.status)],['Delivery note','deliveryNote'],['Note status','noteStatus',r=>tag(r.noteStatus)],['Document evidence','documentState',r=>tag(r.documentState)],['Allocation link','linkState',r=>tag(r.linkState)],['Job','jobReference',r=>jobLink(r.jobId,r.jobReference)],['Source','sourceSystem']],
 report:[['Date (EAT)','date'],['GPS trips','trips'],['ERP candidate','candidate'],['GPS-only review','review'],['Unverified / restricted','unknown'],['Submitted ERP notes','complete'],['GPS distance (km)','km']]
};
function liveMapCard(){
 const ts=data.trucks.filter(t=>Number.isFinite(t.lat)&&Number.isFinite(t.lon));
 if(!ts.length)return '<div class="card"><div class="card-head"><h2>Latest GPS positions</h2></div><div class="empty">No GPS coordinates returned for this account.</div></div>';
 // Plot geographic longitude/latitude at a consistent aspect ratio, with grid labels.
 const minLon=Math.min(...ts.map(t=>t.lon)),maxLon=Math.max(...ts.map(t=>t.lon)),minLat=Math.min(...ts.map(t=>t.lat)),maxLat=Math.max(...ts.map(t=>t.lat));
 let lonMid=(maxLon+minLon)/2,latMid=(maxLat+minLat)/2;const lonSpan=Math.max(1,(maxLon-minLon)*1.2,(maxLat-minLat)*1.2*1.7),latSpan=lonSpan/1.7;
 const left=lonMid-lonSpan/2,right=lonMid+lonSpan/2,bottom=latMid-latSpan/2,top=latMid+latSpan/2;
 const x=lon=>50+(lon-left)/(right-left)*590,y=lat=>18+(top-lat)/(top-bottom)*327;
 const cells=new Map();for(const t of ts){const px=x(t.lon),py=y(t.lat),k=Math.round(px/25)+'|'+Math.round(py/25);if(!cells.has(k))cells.set(k,[]);cells.get(k).push({t,x:px,y:py})}
 liveMapGroups=[...cells.values()].map(p=>p.map(q=>q.t.id));
 let pins=[...cells.values()].map((rs,i)=>{const avgX=rs.reduce((s,v)=>s+v.x,0)/rs.length,avgY=rs.reduce((s,v)=>s+v.y,0)/rs.length,n=rs.length,s=rs.some(v=>v.t.status==='At customer')?'amber':rs.some(v=>v.t.status==='Moving')?'blue':rs.some(v=>v.t.status==='At yard')?'green':rs.every(v=>v.t.status==='Offline')?'gray':'purple';const name=rs.slice(0,4).map(v=>v.t.registration).join(', ');return '<g class="live-map-point" data-live-cluster="'+i+'" role="button" tabindex="0" aria-label="'+esc(n+' vehicle'+(n===1?'':'s')+': '+name)+'"><title>'+esc(name+(n>4?' + '+(n-4)+' more':''))+'</title><circle cx="'+avgX+'" cy="'+avgY+'" r="'+(n>1?15:7)+'" fill="'+colors[s]+'" stroke="white" stroke-width="1.7"/>'+(n>1?'<text class="map-cluster-label" x="'+avgX+'" y="'+(avgY+4)+'" text-anchor="middle">'+n+'</text>':'')+'</g>'}).join('');
 let lines='';for(let i=0;i<=4;i++){const xv=50+590*i/4,yv=18+327*i/4;lines+='<path d="M'+xv+' 18V345 M50 '+yv+'H640" stroke="#d7e1e8" stroke-width="1"/><text x="'+xv+'" y="361" class="map-axis-sm" text-anchor="middle">'+(left+lonSpan*i/4).toFixed(1)+'°E</text><text x="46" y="'+(yv+4)+'" text-anchor="end" class="map-axis-sm">'+(top-latSpan*i/4).toFixed(1)+'°</text>'}
 return '<div class="card"><div class="card-head"><div><h2>Latest GPS positions</h2><p>Actual synchronized coordinates · '+ts.length+' plotted vehicles · click a cluster</p></div><button class="text-btn" data-nav="fleet">Fleet register</button></div><div class="map-wrap"><div class="map" style="background:#f0f5f7"><svg viewBox="0 0 690 370" role="group" aria-label="Geographic plot of latest Wialon GPS positions"><rect x="50" y="18" width="590" height="327" fill="#f0f5f7" stroke="#cbd7df"/>'+lines+pins+'</svg></div><div class="map-caption"><div class="legend"><span><i class="dot blue"></i> Moving</span><span><i class="dot amber"></i> Customer</span><span><i class="dot green"></i> Yard</span><span><i class="dot gray"></i> Stale/missing</span></div><span>GPS coordinate plot · no road basemap</span></div></div></div>'
}
function simpleTable(title,caption,rows,cols,actionId='exportERP'){return '<div class="card table-card"><div class="table-head"><div><h2>'+esc(title)+'</h2><p>'+esc(caption)+'</p></div>'+button('Export CSV',actionId,'download')+'</div><div class="table-wrap"><table class="data-table"><thead><tr>'+cols.map(c=>'<th>'+esc(c[0])+'</th>').join('')+'</tr></thead><tbody>'+(rows.length?rows.slice(0,25).map(r=>'<tr>'+cols.map(c=>'<td>'+(c[2]?c[2](r):esc(r[c[1]]??'—'))+'</td>').join('')+'</tr>').join(''):'<tr><td colspan="'+cols.length+'" class="empty">No matching records.</td></tr>')+'</tbody></table></div><div class="table-foot">Showing '+Math.min(rows.length,25)+' of '+rows.length+' records · export includes all records in this view</div></div>'}
function liveOverview(){
 let t=data.trucks,dr=liveDelayRows(),tr=data.trips.filter(r=>liveDay(r.end||r.start)===nowDay()),done=data.submittedNotes.filter(n=>n.date===nowDay()).length,del=dr.filter(r=>r.delay>0).length;
 return head('Fleet overview','Auto Trucks consolidated operations · '+dateLabel(data.generatedAt),liveButtons(button('Export dwell register','export','download',true)))+banner()+'<div class="metrics">'+metric('Active fleet',t.length,'truck','blue','<span class="dot green"></span>Active master records','fleet')+metric('Moving',count(t,'status','Moving'),'trip','blue','<strong class="green-text">'+Math.round(count(t,'status','Moving')/Math.max(t.length,1)*100)+'%</strong> of fleet','fleet','Moving')+metric('At customer',dr.length,'pin','amber','<strong class="amber-text">'+del+' verified over threshold</strong>','customers')+metric('Idle / recorded stop',count(t,'status','Idle'),'clock','red','<span class="dot red"></span>'+count(t,'status','Stationary')+' other stationary','fleet','Idle')+metric('Submitted ERP notes',data.ethosAllowed?done:'—','check','green',data.ethosAllowed?(data.evidence||[]).filter(x=>x.date===nowDay()&&x.status==='Operational progress · review ERP').length+' job evidence reviews':'ERP permission required','trips')+'</div><div class="grid2">'+liveMapCard()+statusCard()+'</div>'+table('Customer dwell register','GPS inside customer geofence · unknown arrivals stay unknown',dr,liveC.delay,{preview:true,options:['Delayed','Within SLA','Arrival unknown','SLA unverified']})
}
function liveFleet(){let rows=data.trucks.filter(t=>!liveClusterIds||liveClusterIds.includes(t.id));
 return head('Fleet & live locations','Latest synchronized Wialon position and operational state. GPS stale after 15 minutes.',liveButtons(button('Export fleet','export','download',true)))+banner()+summary([['Active trucks',data.trucks.length],['Recent GPS fixes',data.trucks.filter(t=>t.fixState==='Recent GPS fix').length],['No recent GPS fix',data.trucks.filter(t=>t.fixState!=='Recent GPS fix').length]])+liveMapCard()+'<div style="height:15px"></div>'+(liveClusterIds?'<div class="callout">GPS cluster: '+liveClusterIds.length+' trucks <button class="text-btn" data-action="clearlivecluster">Clear cluster filter</button></div>':'')+table('Vehicle tracking register','Stationary does not imply an uninterrupted idle interval. Long recorded stops require verification.',rows,liveC.truck,{options:liveStatusList})
}
function liveJobs(){let rows=data.jobs.filter(j=>j.date===nowDay()||j.carryover),s=[...new Set(rows.map(x=>x.status))].sort();return head('Jobs & dispatch','Today’s allocations and unfinished work from earlier days.',liveButtons(button('Export jobs','export','download',true)))+banner()+summary([['Today',rows.filter(j=>!j.carryover).length],['Carried forward',rows.filter(j=>j.carryover).length],['On way',count(rows,'status','On Way')+count(rows,'status','On Way Back')],['Recorded delivery progress',rows.filter(x=>x.recordedOffloaded).length]])+(!data.ethosAllowed?'<div class="callout">ERP links are restricted by your existing account. Dashboard permission allows operational monitoring; Job Control permission is needed for Ethos details.</div>':'')+table('Dispatch assignment register','One row per active allocation line; job status comes from Control Tower dispatch. Recorded progress steps and shift reports retained separately.',rows,liveC.job,{options:s})}
function liveTripView(){
 let rows=periodLiveRows(data.trips),erp=periodLiveRows(data.erpTrips),e=(data.evidence||[]).filter(j=>j.date>=liveDates()&&j.date<=nowDay()&& !['Cancelled','Replaced'].includes(data.jobs.find(x=>x.id===j.id)?.status));
 let short=rows.filter(r=>r.movementClass==='Short GPS movement').length;
 window.liveEvidenceRows=e;
 return head('Trips & delivery evidence','GPS movements, operational progress, ERP documentation and confirmed links remain separate.',periodControl()+liveButtons(button('Export GPS movements','export','download',true)))+banner()+summary([['GPS movement segments',rows.length],['Short movements (<2 km)',short],['ERP trips with confirmed links',data.ethosAllowed?erp.filter(r=>r.confirmedLink).length:'Restricted']])+'<div class="callout">Short movements are retained but not treated as delivery failures. A same-truck/day candidate or submitted note is not proof of physical delivery. Review operational and ERP evidence together.</div>'+table('GPS movement register','Actual synchronized start, end, distance and candidate classification.',rows,liveC.trip,{options:['Short GPS movement','ERP candidate','GPS only · review','ERP stale · unverified','ERP restricted']})+simpleTable('Job delivery evidence','One allocation line per row. Corroborated evidence combines recorded offloading or completion, a confirmed submitted note and confirmed ERP trip.',e,evidenceCols,'exportEvidence')+(data.ethosAllowed?simpleTable('Ethos delivery trips','Authoritative document status is separate from physical delivery.',erp,liveC.erp):'<div class="card body-card"><h2>Ethos delivery trips</h2><p>Job Control permission is required.</p></div>')
}
const evidenceCols=[['Job reference','reference',r=>jobLink(r.id,r.reference)],['Truck','truckPlate',r=>truckLink(r.truck,r.truckPlate)],['Customer','customer'],['Recorded offloading/progress','recordedOffloaded',r=>r.recordedOffloaded?'Yes':'Not recorded'],['Shift-reported trips','reportedTrips'],['Confirmed submitted note','confirmedNote',r=>r.confirmedNote?'Yes':'No confirmed note'],['Confirmed ERP trip links','confirmedTripCount'],['Evidence assessment','status',r=>tag(r.status)],['Allocation date','date']];
function liveEvidence(){
 const rows=(data.evidence||[]).filter(r=>r.date>=liveDates()&&r.date<=nowDay()&&!['Cancelled','Replaced'].includes(data.jobs.find(j=>j.id===r.id)?.status));
 const options=['Corroborated evidence','Operational + note evidence','Operational progress · review ERP','ERP link · operational progress unverified','Awaiting evidence','ERP restricted'];
 return head('Delivery evidence register','Review each allocation against recorded progress, shift trips and confirmed ERP links.',periodControl()+liveButtons(button('Export evidence register','export','download',true)))+banner()+summary([['Allocation lines',rows.length],['Corroborated evidence',data.ethosAllowed?rows.filter(r=>r.status==='Corroborated evidence').length:'Restricted'],['Operational progress · ERP review',data.ethosAllowed?rows.filter(r=>r.status==='Operational progress · review ERP').length:'Restricted']])+'<div class="callout">Evidence classifications support review, not a declaration of physical delivery. "To Bill" is a billing status; confirmed links and source progress can corroborate but cannot replace proof of delivery.</div>'+table('Allocation evidence','Search by truck, customer, job file or evidence class. Select a job to inspect recorded progress.',rows,evidenceCols,{options});
}
function liveCustomers(){const rows=liveDelayRows(),jobs=data.jobs.filter(j=>j.date===nowDay()||j.carryover),customers=[...new Set([...jobs.map(j=>j.customer),...rows.map(r=>r.customer)])];
 const cr=customers.map(customer=>{let js=jobs.filter(j=>j.customer===customer),d=rows.filter(r=>r.customer===customer),known=d.filter(r=>r.dwell!=null);return {customer,jobs:js.length,active:js.filter(j=>!['Completed','Cancelled'].includes(j.status)).length,completed:count(js,'status','Completed'),at:d.length,delayed:d.filter(x=>x.delay>0).length,unknown:d.filter(x=>x.dwell==null).length,avg:known.length?known.reduce((s,x)=>s+x.dwell,0)/known.length:null,over:known.filter(x=>x.delay!=null).length?known.filter(x=>x.delay!=null).reduce((s,x)=>s+x.delay,0):null}}).sort((a,b)=>b.over-a.over);window.liveCustomerSummary=cr;
 return head('Customer delays','Current GPS points inside configured customer geofences. Dwell requires a matched open visit.',liveButtons(button('Export delay report','export','download',true)))+banner()+summary([['Trucks at customer premises',rows.length],['Verified over threshold',rows.filter(x=>x.delay>0).length],['Arrival time unknown',rows.filter(x=>x.dwell==null).length]])+table('Customer dwell register','Only uniquely mapped customer records with configured free hours receive verified delay figures. Unresolved SLA is not treated as zero.',rows,liveC.delay,{options:['Delayed','Within SLA','Arrival unknown','SLA unverified']})+simpleTable('Jobs and delays by customer','Today’s allocation lines and current geofence dwell',cr,[['Customer','customer'],['Assigned lines','jobs'],['Active','active'],['Completed','completed'],['At premises','at'],['Delayed','delayed'],['Unknown arrival','unknown'],['Avg verified dwell','avg',r=>knownDur(r.avg)],['Total over threshold','over',r=>knownDur(r.over)]],'exportLiveCustomers')
}
function liveEvents(){let rows=data.events.filter(e=>liveDay(e.at)>=liveDates()&&liveDay(e.at)<=nowDay()).sort((a,b)=>b.at.localeCompare(a.at));return head('Geofence events','Recorded Wialon site arrival and departure events, not approximated from the latest GPS fix.',periodControl()+liveButtons(button('Export events','export','download',true)))+banner()+summary([['Events in period',rows.length],['Arrivals',count(rows,'type','Arrival')],['Departures',count(rows,'type','Departure')]])+table('Geofence event log','Job association shown only when one assignment matches the vehicle at the event time.',rows,liveC.event,{options:['Arrival','Departure'],key:'type'})}
function liveExceptions(){let r=exceptions();return head('Exception alerts','Review stale GPS fixes, unverified arrivals, stop evidence and GPS-only trips.',liveButtons(button('Export exceptions','export','download',true)))+banner()+summary([['Exceptions',r.length],['Critical',count(r,'severity','Critical')],['Warnings',count(r,'severity','Warning')]])+table('Operational exception queue','Read-only review indicators; no delivery failure or theft conclusions are generated automatically.',r,liveC.exception,{options:['Critical','Warning'],key:'severity'})}
function liveDrivers(){return head('Driver records','Active Auto Trucks driver records and current vehicle associations. Contact and licence numbers are not retrieved.',liveButtons(button('Export driver register','export','download',true)))+banner()+summary([['Active drivers',data.drivers.length],['Assigned vehicles',count(data.drivers,'status','Assigned')],['Unassigned',count(data.drivers,'status','Unassigned')]])+table('Driver directory','Current allocation driver where available, otherwise registered usual driver.',data.drivers,liveC.driver,{options:['Assigned','Unassigned']})}
function liveReports(){let rows=periodLiveRows(data.trips),dates=[];for(let d=liveDates();d<=nowDay();d=new Date(Date.parse(d+'T00:00:00Z')+86400000).toISOString().slice(0,10))dates.push(d);
 let report=dates.map(date=>{let tr=rows.filter(t=>liveDay(t.end||t.start)===date);return {date,trips:tr.length,candidate:count(tr,'status','ERP candidate'),review:count(tr,'status','GPS only · review'),unknown:tr.filter(t=>!['ERP candidate','GPS only · review'].includes(t.status)).length,complete:data.ethosAllowed?data.submittedNotes.filter(n=>n.date===date).length:'Restricted',km:Math.round(tr.reduce((s,t)=>s+(t.distance??0),0)*10)/10}});let max=Math.max(...report.map(r=>r.trips),1);
 return head('Operations reports','Daily and seven-day synchronized GPS / ERP reporting, with distinct evidence classifications.',periodControl()+liveButtons(button('Export report','export','download',true)))+banner()+summary([['GPS trips',rows.length],['GPS distance',Math.round(rows.reduce((s,r)=>s+(r.distance||0),0)).toLocaleString()+' km'],['Submitted ERP notes',data.ethosAllowed?report.reduce((s,r)=>s+r.complete,0):'Restricted']])+'<div class="card table-card"><div class="card-head"><div><h2>GPS trip reconciliation by day</h2><p>Candidate matches are not confirmed deliveries</p></div></div><div class="chart">'+report.map(r=>'<div class="barrow"><span>'+esc(r.date.slice(5))+'</span><div class="bartrack" style="display:flex"><div class="barfill" style="background:#347cdd;width:'+100*r.candidate/max+'%"></div><div class="barfill amber" style="width:'+100*r.review/max+'%"></div><div class="barfill" style="background:#98a6b7;width:'+100*r.unknown/max+'%"></div></div><b>'+r.trips+'</b></div>').join('')+'</div><div class="chart-legend"><span><i class="dot blue"></i> ERP candidate</span><span><i class="dot amber"></i> GPS-only review</span><span><i class="dot gray"></i> Unverified/restricted</span></div></div>'+table('Period performance summary','Daily GPS records and submitted ERP notes, separately counted',report,liveC.report,{search:false})}
function liveIntegrations(){let g=freshLabel(data.gpsSync,LIVE_GPS_STALE_MINS),e=data.ethosAllowed?freshLabel(data.ethosSync,LIVE_ERP_STALE_MINS):['gray','Permission required'];
 return head('Integration settings','Last recorded synchronization attempts · read-only dashboard.',liveButtons(button('Disconnect live','disconnect','link')))+banner()+'<div class="integration-grid">'+[['WL','Wialon / SafeTrac',g[1],'Last GPS attempt '+fmtDate(data.gpsSync?.at)+' EAT'],['ET','ERPNext / Ethos',e[1],data.ethosAllowed?'Last Ethos attempt '+fmtDate(data.ethosSync?.at)+' EAT':'Dashboard permission required'],['SB','Supabase Control Tower','Connected','Server-side authorized Data API · GET only, Control Tower RLS']].map(a=>'<div class="card integration"><div class="integration-top"><span class="app-mark">'+a[0]+'</span><span class="tag '+(a[2]==='Connected'||a[2]==='Synced'?'green':'gray')+'">'+esc(a[2])+'</span></div><h3>'+esc(a[1])+'</h3><p>'+esc(a[3])+'</p></div>').join('')+'</div><div class="report-grid"><div class="card body-card"><h2>Access & refresh</h2><p>Each viewer signs in with their existing Control Tower account. Dashboard permission is required; ERP records are visible to authorized tracking accounts. Every data query is authenticated and uses Control Tower row-level security.</p><p>The Worker builds an authorized, bounded snapshot every two minutes while the page is open. Incoming freshness depends on direct provider synchronization; nothing is written upstream.</p><div class="callout">No API secret or service-role key is included in the Site. The sign-in lasts for this browser tab, up to ten hours, and is shared with the dispatch pages. Loaded records stay in memory only.</div></div><div class="card body-card"><h2>Production isolation</h2><p>This dashboard reads Control Tower records. Verify provider credentials, scheduled jobs and source connections in the Control Tower project separately.</p><p>Missing or unauthorized information remains unavailable. GPS-only trips require investigation rather than being labeled failed deliveries.</p></div></div>'}
const qualityTruckCols=[['Truck','registration',r=>truckLink(r.id,r.registration)],['Base','baseId'],['Tracker link','link',r=>tag(r.link)],['GPS fix state','fixState',r=>tag(r.fixState)],['Last fix (EAT)','lastFix',r=>fmtDate(r.lastFix)],['Age (minutes)','age',r=>r.age==null?'Unknown':esc(r.age)],['Last speed (km/h)','lastSpeed'],['Last-known location','location']];
const qualityGeoCols=[['Wialon geofence ID','id'],['Customer geofence','name'],['Mapped customer','customer'],['Mapping','mapping',r=>tag(r.mapping)],['Configured free hours','sla',r=>r.sla==null?'Unverified':esc(r.sla)]];
function liveQuality(){
 const t=data.qualityTrucks||[],g=data.qualityGeofences||[],unlinked=t.filter(r=>r.link!=='Linked'),unmapped=g.filter(r=>r.mapping!=='Mapped');
 window.liveQualityGeo=g;
 return head('Data integrity & mapping','Reconciliation register · verified source records',liveButtons(button('Export truck mapping','export','download',true)))+banner()+summary([['Active fleet records',t.length],['Missing Wialon links',unlinked.length],['Last seen moving · overdue',t.filter(r=>r.status==='Last seen moving · overdue').length],['Customer geofences needing review',unmapped.length]])+'<div class="callout">Resolve missing tracker links and verify customer associations in the Control Tower master data. This view never changes a truck, geofence or customer.</div>'+table('Fleet registration & GPS integrity','Overdue means the last fix is more than 15 minutes old. Last speed does not indicate current movement.',t,qualityTruckCols,{options:[...new Set(t.map(r=>r.status))]})+simpleTable('Customer geofence mapping','One row per customer geofence. A confirmed customer and configured free-hours allowance are needed for delay reporting.',g,qualityGeoCols,'exportQualityGeo');
}
const liveRenderers={overview:liveOverview,fleet:liveFleet,jobs:liveJobs,trips:liveTripView,evidence:liveEvidence,customers:liveCustomers,events:liveEvents,exceptions:liveExceptions,drivers:liveDrivers,reports:liveReports,dataquality:liveQuality,integrations:liveIntegrations};
render=function(focus=false){
 if(mode!=='live'){ $('appShell').hidden=true; $('productionGate').hidden=false; $('content').innerHTML=''; return; } $('productionGate').hidden=true; $('appShell').hidden=false;
 if(mode==='live'){Object.assign(renderers,liveRenderers);statuses.splice(0,statuses.length,...liveStatusList)}
 else{Object.assign(renderers,original.reporters);statuses.splice(0,statuses.length,...original.statuses)}
 original.render(focus);
 $('connectLive').textContent=mode==='live'?'Sign out':'Sign in';
 $('connectLive').classList.toggle('primary',mode!=='live');
 $('connectLive').setAttribute('aria-label',mode==='live'?'Sign out of Auto Trucks':'Sign in to Auto Trucks');
};
go=function(p,opts={}){if(!opts.keepCluster)liveClusterIds=null;if(mode==='live'&&location.hash.slice(1)!==p)history.replaceState(null,'','#'+p);original.go(p,opts)}
const hashPage=()=>Object.hasOwn(views,location.hash.slice(1))?location.hash.slice(1):'overview';
exportRows=function(state){if(mode!=='live')return original.exportRows(state);if(!state)return showToast('No records to export.');let header=state.cols.map(c=>csvValue(c[0])).join(',');let r=state.rows.map(row=>state.cols.map(c=>csvValue(row[c[1]])).join(','));download('auto-trucks-'+page+'-'+nowDay()+'-READ-ONLY.csv',header+'\r\n'+r.join('\r\n'),'text/csv;charset=utf-8');showToast('Exported '+state.rows.length+' live records')}
detail=function(type,id){original.detail(type,id);if(mode==='live'&&$('drawer').classList.contains('open')){
 let el=$('drawerContent');const c=el.querySelector('.callout');if(c)c.textContent='Live synchronized record · read-only · check source timestamps.';
 let h=el.querySelector('.drawer-head h2');if(h&&type==='job')h.textContent=liveRef(id);if(h&&type==='truck')h.textContent=liveTruckLabel(id); if(h&&type==='trip'){const trip=data.trips.find(t=>t.id===id);if(trip)h.textContent='GPS trip · '+fmtDate(trip.start);} if(h&&type==='exception'){const ex=exceptions().find(x=>x.id===id);if(ex)h.textContent=ex.type;}
 el.querySelectorAll('.detail-grid > div').forEach(box=>{const label=box.querySelector('small'),value=box.querySelector('b');if(!label||!value)return;const record=type==='truck'?data.trucks.find(t=>t.id===id):type==='trip'?data.trips.find(t=>t.id===id):null;if(record&&label.textContent==='Dwell'&&record.dwell==null)value.textContent='Unknown';if(record&&label.textContent==='Distance'&&record.distance==null)value.textContent='Unknown';});
 if(type==='job'||type==='truck'){
  const evidence=type==='job'?(data.evidence||[]).filter(x=>x.id===id):(data.evidence||[]).filter(x=>x.truck===id);
  const rows=evidence.flatMap(j=>(j.progressSteps||[]).map(step=>({job:j.reference,...step}))).sort((a,b)=>String(b.at).localeCompare(String(a.at)));
  const panel='<div class="card body-card" style="margin:12px 0"><h2>Recorded operational progress</h2><p>Avocado truck steps. Sources and timestamps are kept distinct.</p>'+(rows.length?rows.slice(0,50).map(r=>'<div style="padding:8px 0;border-bottom:1px solid #e1e6ec"><b>'+esc(String(r.step).replace(/_/g,' '))+'</b><div>'+esc(fmtDate(r.at))+' EAT · '+esc(r.source)+' · '+esc(r.job)+'</div>'+(r.site?'<div>'+esc(r.site)+'</div>':'')+'</div>').join(''):'<p>No accessible recorded steps in the seven-day window.</p>')+'</div>';
  if(typeof el.insertAdjacentHTML==='function')el.insertAdjacentHTML('beforeend',panel);
 }
 const title=el.querySelector('.drawer-head .eyebrow');if(title)title.textContent='Read-only '+type+' record';
 // Fix visible linked record labels in live detail.
 el.querySelectorAll('[data-detail="truck"]').forEach(b=>b.textContent='View '+liveTruckLabel(b.dataset.id));el.querySelectorAll('[data-detail="job"]').forEach(b=>b.textContent='View job '+liveRef(b.dataset.id));
}}
function showLogin(){if(liveLoading)return;$('liveLoginError').hidden=true;$('livePassword').value='';$('liveDialog').showModal();$('liveIdentity').focus()}
function clearLive(reason='Signed out of Auto Trucks.'){
 loginNonce++;liveGeneration++;liveSignOut();liveProfile=null;liveError='';liveLoading=false;liveInFlight=false;clearInterval(liveRefreshHandle);liveRefreshHandle=null;
 data=DEMO;mode='locked';window.liveEvidenceRows=[];window.liveQualityGeo=[];window.liveCustomerSummary=[];liveClusterIds=null;closeDrawer();go('overview');showToast(reason)
}
async function refreshLive(force=false){
 if(mode!=='live'||liveInFlight||!liveSession)return;
 const nonce=liveGeneration;liveInFlight=true;
 if(force)showToast('Refreshing authenticated live snapshot…');
 try{
  const snapshot=await liveSnapshot(force);
  if(nonce!==liveGeneration||mode!=='live')return;
  data=snapshot;liveError='';render();if(force)showToast('Live snapshot refreshed')
 }catch(e){if(nonce!==liveGeneration)return;if(e instanceof LiveAuthError){clearLive('Session expired or access revoked. Sign in again.');return}
 liveError='The data refresh failed. Showing last successful snapshot.';render();if(force)showToast(liveError)
 }finally{if(nonce===liveGeneration)liveInFlight=false}
}
action=function(a){
 if(a==='connect'){showLogin();return}
 if(a==='disconnect'){clearLive();return}
 if(a==='clearlivecluster'){liveClusterIds=null;pageNum=1;render();return}
 if(mode==='live'){
  if(a==='refresh'){refreshLive(true);return}
  if(a==='exportEvidence'){exportRows({rows:window.liveEvidenceRows||[],cols:evidenceCols});return}
  if(a==='exportQualityGeo'){exportRows({rows:window.liveQualityGeo||[],cols:qualityGeoCols});return}
  if(a==='exportERP'){exportRows({rows:periodLiveRows(data.erpTrips),cols:liveC.erp});return}
  if(a==='exportLiveCustomers'){exportRows({rows:window.liveCustomerSummary||[],cols:[['Customer','customer'],['Assigned lines','jobs'],['Active','active'],['Completed','completed'],['At premises','at'],['Delayed','delayed'],['Unknown arrival','unknown'],['Avg confirmed dwell','avg'],['Total over threshold','over']]});return}
 }
 if(mode==='live'&&!['import','fixture','reset'].includes(a))original.action(a)
};
async function openLive(current){
 let snapshot;
 try{snapshot=await liveSnapshot(true)}catch(e){if(e instanceof LiveDispatchOnly){location.href='dispatch.html';return false}throw e}
 if(!current())return false;
 if(snapshot.access?.mustChangePassword){location.href='dispatch.html';return false}
 mode='live';data=snapshot;liveError='';liveGeneration++;go(hashPage());
 clearInterval(liveRefreshHandle);liveRefreshHandle=setInterval(()=>{if(document.visibilityState==='visible')refreshLive(false)},LIVE_REFRESH_MS);
 return true;
}
$('connectLive').addEventListener('click',()=>mode==='live'?clearLive():showLogin());
$('gateSignIn').addEventListener('click',showLogin);
$('closeLogin').addEventListener('click',()=>{if(!liveLoading)$('liveDialog').close()});
$('liveDialog').addEventListener('cancel',e=>{if(liveLoading)e.preventDefault()});
$('liveForm').addEventListener('submit',async e=>{
 e.preventDefault();if(liveLoading)return;const nonce=++loginNonce;liveLoading=true;$('liveSubmit').disabled=true;$('closeLogin').disabled=true;$('liveSubmit').textContent='Signing in…';$('liveLoginError').hidden=true;
 const identity=$('liveIdentity').value,password=$('livePassword').value;$('livePassword').value='';
 try{
  await liveLogin(identity,password);
  if(nonce!==loginNonce)return;
  $('liveSubmit').textContent='Loading fleet records…';
  if(!await openLive(()=>nonce===loginNonce))return;
  $('liveDialog').close();$('liveIdentity').value='';showToast('Connected to live Auto Trucks data');
 }catch(err){if(nonce!==loginNonce)return;liveForget();liveProfile=null;$('liveLoginError').hidden=false;$('liveLoginError').textContent=err instanceof LiveAuthError?err.message:err.message||'Unable to connect. Please verify your Control Tower account and try again.'}
 finally{if(nonce===loginNonce){liveLoading=false;$('liveSubmit').disabled=false;$('closeLogin').disabled=false;$('liveSubmit').textContent='Connect to live data';$('livePassword').value=''}}
});
document.addEventListener('click',e=>{const b=e.target.closest('[data-live-cluster]');if(!b||mode!=='live')return;liveClusterIds=liveMapGroups[Number(b.dataset.liveCluster)]||[];page='fleet';query='';filter='All';zoneFilter=null;pageNum=1;render();window.scrollTo(0,0)});
document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-live-cluster]')){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}))}});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&mode==='live')refreshLive(false)});
window.addEventListener('hashchange',()=>{if(mode==='live'&&hashPage()!==page)go(hashPage())});
// Clear records from view when leaving. The session itself stays in this tab until sign-out.
window.addEventListener('pagehide',()=>{clearInterval(liveRefreshHandle);data=DEMO;mode='locked';$('content').innerHTML='';$('appShell').hidden=true;$('productionGate').hidden=false});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
render();
if(liveResume()){
 const nonce=loginNonce;$('gateSignIn').disabled=true;$('gateSignIn').textContent='Loading fleet records…';
 openLive(()=>nonce===loginNonce).catch(e=>{if(e instanceof LiveAuthError)liveForget();showToast(e.message)}).finally(()=>{$('gateSignIn').disabled=false;$('gateSignIn').textContent='Sign in to Auto Trucks'});
}
