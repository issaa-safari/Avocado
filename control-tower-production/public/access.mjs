// Pages, roles and who sees what. The database applies the same rules (ct_17_page_access).
export const PAGES=[
 {id:'today',group:'Daily work',label:'Today',levels:['see']},
 {id:'allocation',group:'Daily work',label:'Truck allocation',levels:['','see','work']},
 {id:'shift',group:'Daily work',label:'Shift closing',levels:['','see','work'],work:'Can report and close shifts'},
 {id:'unfinished',group:'Daily work',label:'Unfinished work',levels:['','see']},
 {id:'map',group:'Trucks now',label:'Live map',levels:['','see']},
 {id:'delays',group:'Trucks now',label:'Customer delays',levels:['','see']},
 {id:'jobs',group:'Trucks now',label:'Jobs and trips',levels:['','see','work'],see:'Jobs and GPS trips',work:'Also Ethos notes, all dates'},
 {id:'alerts',group:'Trucks now',label:'Alerts',levels:['','see','work'],work:'Manage tracking cases and visits'},
 {id:'daily',group:'Reports',label:'Daily report',levels:['','see','work'],work:'Can sign, and reopen shifts'},
 {id:'reports',group:'Reports',label:'Other reports',levels:['','see']},
 {id:'registers',group:'Records',label:'Trucks and drivers',levels:['','see']},
 {id:'staff',group:'Records',label:'Staff and access',levels:['','work'],work:'Can manage staff'},
];
export const levelName=(p,l)=>!l?'Hidden':p[l]||(l==='work'?'Can work':'Can see');
const levels=text=>Object.fromEntries(PAGES.map((p,i)=>[p.id,{s:'see',w:'work'}[text[i]]||'']));
// One letter per page, in the order above: s see, w work, - hidden.
export const ROLES={
 dispatcher:{label:'Dispatcher',hint:'Plans trucks, reports and closes shifts',levels:levels('swwss-s-sss-')},
 clerk:{label:'Shift clerk',hint:'Reports trips and closes shifts',levels:levels('s-ws----sss-')},
 supervisor:{label:'Supervisor',hint:'All daily work and tracking, signs the daily report',anyDate:true,levels:levels('swwssswwwss-')},
 tracking:{label:'Tracking team',hint:'Live trucks, delay visits and case handovers',levels:levels('s--ssswwsss-')},
 management:{label:'Management',hint:'Sees everything, changes nothing',levels:levels('sssssswssss-')},
 admin:{label:'Administrator',hint:'Everything, including staff',anyDate:true,levels:levels('swwssswwwssw')},
};
/** What a person can do on each page: '', 'see' or 'work'. */
export function levelsOf(permissions=[],pages=null){
 const p=new Set(permissions),any=(...x)=>x.some(y=>p.has(y)),can={
  today:'see',allocation:any('allocation.edit')?'work':any('allocation.view')?'see':'',shift:any('shift.enter','shift.close')?'work':'see',unfinished:'see',map:'see',delays:'see',
  jobs:any('dashboard')?'work':'see',alerts:any('job_control','shift.reopen','users')?'work':'see',daily:any('shift.reopen')?'work':any('reports','dashboard','history','users')?'see':'',reports:any('reports','dashboard','history','users')?'see':'',registers:'see',staff:any('users')?'work':''};
 const usual={shift:any('shift.enter','shift.close','shift.reopen','allocation.view'),map:any('dashboard','allocation.view'),jobs:any('dashboard','allocation.view'),delays:any('dashboard'),alerts:any('dashboard'),daily:any('reports','dashboard','history','users')};
 return Object.fromEntries(PAGES.map(({id})=>[id,id==='today'||id==='staff'||(pages?pages.includes(id):usual[id]??true)?can[id]:'']));
}
/** Permissions and visible pages for a set of page choices. */
export function permissionsFor(l,anyDate=false){
 const out=[];
 if(l.allocation)out.push('allocation.view');if(l.allocation==='work')out.push('allocation.edit');
 if(l.shift==='work')out.push('shift.enter','shift.close');if(l.daily==='work')out.push('shift.reopen');
 if(l.daily||l.reports)out.push('reports');if(l.jobs==='work')out.push('dashboard','history');
 if(l.alerts==='work')out.push('job_control');if(l.staff)out.push('users','master_data');if(anyDate)out.push('any_date');
 return {permissions:[...new Set(out)].sort(),pages:PAGES.filter(p=>l[p.id]).map(p=>p.id)};
}
export const roleFor=(l,anyDate)=>Object.keys(ROLES).find(k=>!!ROLES[k].anyDate===!!anyDate&&PAGES.every(p=>ROLES[k].levels[p.id]===(l[p.id]||'')))||'';
export const TRACKING=['map','delays','jobs','alerts'];
// Links and bookmarks from the two earlier sites.
export const OLD_PAGES={overview:'today',fleet:'map',trips:'jobs',evidence:'jobs',customers:'delays',events:'delays',exceptions:'alerts',trucks:'registers',drivers:'registers',dataquality:'registers',integrations:'today'};
