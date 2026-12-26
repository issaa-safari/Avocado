// Invented company: 14 trucks, 3 bases, sample clients, orders and GPS. Loaded through the same functions the real updates use.
import {readFileSync} from 'node:fs';
import {permissionsFor,ROLES} from '../../public/access.mjs';
export async function loadSample(sys){
 const {db}=sys,one=async(q,a=[])=>Object.values((await db.query(q,a)).rows[0]||{x:null})[0],now=Date.now(),iso=m=>new Date(now+m*60000).toISOString(),day=n=>new Date(now+10800000+n*86400000).toISOString().slice(0,10);
 await db.query(readFileSync(new URL('../../../supabase/seed.sql',import.meta.url),'utf8'));
 await db.query('truncate public.gps_sync_log,public.ethos_sync_log');
 const id={trucks:{},drivers:{},trailers:{},staff:{}};
 for(let i=1;i<=14;i++){
  const base=i<=8?'mombasa':i<=12?'nairobi':'naivasha',plate='KZ'+(i<8?'A':'B')+(100+i)+'ABCDEFGHJKLMNP'[i-1];
  const d=await one("insert into public.drivers(full_name,phone,base_id) values($1,$2,$3) returning id",['Sample Driver '+i,'07000000'+String(i).padStart(2,'0'),base]),t=await one("insert into public.trailers(plate) values($1) returning id",['ZT'+(1000+i)]);
  id.trucks[i]=await one("insert into public.trucks(plate,base_id,type,ownership,usual_driver_id,usual_trailer_id,wialon_unit_id) values($1,$2,'flatbed','own',$3,$4,$5) returning id",[plate,base,i===14?null:d,i===14?null:t,i===13?null:String(9000+i)]);id.drivers[i]=d;id.trailers[i]=t;id['plate'+i]=plate;
 }
 for(const [k,n] of [['C-ALPHA','ALPHA STEEL SAMPLE'],['C-BETA','BETA FOODS SAMPLE'],['C-GAMMA','GAMMA CEMENT SAMPLE']]){await db.query("insert into public.ethos_customers(name,customer_name) values($1,$2)",[k,n]);await db.query('insert into public.clients(name,free_hours) values($1,4) on conflict do nothing',[n])}
 const company=await one('select company from public.ct_erp_companies where enabled limit 1');
 for(const [n,c,cn,con,what] of [['SAL-ORD-2026-90001','C-ALPHA','ALPHA STEEL SAMPLE','ALPHA STORES','Transport of coils'],['SAL-ORD-2026-90002','C-BETA','BETA FOODS SAMPLE','BETA DEPOT','Containers'],['SAL-ORD-2026-90003','C-GAMMA','GAMMA CEMENT SAMPLE','GAMMA SITE','Bitumen drums']])
  await db.query("insert into public.ethos_sales_orders(name,docstatus,status,customer,customer_name,consignee,description,company,created_at,source_system,diesel_sale,job_location) values($1,1,'To Deliver and Bill',$2,$3,$4,$5,$6,now()-interval '3 days','ethos-apft',false,'Mombasa')",[n,c,cn,con,what,company]);
 await db.query("insert into public.ethos_sync_log(mode,ok,at) values('headers:orders',true,now())");
 const G=[[1,'SAMPLE YARD MAIN','yard',-4.05,39.60],[2,'ALPHA STEEL SAMPLE','customer',-1.30,36.85],[3,'SAMPLE BERTH TERMINAL','loading',-4.04,39.63],[4,'SAMPLE BORDER POST','border',-0.60,34.20],[5,'BETA FOODS SAMPLE','customer',-1.10,37.00],[6,'SAMPLE FUEL STOP','other',-2.70,38.10]];
 await db.query('select public.gps_ingest($1)',[{run:{mode:'today',from:iso(-1440),to:iso(0)},geofences:G.map(([i,n,,lat,lon])=>({id:i,name:n,shape:'circle',lat,lon,radius_m:600}))}]);
 for(const [i,,t] of G)await db.query('update public.gps_geofences set site_type=$2,type_locked=true where wialon_id=$1',[i,t]);
 const unit=i=>String(9000+i),daily=[-1,0].flatMap(n=>[1,2,3,4,5,6,7,8,9,10,11,12].map(i=>({unit:unit(i),date:day(n),km:40+i*7,driving_hours:2,engine_hours:3,idle_hours:1,max_speed:70,first_move:iso(-600),last_move:iso(-10),night_km:0})));
 await db.query('select public.gps_ingest($1)',[{run:{mode:'today',from:iso(-1440),to:iso(0)},daily,visits:[{unit:unit(9),geofence_id:2,geofence_name:'ALPHA STEEL SAMPLE',arrived_at:iso(-540),left_at:iso(-1),ongoing:true},{unit:unit(10),geofence_id:5,geofence_name:'BETA FOODS SAMPLE',arrived_at:iso(-300),left_at:iso(-120),ongoing:false},{unit:unit(11),geofence_id:2,geofence_name:'ALPHA STEEL SAMPLE',arrived_at:iso(-900),left_at:iso(-700),ongoing:false}],
  trips:[1,2,3,9,10].map(i=>({unit:unit(i),started_at:iso(-400),ended_at:iso(-340),km:25+i})),stops:[{unit:unit(3),started_at:iso(-200),ended_at:iso(-150),minutes:50,place:'Sample Road',lat:-2,lon:38}]}]);
 // Positions, one step at a time, with the real minute check after each.
 const at={1:[-4.05,39.60],2:[-4.05,39.60],3:[-3.5,39.2],4:[-3.2,38.9],5:[-4.04,39.63],6:[-4.05,39.60],7:[-3.0,38.5],8:[-4.05,39.60],9:[-1.30,36.85],10:[-1.10,37.00],11:[-1.5,37.2],12:[-1.4,36.9],14:[-0.7,36.4]},moving=[3,4,7,11];
 for(const m of [-9,-6,-3]){
  for(const [i,[lat,lon]] of Object.entries(at)){const go=moving.includes(+i),f=(m+9)*.01;await db.query("insert into public.gps_last_position(truck_id,at,lat,lon,place,speed) values($1,$2,$3,$4,$5,$6) on conflict(truck_id) do update set at=excluded.at,lat=excluded.lat,lon=excluded.lon,speed=excluded.speed",[id.trucks[i],iso(+i===12?-300:m),lat+(go?f:0),lon+(go?f:0),go?'Sample Highway':'Sample stop',go?(+i===7?96:55):0])}
  await db.query('select app.ct_monitor()');
 }
 for(let i=0;i<3;i++)await db.query("insert into public.gps_sync_log(mode,ok,at) values('positions',true,now()-$1*interval '2 minutes')",[i]);
 await db.query("insert into public.ethos_delivery_trips(name,docstatus,status,so_name,plate,truck_id,departure_time,source_system,company,driver_name) values('SAMPLE-TRIP-1',1,'In Transit','SAL-ORD-2026-90002',$1,$2,now()-interval '1 hour','ethos-apft',$3,'Sample Driver 3')",[id.plate3,id.trucks[3],company]);
 for(const [r,x] of Object.entries(ROLES)){const p=permissionsFor(x.levels,x.anyDate);if(r==='admin')p.permissions=[...new Set([...p.permissions,'allocation.edit'])].sort();id.staff[r]=await sys.addPerson(r+'@example.test','Sample-pass-1','Sample '+x.label,p.permissions,p.pages,['mombasa','nairobi','naivasha'],{all:r==='admin'||r==='management'})}
 await sys.addPerson('new@example.test','Temp-pass-1','Sample Newcomer',permissionsFor(ROLES.clerk.levels).permissions,permissionsFor(ROLES.clerk.levels).pages,['mombasa'],{temp:true});
 return {id,day,one};
}
