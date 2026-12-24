/* eslint-disable -- Deno source, kept exactly as deployed below line 2. */
// @ts-nocheck
import {createClient} from "npm:@supabase/supabase-js@2";
import {ETHOS_FIELDS,mapSalesOrder,mapDeliveryNote,mapDeliveryTrip,mapSalesInvoice,mapCustomer,mapDriver,ethosTime} from "./ethos-map.ts";
type Doc=Record<string,any>; const parts={orders:"Sales Order",notes:"Delivery Note",trips:"Delivery Trip",invoices:"Sales Invoice",customers:"Customer",drivers:"Driver"} as const;type Part=keyof typeof parts;
const env=(k:string)=>Deno.env.get(k)?.trim()||""; const db=()=>createClient(env("SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{auth:{persistSession:false}});
const out=(x:unknown,status=200)=>new Response(JSON.stringify(x),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const s=(v:unknown)=>v==null?null:String(v).trim()||null;const num=(v:unknown)=>v==null||v===""||!Number.isFinite(Number(v))?null:Number(v);
function root(){const u=new URL(env("ETHOS_URL"));if(u.protocol!=="https:"||u.hostname!=="autoportsfreightterminal.ethostechhub.com"||u.pathname!=="/"||u.username||u.password)throw Error("Unexpected ERP base URL");return u}
async function get(path:string,params:Record<string,unknown>={}){
 const u=new URL(path,root());for(const[k,v] of Object.entries(params))u.searchParams.set(k,typeof v==="string"?v:JSON.stringify(v));
 const r=await fetch(u,{method:"GET",headers:{Authorization:"token "+env("ETHOS_API_KEY")+":"+env("ETHOS_API_SECRET"),Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error("ERP_HTTP_"+r.status);
 const v=await r.json();return v.data;
}
async function allowed(req:Request){const api=req.headers.get("x-control-tower-sync");if(api){const {data}=await db().rpc("ct_sync_secret_ok",{p_secret:api});return data===true}const a=req.headers.get("Authorization");if(!a)return false;const svc=createClient(env("SUPABASE_URL"),env("SUPABASE_ANON_KEY"),{global:{headers:{Authorization:a}},auth:{persistSession:false}});
 const {data}=await svc.auth.getUser();if(!data?.user)return false;const {data:profile}=await svc.from("profiles").select("active,permissions,role").eq("id",data.user.id).maybeSingle();return !!profile?.active&&(profile.role==="admin"||profile.permissions?.includes("job_control"))}
const transaction=(p:Part)=>["orders","notes","trips","invoices"].includes(p);
const resultType=(p:Part)=>p==="orders"||p==="notes"||p==="trips"?"ct_ethos_ingest":"ct_ethos_ingest_extra";
function fields(p:Part){const f=[...(ETHOS_FIELDS[parts[p]] as readonly string[])];if(transaction(p))f.push("company");if(p==="orders")f.push("custom_diesel_sales","custom_vessel_name");if(p==="drivers")return f.filter(x=>x!=="cell_number");return [...new Set(f)]}
const singleton=(v:unknown[])=>{const a=[...new Set(v.map(s).filter(Boolean))];return a.length===1?a[0]:null};
function map(p:Part,d:Doc){
 const company=s(d.company);
 if(p==="orders")return {...mapSalesOrder(d),company,diesel_sale:Number(d.custom_diesel_sales??0)===1,vessel_name:s(d.custom_vessel_name)};
 if(p==="notes"){const items=Array.isArray(d.items)?d.items as Doc[]:null;const base=mapDeliveryNote(d);return {...base,company,so_name:base.so_name??(items?singleton(items.map(i=>i.against_sales_order)):null),plate:base.plate??(items?singleton(items.map(i=>i.custom_vehicle)):null),
 ...(items?{note_items:items.map((i,idx)=>({idx:Number(i.idx??idx+1),source_item_id:s(i.name),against_sales_order:s(i.against_sales_order),so_detail:s(i.so_detail),item_code:s(i.item_code),qty:num(i.qty),uom:s(i.uom),plate:s(i.custom_vehicle),trailer:s(i.custom_trailer),driver_id:s(i.custom_driver),route:s(i.custom_route)}))}:{})}}
 if(p==="trips"){const items=Array.isArray(d.delivery_stops)?d.delivery_stops as Doc[]:null;const base=mapDeliveryTrip(d);return {...base,company,dn_name:base.dn_name??(items?singleton(items.map(i=>i.delivery_note)):null),...(items?{delivery_stops:items.map((i,idx)=>({idx:Number(i.idx??idx+1),source_stop_id:s(i.name),delivery_note:s(i.delivery_note),customer:s(i.customer),customer_address:s(i.customer_address),estimated_arrival:ethosTime(i.estimated_arrival),visited:i.visited==null?null:Number(i.visited)===1,lat:num(i.lat),lon:num(i.lng)}))}:{})}}
 if(p==="invoices")return {...mapSalesInvoice(d),company};if(p==="customers")return mapCustomer(d);return mapDriver({...d,cell_number:null});
}
async function ingest(p:Part,docs:Doc[],state:Record<string,string>={},mode="changed"){
 const r=await db().rpc(resultType(p),{p:{[p]:docs.map(d=>map(p,d)),state,run:{mode}}});
 if(r.error)throw Error("INGEST_"+String(r.error.code||"ERROR"));return r.data;
}
function local(days:number){return new Date(Date.now()+3*3600e3-days*86400e3).toISOString().slice(0,19).replace("T"," ")}
Deno.serve(async(req:Request)=>{if(req.method!=="POST")return out({ok:false,error:"Method not allowed"},405);if(!(await allowed(req)))return out({ok:false,error:"Not allowed"},403);
 if(!env("ETHOS_URL")||!env("ETHOS_API_KEY")||!env("ETHOS_API_SECRET"))return out({ok:false,error:"Unconfigured ERP secrets"},503);
 const b=await req.json().catch(()=>({})),part=b.part as Part,mode=String(b.mode??"changed");if(!Object.hasOwn(parts,part)||!["backfill","changed","detail"].includes(mode))return out({ok:false,error:"Invalid part/mode"},400);
 try{
 const {data:scope,error:scopeError}=await db().from("ct_erp_companies").select("company").eq("enabled",true);if(scopeError)throw Error("SCOPE_READ_ERROR");
 const companies=(scope??[]).map((r:any)=>r.company);if(transaction(part)&&companies.length===0)throw Error("NO_APPROVED_COMPANIES");
 const path="/api/resource/"+encodeURIComponent(parts[part]);
 if(mode==="detail"){
  if(!transaction(part))return out({ok:false,error:"Details require transaction"},400);
  const {data:rows,error}=await db().rpc("ct_erp_pending_details",{p_part:part,p_limit:Math.min(60,Math.max(1,Number(b.limit)||40))});if(error)throw Error("DETAIL_QUEUE_ERROR");
  let success=0,failed=0;const candidates=rows??[];
  for(let start=0;start<candidates.length;start+=6){const group=candidates.slice(start,start+6);
   const results=await Promise.allSettled(group.map(async(row:any)=>{const doc=await get(path+"/"+encodeURIComponent(row.name));if(!doc||doc.name!==row.name||doc.company!==row.company||!companies.includes(doc.company))throw Error("SCOPE_OR_ID_MISMATCH");return doc}));
   const docs:Doc[]=[];for(let i=0;i<results.length;i++){const r=results[i];if(r.status==="fulfilled")docs.push(r.value);else{failed++;await db().rpc("ct_erp_record_detail_failure",{p_part:part,p_name:group[i].name,p_error_code:String(r.reason?.message||"DETAIL_FETCH_ERROR").slice(0,80)})}}
   if(docs.length){await ingest(part,docs,{},"detail:"+part);success+=docs.length;}
  }return out({ok:true,mode,part,queued:candidates.length,success,failed});
 }
 let offset=mode==="backfill"?Math.max(0,Math.floor(Number(b.offset)||0)):0,processed=0;
 const page=Math.min(500,Math.max(25,Math.floor(Number(b.limit)||500))),pages=Math.min(12,Math.max(1,Math.floor(Number(b.pages)||8)));
 const filters:any[][]=transaction(part)?[["company","in",companies]]:[];
 if(mode==="backfill"&&Number(b.days)>0)filters.push([part==="notes"||part==="invoices"?"posting_date":"creation",">=",local(Math.min(730,Number(b.days))).slice(0,10)]);
 let maxModified:string|null=null,done=false;
 if(mode==="changed"){const {data:st,error}=await db().from("ethos_sync_state").select("last_modified").eq("doctype",parts[part]).maybeSingle();if(error)throw Error("WATERMARK_READ_ERROR");filters.push(["modified",">=",st?.last_modified??local(2)])}
 for(let i=0;i<pages;i++){
  const docs=await get(path,{fields:fields(part),filters,order_by:mode==="changed"?"modified asc, name asc":"name asc",limit_start:offset,limit_page_length:page});
  if(!Array.isArray(docs))throw Error("INVALID_ERP_LIST");if(transaction(part)&&docs.some(d=>!companies.includes(d.company)))throw Error("ERP_SCOPE_MISMATCH");
  for(const d of docs)if(typeof d.modified==="string"&&(!maxModified||d.modified>maxModified))maxModified=d.modified;
  for(let j=0;j<docs.length;j+=200)await ingest(part,docs.slice(j,j+200),{},"headers:"+part);
  offset+=docs.length;processed+=docs.length;if(docs.length<page){done=true;break}
 }
 if(mode==="changed"&&maxModified){if(!done)throw Error("CHANGE_BATCH_LIMIT_REACHED");await ingest(part,[],{[parts[part]]:maxModified},"watermark:"+part)}
 return out({ok:true,mode,part,processed,nextOffset:offset,done,watermark:mode==="changed"&&done?maxModified:null});
 }catch(e){const error=String(e instanceof Error?e.message:"SYNC_ERROR").replace(/[^A-Za-z0-9_:\- ]/g,"").slice(0,120);
 await db().rpc("ethos_log_failure",{p_mode:mode+":"+part,p_error:error});return out({ok:false,mode,part,error},502)}
});
