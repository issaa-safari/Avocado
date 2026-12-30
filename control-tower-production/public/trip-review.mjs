// Review evidence only. A same-day plate match never completes a delivery.
const DAY=86400000;
const day=v=>Math.floor((Date.parse(v)+10800000)/DAY);
const date=v=>new Date((day(v))*DAY).toISOString().slice(0,10);
const norm=p=>String(p??'').toUpperCase().replace(/[^A-Z0-9]/g,'');
const unique=xs=>[...new Set(xs.filter(Boolean))];
const join=xs=>unique(xs).join(', ');
const near=(x,y,a,b,m)=>Number.isFinite(x)&&Number.isFinite(y)&&Math.hypot(x-a,y-b)*111200<m;

// Classification applies to the exception report only. A staging stop is never a sale.
export function site(ids,x,y,zones){
 const has=(...values)=>values.some(n=>ids.includes(n));
 if(has(12,14,19,21,44))return 'Border';
 if(has(4,8,9,15,16,18,20,22,23))return 'Waiting';
 if(has(6))return 'NFT Nairobi';
 if(has(1,13,34))return 'Yard';
 if(has(5)||near(x,y,-1.04195,36.48364,950))return 'Naivasha ICD';
 if(has(3)||near(x,y,-.97944,36.58226,900))return 'Mai Mahiu holding';
 if(has(28)||near(x,y,-1.338,36.880,320))return 'Embakasi ICD';
 if(has(11,33,29,30,31))return 'Port / rail';
 if(has(26)||near(x,y,.342433,32.699799,360))return 'Roofings area, Uganda';
 if(has(7)||near(x,y,-1.451487,36.976417,280))return 'Athi River / Mavuno area';
 if(has(42)||near(x,y,-1.470496,36.967202,260))return 'EPZ Road';
 const z=ids.map(id=>zones.get(id)).find(a=>a&&['yard','loading','customer','border'].includes(a[2]));
 return z?(z[2]==='customer'?z[1]:'Other base'):'';
}
const bases=['NFT Nairobi','Naivasha ICD','Mai Mahiu holding','Yard','Port / rail','Other base'];
export function journeys(stops,zones){
 const open=new Map(),out=[];
 for(const [p,start,end,ids,x,y,minutes] of stops){
  if(!p||!start||minutes<30)continue;
  const plate=norm(p),dest=site((ids||[]).map(Number),x,y,zones);
  if(!dest||dest==='Waiting')continue;
  if(bases.includes(dest)){
   open.set(plate,{origin:dest,departed:end,border:false});continue;
  }
  const b=open.get(plate);
  if(!b?.departed)continue;
  if(dest==='Border'){b.border=true;continue}
  const hours=(Date.parse(start)-Date.parse(b.departed))/3600000;
  if(hours<0||hours>240)continue;
  open.delete(plate);
  const local=dest==='Embakasi ICD';
  if(local&&b.origin!=='NFT Nairobi')continue;
  out.push({...b,plate,arrived:start,destination:dest,local,evidence:join([minutes+' min',b.border&&'Border stop',x!=null&&y!=null&&x+', '+y])});
 }
 return out;
}
export function review(raw){
 const {today,generated}=raw,now=day(today),rows=[],decisions=new Map((raw.decisions||[]).map(x=>[x.ref,x]));
 const age=v=>v?(Date.parse(generated)-Date.parse(v))/60000:Infinity;
 const stale=raw.failed||!(age(raw.erpAt)<=90),gpsStale=!(age(raw.gpsAt)<=120);
 const notes=raw.notes||[],trips=raw.trips||[],invoices=raw.invoices||[],lines=raw.lines||[],activity=raw.activity||[];
 const docs=new Map(),links=new Map(),bills=new Map();
 function put(map,k,v){if(k){if(!map.has(k))map.set(k,[]);map.get(k).push(v)}}
 for(const [key,d,p,,,,,state,alias] of notes){
  for(const id of unique([norm(p),norm(alias)]))put(docs,id,{key,d:day(d),state});
 }
 for(const [key,d,p,n,m,state,alias] of trips){
  for(const id of unique([norm(p),norm(alias)]))put(docs,id,{key,d:day(d),state});
  for(const id of unique([n,m]))put(links,id,{key,state});
 }
 for(const [key,d,p,n,,alias] of invoices){
  for(const id of unique([norm(p),norm(alias)]))put(docs,id,{key,d:day(d),state:1});
  put(bills,n,key);
 }
 function add(ref,kind,p,d,route,evidence,issue){
  const saved=decisions.get(ref);
  rows.push({ref,kind,plate:p||'Unmapped',date:d,route,evidence,issue,decision:saved?.decision||'Open',reason:saved?.evidence||'',revision:saved?.revision||0});
 }
 const history=raw.history||[],examples=history.filter(h=>h.evidence==='Example');
 const parties=new Map(notes.filter(n=>n[7]===1).map(n=>[n[0],n[4]||n[9]]));
 const previous=history.filter(h=>h.evidence!=='Example');
 const events=journeys(raw.stops||[],new Map((raw.zones||[]).map(z=>[Number(z[0]),z])));
 for(const h of [...previous,...events]){
  const {plate:p,origin,destination,departed,arrived}=h;
  if(events.includes(h)&&previous.some(a=>a.plate===p&&a.destination===destination&&Math.abs(Date.parse(a.arrived)-Date.parse(arrived))<12*3600000))continue;
  const start=day(departed),finish=day(arrived),ref='exit:'+p+':'+Date.parse(departed)+':'+Date.parse(arrived);
  if(events.includes(h)&&finish<now-29)continue;
  const around=(docs.get(p)||[]).filter(a=>a.d>=start-7&&a.d<=finish+7);
  const seen=around.filter(a=>a.state===1&&a.d>=start-2&&a.d<=finish+2);
  const work=lines.filter(l=>norm(l[0])===p&&day(l[1])>=start-1&&day(l[1])<=finish);
  const reported=activity.filter(l=>norm(l[0])===p&&day(l[1])>=start&&day(l[1])<=finish);
  const prior=h.prior_note?h:examples.filter(e=>e.plate===p&&e.destination===destination&& (e.origin===origin||(['Mai Mahiu holding','Naivasha ICD'].includes(origin)&&['Mai Mahiu holding','Naivasha ICD'].includes(e.origin)))&&Date.parse(e.arrived)<Date.parse(departed)).sort((a,b)=>Date.parse(b.arrived)-Date.parse(a.arrived))[0];
  const type=h.local?'Shunting':stale||gpsStale?'Check feed':seen.length?'Nearby records':around.length?'Wider match':finish>=now-1?'Recent movement':prior?'Repeated route':'GPS review';
  add(ref,type,p,date(departed),origin+' → '+destination,join([date(arrived),h.evidence,prior&&'Earlier: '+join([prior.prior_note,prior.prior_trip,parties.get(prior.prior_note)]),...work.map(l=>l[2]||'Allocation without file'),...reported.map(l=>l[4]||'Shift reported'),...around.map(a=>a.key+(a.state===1?'':' (not submitted)'))]),
    h.local?'Check shift totals and gate passes':stale||gpsStale?'Refresh before assessing records':seen.length?'Check which job the records cover':around.length?'Check dates or excluded documents':finish>=now-1?'Allow time for posting':'Check dispatch and proof of delivery');
  Object.assign(rows.at(-1),{origin,destination});

 }
 for(const [p,d,file,from,to,c,id,mapped,fromMapped,customer,kind] of lines){
  if(day(d)<now-29)continue;
  const route=join([from,to,c||customer]);
  const sameJob=notes.filter(n=>n[7]===1&&file&&n[3]===file&&[norm(n[2]),norm(n[8])].includes(norm(p))&&day(n[1])>=day(d)-1&&day(n[1])<=day(d)+7);
  const shiftRows=activity.filter(l=>norm(l[0])===norm(p)&&day(l[1])===day(d));
  const logged=join(shiftRows.map(l=>(l[2]||'Shift')+' × '+l[3]+' '+(l[4]||'')));

  const shunt=/barcode|bar code|shunt/i.test(route+' '+kind)||(/NFT/i.test(from)&&/ICD/i.test(to));
  const incomplete=join([!file&&'Job file',!from&&'Origin',!to&&'Destination',!customer&&!c&&'Customer',!kind&&'Operation']);
  if(incomplete||shunt)add('job:'+id,shunt?'Shunting':'Allocation',p,d,route,join([file||'No job file',logged]),incomplete||'Confirm shift count');
  else if(now-day(d)>=3&&!sameJob.length&&shiftRows.length)
   add('job:'+id,stale?'Check feed':'Note link',p,d,route,join([file,logged]),stale?'Check Ethos':'Match reported work to a note');

  if((to&&!mapped)||(from&&!fromMapped))add('map:'+id,'Site mapping',p,d,route,join([!fromMapped&&from,!mapped&&to]),'Link a physical site only. Leave towns unlinked.');
 }
 for(const [n,d,p,so,c,billed,status,state,alias,account] of notes){
  if(state!==1||day(d)<now-29||day(d)>now)continue;
  const linked=links.get(n)||[],missing=!linked.some(l=>l.state===1);
  const due=billed!=null&&Number(billed)<100&&now-day(d)>3&&status!=='Closed';
  if(!missing&&!due)continue;
  add('note:'+n,stale?'Check feed':missing?'Trip link':'Billing review',p||alias,d,c||account,
    join([n,so,...linked.map(l=>l.key+(l.state===1?'':' (not submitted)')),...(bills.get(n)||[])]),
    stale?'Refresh Ethos':join([missing&&(raw.pendingTrips?'Verify trip detail sync':'Check trip link'),due&&('Check billing · '+Math.round(billed)+'% billed')]));
 }
 const submitted=new Set(notes.filter(n=>n[7]===1).map(n=>n[0]));
 const byTrip=new Map();
 for(const [k,d,p,n,m,state,alias,so] of trips){
  if(state!==1||day(d)<now-29||day(d)>now)continue;
  if(!byTrip.has(k))byTrip.set(k,{d,p:p||alias,so,refs:new Set()});
  for(const a of [n,m])if(a)byTrip.get(k).refs.add(a);
 }
 for(const [k,{d,p,so,refs}] of byTrip)if(![...refs].some(r=>submitted.has(r)))
  add('trip:'+k,stale?'Check feed':'Note link',p,d,so,join([k,...refs]),refs.size?'Check note status or older dates':'Check delivery note');
 return {rows,stale,gpsStale,generated,pendingInvoices:raw.pendingInvoices,pendingTrips:raw.pendingTrips};
}
