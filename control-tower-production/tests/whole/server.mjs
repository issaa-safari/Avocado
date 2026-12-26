// The whole Control Tower on this machine: real pages, real Worker code, real migrations and access rules on a local Postgres.
// Only Supabase's own web layer is stood in for: sign-in, table reads and function calls. Nothing here can reach a live system.
import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,extname} from 'node:path';
import pg from 'pg';
import {buildDatabase} from '../db/build.mjs';
import {dispatchWorkspace} from '../../dispatch.mjs';
import {buildSnapshot} from '../../snapshot.mjs';
import worker from '../../worker.mjs';
import {staffAccounts} from '../../functions/staff-accounts/handler.mjs';
// The browser believes it is on the live address, but every request is answered here and its network is cut off (kit.mjs).
export const ORIGIN='https://control.autotrucks.co.ke',DATA='https://fsdecqszibvqgmkvwgai.supabase.co';
const PUBLIC=fileURLToPath(new URL('../../public/',import.meta.url)),SERVICE='service-key-for-this-test-only',TYPES={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2'};
const reply=(body,status=200)=>new Response(status===204?null:typeof body==='string'?body:JSON.stringify(body),{status,headers:{'Content-Type':'application/json','access-control-allow-origin':'*','access-control-allow-headers':'*'}});
export async function startSystem(name='control_tower_whole'){
 const owner=await buildDatabase(name);
 // Supabase gives its own service role every table right.
 await owner.query('grant all on all tables in schema public to service_role');
 const address=new URL(process.env.TEST_DATABASE_URL);address.pathname='/'+name;
 const pool=new pg.Pool({connectionString:address.href,max:12}),passwords=new Map(),failures=[];
 pool.on('error',()=>{});
 const token=id=>'test-token.'+id+'.aaaaaaaa',userOf=h=>(h.get('authorization')||'').match(/^Bearer test-token\.([0-9a-f-]{36})\./)?.[1]||null;
 // One request is one transaction, as the signed-in person, exactly as the API does it.
 async function asPerson(who,work){
  const c=await pool.connect();
  try{
   await c.query('begin');
   if(who==='service')await c.query('set local role service_role');
   else{await c.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify(who?{sub:who,role:'authenticated'}:{role:'anon'})]);await c.query('set local role '+(who?'authenticated':'anon'))}
   await c.query("set local statement_timeout='8s'");
   const out=await work(c);await c.query('commit');return out;
  }catch(e){await c.query('rollback').catch(()=>{});throw e}finally{c.release()}
 }
 const id=s=>{if(!/^[a-z_][a-z0-9_]*$/.test(s))throw Error('Bad name '+s);return '"'+s+'"'};
 function filter(col,text,args){
  let m=text.match(/^(not\.)?(eq|neq|gt|gte|lt|lte|is|in)\.([\s\S]*)$/);if(!m)throw Error('Unknown filter '+text);
  const [,not,op,v]=m;let sql;
  if(op==='is')sql=id(col)+' is '+({null:'null',true:'true',false:'false'})[v];
  else if(op==='in'){const list=[...v.slice(1,-1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map(x=>x[1]??x[2]);args.push(list);sql=id(col)+'::text=any($'+args.length+'::text[])'}
  else{args.push(v);sql=id(col)+({eq:'=',neq:'<>',gt:'>',gte:'>=',lt:'<',lte:'<='})[op]+'$'+args.length}
  return not?'not('+sql+')':sql;
 }
 async function rest(url,init,headers){
  const who=headers.get('apikey')===SERVICE?'service':userOf(headers),path=url.pathname.replace('/rest/v1/',''),method=init.method||'GET';
  try{
   if(path.startsWith('rpc/')){
    const fn=path.slice(4),given=method==='GET'?Object.fromEntries(url.searchParams):JSON.parse(init.body||'{}');
    return await asPerson(who,async c=>{
     const {rows}=await c.query("select p.oid,p.proretset,p.proargnames,p.prorettype::regtype::text ret,(select array_agg(format_type(t,null) order by n) from unnest(p.proargtypes) with ordinality u(t,n)) types from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=$1",[fn]);
     const f=rows.find(r=>Object.keys(given).every(k=>(r.proargnames||[]).includes(k)));if(!f)return reply({code:'PGRST202',message:'Could not find the function public.'+fn+' with these inputs'},404);
     const args=[],named=Object.entries(given).map(([k,v])=>{const t=f.types[f.proargnames.indexOf(k)];args.push(v===null?null:/^jsonb?$/.test(t)?JSON.stringify(v):v);return id(k)+'=>$'+args.length+'::'+t});
     const call='public.'+id(fn)+'('+named.join(',')+')';
     if(f.ret==='void'){await c.query('select '+call,args);return reply('',204)}
     const q=f.proretset?"select coalesce(jsonb_agg(to_jsonb(x)),'[]')::text v from "+call+' x':'select to_jsonb('+call+')::text v';
     return reply((await c.query(q,args)).rows[0].v??'null');
    });
   }
   const args=[],where=[];
   for(const [k,v] of url.searchParams){
    if(['select','order','limit','offset'].includes(k))continue;
    if(k==='or'){where.push('('+[...v.slice(1,-1).matchAll(/([a-z_]+)\.((?:not\.)?[a-z]+\.[^,]*)/g)].map(m=>filter(m[1],m[2],args)).join(' or ')+')');continue}
    where.push(filter(k,v,args));
   }
   const w=where.length?' where '+where.join(' and '):'';
   if(method==='PATCH'){const set=JSON.parse(init.body);await asPerson(who,c=>c.query('update public.'+id(path)+' set '+Object.keys(set).map(k=>{args.push(set[k]);return id(k)+'=$'+args.length}).join(',')+w,args));return reply('',204)}
   if(method!=='GET')return reply({message:'Not used'},405);
   const order=(url.searchParams.get('order')||'').split(',').filter(Boolean).map(o=>{const [c,d]=o.split('.');return id(c)+(d==='desc'?' desc':' asc')}).join(',');
   const sql='select '+url.searchParams.get('select').split(',').map(id).join(',')+' from public.'+id(path)+w+(order?' order by '+order:'')+' limit '+Math.min(1000,Number(url.searchParams.get('limit')||1000))+' offset '+Number(url.searchParams.get('offset')||0);
   return await asPerson(who,async c=>reply((await c.query("select coalesce(jsonb_agg(to_jsonb(q)),'[]')::text v from ("+sql+') q',args)).rows[0].v));
  }catch(e){
   if(!e.code)throw e;
   return reply({code:e.code,message:e.message},e.code==='42501'?403:/^P0|^2|^4/.test(e.code)?400:500);
  }
 }
 async function auth(url,init,headers){
  const path=url.pathname.replace('/auth/v1/',''),body=init.body?JSON.parse(init.body):{},service=headers.get('apikey')===SERVICE;
  const session=u=>reply({access_token:token(u),refresh_token:'refresh-'+u,expires_in:3600,user:{id:u}});
  if(path==='token'){
   if(url.searchParams.get('grant_type')==='refresh_token')return session(body.refresh_token.slice(8));
   const p=passwords.get(body.email);return p&&p.password===body.password?session(p.id):reply({error_description:'Invalid login credentials'},400);
  }
  if(path==='logout')return reply('',204);
  if(path==='user'){const u=userOf(headers);if(!u)return reply({},401);if(init.method==='PUT'){const p=[...passwords.values()].find(x=>x.id===u);p.password=body.password}return reply({id:u})}
  if(path==='admin/users'&&service){if(passwords.has(body.email))return reply({},422);const u=(await owner.query('insert into auth.users(email) values($1) returning id',[body.email])).rows[0].id;passwords.set(body.email,{id:u,password:body.password});return reply({id:u})}
  if(path.startsWith('admin/users/')&&service){const p=[...passwords.values()].find(x=>x.id===path.slice(12));p.password=body.password;return reply({id:p.id})}
  return reply({message:'Unknown '+path},404);
 }
 async function data(u,init={}){
  const url=new URL(u),headers=new Headers(init.headers);if(url.origin!==DATA)throw Error('Outside request '+url.origin);
  if(init.method==='OPTIONS')return reply('',204);
  const res=url.pathname.startsWith('/rest/v1/')?await rest(url,init,headers):url.pathname.startsWith('/auth/v1/')?await auth(url,init,headers)
   :url.pathname==='/functions/v1/staff-accounts'?await staffAccounts(new Request(url,{method:init.method,headers,body:init.body}),{url:DATA,anonKey:'anon',serviceKey:SERVICE,fetcher:data}):reply({message:'Unknown address'},404);
  if(!res.ok)failures.push({path:url.pathname,status:res.status,message:await res.clone().text()});
  return res;
 }
 async function handle(url,init){
  const u=new URL(url);if(u.origin===DATA)return data(url,init);
  if(u.origin!==ORIGIN)return null;
  if(u.pathname==='/api/dispatch'||u.pathname==='/api/snapshot'){
   const res=await (u.pathname==='/api/dispatch'?dispatchWorkspace:buildSnapshot)(new Request(url,{headers:init.headers}),{fetcher:data});
   if(!res.ok)failures.push({path:u.pathname,status:res.status,message:await res.clone().text()});return res;
  }
  // Pages go through the real Worker, so its security headers apply here too.
  return worker.fetch(new Request(url,{headers:init.headers}),{ASSETS:{fetch:async r=>{
   const p=new URL(r.url).pathname,f=join(PUBLIC,p==='/'?'index.html':p.slice(1));
   return f.startsWith(PUBLIC)&&existsSync(f)?new Response(readFileSync(f),{headers:{'Content-Type':TYPES[extname(f)]||'text/plain'}}):new Response('Not found',{status:404});
  }}});
 }
 const attach=(context,outside=[])=>context.route('**/*',async route=>{
  const q=route.request();
  try{const res=await handle(q.url(),{method:q.method(),headers:await q.allHeaders(),body:q.postData()||undefined});
   if(!res){outside.push(new URL(q.url()).origin);return route.abort()}
   await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
  }catch(e){failures.push({path:q.url(),status:0,message:e.stack});await route.abort().catch(()=>{})}
 });
 const addPerson=async(email,password,name_,permissions,pages,bases,extra={})=>{
  const u=(await owner.query('insert into auth.users(email) values($1) returning id',[email])).rows[0].id;passwords.set(email,{id:u,password});
  await owner.query("insert into public.profiles(id,full_name,email,role,base_id,permissions,bases) values($1,$2,$3,'dispatcher',$4,$5,$6) on conflict(id) do nothing",[u,name_,email,bases[0]||null,permissions,bases]);
  await owner.query('update public.profiles set full_name=$2,email=$3,permissions=$4,pages=$5,bases=$6,all_bases=$7,active=true,must_change_password=$8 where id=$1',[u,name_,email,permissions,pages,bases,!!extra.all,!!extra.temp]);return u;
 };
 return {db:owner,attach,failures,passwords,addPerson,asPerson,stop:async()=>{await pool.end();await owner.end()}};
}
