/* Browser session authentication; snapshot calculation stays on the production Worker. */
const LIVE_GPS_STALE_MINS=15, LIVE_REFRESH_MS=120000, LIVE_ERP_STALE_MINS=45;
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
// One sign-in for tracking and dispatch: kept for this browser tab only, at most ten hours.
const LIVE_SESSION_KEY='ct-session',LIVE_SESSION_MS=10*3600000;
function liveStore(){try{return window.sessionStorage||null}catch{return null}}
function liveKeepSession(){try{liveStore()?.setItem(LIVE_SESSION_KEY,JSON.stringify(liveSession))}catch{/* storage unavailable: sign in per page */}}
function liveResume(){
 if(liveSession)return true;
 try{const s=JSON.parse(liveStore()?.getItem(LIVE_SESSION_KEY)||'null');if(s?.token&&s.refresh&&s.userId&&Date.now()-s.since<LIVE_SESSION_MS){liveSession=s;return true}}catch{/* unreadable: sign in again */}
 liveForget();return false;
}
function liveForget(){liveSession=null;liveCache.clear();try{liveStore()?.removeItem(LIVE_SESSION_KEY)}catch{/* nothing stored */}}
function liveSignOut(){
 const token=liveSession?.token;liveForget();
 if(token)fetch(LIVE_CONFIG.url+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:LIVE_CONFIG.publishableKey,Authorization:'Bearer '+token},credentials:'omit',keepalive:true}).catch(()=>{});
}
function liveEmail(v){v=v.trim().toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))throw Error('Enter your Control Tower email address.');return v}
async function liveHttp(path,options={}){
 const res=await fetch(LIVE_CONFIG.url+path,{...options,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(25000),headers:{apikey:LIVE_CONFIG.publishableKey,Accept:'application/json',...(options.headers||{})}});
 const j=await res.json().catch(()=>null);
 if(!res.ok){if(res.status===400&&path.includes('grant_type=password'))throw new LiveAuthError('Sign-in rejected. Check your Auto Trucks email and password.');if(res.status===401)throw new LiveAuthError('Your Auto Trucks session has expired or credentials were rejected. Sign in again.');if(res.status===403)throw Error('Your Auto Trucks account does not have permission for this data.');if(res.status===429)throw Error('Data service is busy. Please try again shortly.');throw Error('Data service request failed (HTTP '+res.status+').')}
 return j;
}
function liveInstallSession(j){if(!j?.access_token||!j?.refresh_token||!j?.user?.id)throw new LiveAuthError('No valid Auto Trucks session was returned.');liveSession={token:j.access_token,refresh:j.refresh_token,userId:j.user.id,expiresAt:Date.now()+Math.max(30,Number(j.expires_in)||3600)*1000,since:liveSession?.userId===j.user.id?liveSession.since:Date.now()};liveKeepSession()}
async function liveLogin(identity,password){
 const email=liveEmail(identity);
 const j=await liveHttp('/auth/v1/token?grant_type=password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
 liveInstallSession(j);liveCache.clear();
}
async function liveEnsureToken(){
 if(liveSession&&Date.now()-liveSession.since>LIVE_SESSION_MS)liveForget();
 if(!liveSession)throw new LiveAuthError('Sign in with your Control Tower account.');
 if(liveSession.expiresAt-Date.now()<90000){
  let j=await liveHttp('/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refresh_token:liveSession.refresh})});liveInstallSession(j)
 }
 return liveSession.token;
}

class LiveDispatchOnly extends Error{}
async function liveSnapshot(){
 const token=await liveEnsureToken();
 const res=await fetch('/api/snapshot',{method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(55000)});
 const payload=await res.json().catch(()=>null);
 if(res.status===403&&payload?.dispatchOnly)throw new LiveDispatchOnly(payload.error);
 if(res.status===401||res.status===403)throw new LiveAuthError(payload?.error||'Session expired or dashboard access denied.');
 if(!res.ok||!payload?.live)throw Error(payload?.error||'Snapshot unavailable. Try again shortly.');
 return payload;
}
