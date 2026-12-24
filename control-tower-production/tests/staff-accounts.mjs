import assert from 'node:assert/strict';
import {staffAccounts,temporaryPassword} from '../functions/staff-accounts/handler.mjs';
const A='00000000-0000-4000-8000-000000000001',B='00000000-0000-4000-8000-000000000002',J='00000000-0000-4000-8000-000000000003';
async function run(body,{permissions=['users'],active=true,signedIn=true,exists=false,token='a'.repeat(30),method='POST'}={}){
 const calls=[];
 const fetcher=async(u,o={})=>{
  const url=new URL(u);calls.push({path:url.pathname,method:o.method||'GET',body:o.body&&JSON.parse(o.body),key:o.headers.apikey});
  const json=(x,status=200)=>new Response(JSON.stringify(x),{status});
  if(url.pathname==='/auth/v1/user')return signedIn?json({id:A}):json({},401);
  if(url.pathname==='/rest/v1/profiles'){if(o.method==='PATCH')return new Response(null,{status:204});const id=url.searchParams.get('id').slice(3);return json([id===A?{active,permissions}:id===J?{active:true,permissions:['job_control']}:{active:true,permissions:[]}])}
  if(url.pathname==='/auth/v1/admin/users')return exists?json({},422):json({id:B});
  if(url.pathname==='/auth/v1/admin/users/'+B||url.pathname==='/auth/v1/admin/users/'+J)return json({});
  throw Error('Unexpected '+url.pathname);
 };
 const res=await staffAccounts(new Request('https://x.test',{method,headers:token?{Authorization:'Bearer '+token}:{},...(method==='POST'?{body:JSON.stringify(body)}:{})}),{url:'https://p.test',anonKey:'anon',serviceKey:'service',fetcher});
 return {status:res.status,out:await res.json().catch(()=>null),calls,origin:res.headers.get('access-control-allow-origin')};
}
const create={action:'create',email:' New@Example.test '};
const wrote=r=>r.calls.some(c=>c.method!=='GET');
let r=await run(create);assert.equal(r.status,200);assert.equal(r.out.id,B);assert.equal(r.origin,'https://control.autotrucks.co.ke');
assert.equal(r.calls.at(-1).body.email,'new@example.test');assert.equal(r.calls.at(-1).body.password,r.out.password);assert.ok(!JSON.stringify(r.out).includes('service'));
for(const [options,status] of [[{token:''},401],[{signedIn:false},401],[{active:false},403],[{permissions:['master_data']},403],[{method:'GET'},405]]){r=await run(create,options);assert.equal(r.status,status);assert.ok(!wrote(r))}
assert.equal((await run({action:'create',email:'nope'})).status,400);
assert.equal((await run(create,{exists:true})).status,409);
r=await run({action:'reset',id:B});assert.equal(r.status,200);
assert.deepEqual(r.calls.filter(c=>c.method!=='GET').map(c=>c.method),['PATCH','PUT'],'The change-password flag is set before the new password works');
assert.equal((await run({action:'reset',id:A})).status,400);
r=await run({action:'reset',id:J});assert.equal(r.status,403);assert.ok(!wrote(r));
assert.equal((await run({action:'reset',id:J},{permissions:['users','job_control']})).status,200);
assert.equal((await run({action:'delete',id:B})).status,400);
assert.match(temporaryPassword(),/^\w{5}-\w{5}-\w{4}$/);assert.notEqual(temporaryPassword(),temporaryPassword());
console.log('Staff account service passed.');
