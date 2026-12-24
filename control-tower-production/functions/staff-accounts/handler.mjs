// Creates staff sign-ins and resets passwords for Control Tower administrators.
// The service key stays inside the function. Roles and bases are saved separately by public.ct_staff_save.
const ORIGIN='https://control.autotrucks.co.ke';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LETTERS='ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
export function temporaryPassword(random=n=>crypto.getRandomValues(new Uint8Array(n))){
 let out='';while(out.length<14)for(const b of random(32))if(b<LETTERS.length*4&&out.length<14)out+=LETTERS[b%LETTERS.length];
 return out.replace(/(.{5})(.{5})(.{4})/,'$1-$2-$3');
}
export async function staffAccounts(req,{url,anonKey,serviceKey,fetcher=fetch}){
 const headers={'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Headers':'authorization, apikey, content-type','Access-Control-Allow-Methods':'POST','Vary':'Origin'};
 const out=(body,status=200)=>new Response(JSON.stringify(body),{status,headers});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return out({error:'Method not allowed'},405);
 const call=(path,options={})=>fetcher(url+path,{...options,redirect:'error',signal:AbortSignal.timeout(15000),headers:{apikey:serviceKey,Authorization:'Bearer '+serviceKey,'Content-Type':'application/json',...options.headers}});
 const profile=async id=>{const r=await call('/rest/v1/profiles?select=active,permissions&id=eq.'+id);if(!r.ok)throw Error('profile');return (await r.json())[0]};
 try{
  const token=(req.headers.get('Authorization')||'').match(/^Bearer ([A-Za-z0-9._-]{20,8192})$/)?.[1];
  if(!token)return out({error:'Sign in first.'},401);
  const who=await fetcher(url+'/auth/v1/user',{headers:{apikey:anonKey,Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(15000)});
  const me=who.ok?await who.json():null;
  if(!UUID.test(me?.id||''))return out({error:'Session expired. Sign in again.'},401);
  const mine=await profile(me.id);
  if(!mine?.active||!mine.permissions?.includes('users'))return out({error:'Only an administrator can manage staff accounts.'},403);
  const body=await req.json().catch(()=>({})),password=temporaryPassword();
  if(body.action==='create'){
   const email=String(body.email||'').trim().toLowerCase();
   if(email.length>200||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return out({error:'Enter a valid email address.'},400);
   const r=await call('/auth/v1/admin/users',{method:'POST',body:JSON.stringify({email,password,email_confirm:true})});
   if(r.status===422)return out({error:'This email already has an account.'},409);
   const made=r.ok?await r.json():null;if(!made?.id)throw Error('create');
   return out({id:made.id,password});
  }
  if(body.action==='reset'){
   if(!UUID.test(body.id||''))return out({error:'Choose an account.'},400);
   if(body.id===me.id)return out({error:'Use Change password for your own account.'},400);
   const target=await profile(body.id);
   // Otherwise resetting a password would hand over a permission the administrator does not hold.
   if(target?.permissions?.includes('job_control')&&!mine.permissions.includes('job_control'))return out({error:'Only someone with Job control can reset this account.'},403);
   const flag=await call('/rest/v1/profiles?id=eq.'+body.id,{method:'PATCH',body:JSON.stringify({must_change_password:true})});if(!flag.ok)throw Error('flag');
   const r=await call('/auth/v1/admin/users/'+body.id,{method:'PUT',body:JSON.stringify({password})});if(!r.ok)throw Error('reset');
   return out({id:body.id,password});
  }
  return out({error:'Unknown request.'},400);
 }catch{return out({error:'The account service is unavailable. Try again.'},502)}
}
