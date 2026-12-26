// Master data: the lists every other page chooses from. Pure text in, HTML and form fields out.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const badge=(t,c='')=>'<span class="badge '+c+'">'+esc(t)+'</span>';
const by=(list,id)=>(list||[]).find(x=>x.id===id)?.name||'—';
const o=(value,label,hint)=>({value,label,hint});
const words=v=>String(v||'').toLowerCase().match(/[a-z]{3,}|\d+/g)||[];
export const MASTER={trucks:['truck','Trucks'],drivers:['driver','Drivers'],trailers:['trailer','Trailers'],clients:['client','Clients'],routes:['place','Places (From / To)'],cargo:['cargo','Cargo'],types:['type','Job types']};
const rowsOf=(m,tab)=>m[tab==='routes'?'places':tab]||[];
const UNITS={containers:'Containers',coils:'Coils',bags:'Bags'},TYPES={flatbed:'Flatbed',coil_carrier:'Coil carrier',other:'Other'};
/** What is still empty, one line per kind, so the lists can be completed step by step. */
export function gaps(m){
 const live=t=>rowsOf(m,t).filter(x=>x.active),trucks=live('trucks');
 return [['driver','trucks','trucks have no usual driver',trucks.filter(t=>!t.usual_driver_id)],['trailer','trucks','trucks have no usual trailer',trucks.filter(t=>!t.usual_trailer_id)],['tracker','trucks','trucks have no tracker number',trucks.filter(t=>!t.wialon_unit_id)],
  ['base','trucks','trucks have no base',trucks.filter(t=>!t.base_id)],['phone','drivers','drivers have no phone number',m.edit?live('drivers').filter(d=>!d.phone):[]],['ethos','clients','clients have no Ethos name',live('clients').filter(c=>!c.ethos.length)],['gps','routes','places are not on GPS',live('routes').filter(p=>!p.sites.length)]
 ].filter(g=>g[3].length).map(([id,tab,text,rows])=>({id,tab,text,rows}));
}
export function masterHtml(m,tab,{q='',gap='',bases=[],extra=()=>'—',date=''}={}){
 const [kind,label]=MASTER[tab],all=rowsOf(m,tab),todo=gaps(m),only=todo.find(g=>g.id===gap&&g.tab===tab),s=q.trim().toLowerCase();
 const site=id=>m.sites.find(x=>x.id===id)?.name||'Unknown site',base=id=>bases.find(b=>b.id===id)?.name||'—';
 const cols={
  trucks:[['Registration',x=>x.name],['Base',x=>base(x.base_id)],['Type',x=>TYPES[x.type]||x.type],['Own or hired',x=>x.ownership==='hired'?'Hired':'Own'],['Usual driver',x=>by(m.drivers,x.usual_driver_id)],['Usual trailer',x=>by(m.trailers,x.usual_trailer_id)],['Allocated on '+date,x=>extra('truck_id',x.id)],['Tracker',x=>x.wialon_unit_id?'Yes':'No tracker']],
  drivers:[['Driver',x=>x.name],...(m.edit?[['Phone',x=>x.phone||'—']]:[]),['Base',x=>base(x.base_id)],['Usual truck',x=>m.trucks.filter(t=>t.usual_driver_id===x.id).map(t=>t.name).join(', ')||'—'],['Allocated on '+date,x=>extra('driver_id',x.id)]],
  trailers:[['Trailer',x=>x.name],['Usual truck',x=>m.trucks.filter(t=>t.usual_trailer_id===x.id).map(t=>t.name).join(', ')||'—']],
  clients:[['Client',x=>x.name],['Name in Ethos',x=>x.ethos.map(e=>e.name).join(', ')||'—'],['Usual free hours',x=>Number(x.free_hours)]],
  routes:[['Place',x=>x.name],['GPS',x=>x.sites.length?'📍 On GPS':'Not on GPS'],['Wialon place',x=>x.sites.map(site).join(', ')||'—']],
  cargo:[['Cargo',x=>x.name],['Counted in',x=>UNITS[x.unit]||'—']],types:[['Job type',x=>x.name],['Shunting',x=>x.shunting?'Yes':'No']]}[tab];
 const rows=(only?only.rows:all).filter(x=>!s||cols.some(c=>String(c[1](x)).toLowerCase().includes(s))).sort((a,b)=>b.active-a.active||a.name.localeCompare(b.name));
 return (m.edit&&todo.length?'<details class="card todo-list" '+(gap?'open':'')+'><summary><b>To complete</b> '+badge(todo.length+(todo.length===1?' list':' lists'),'warn')+'</summary><div class="chips">'+todo.map(g=>'<button type="button" data-action="master-gap" data-id="'+g.id+'" data-tab="'+g.tab+'" aria-pressed="'+(g===only)+'"><b>'+g.rows.length+'</b> '+esc(g.rows.length===1?g.text.replace(/^(\w+)s (have|are)/,(_,w,v)=>w+' '+(v==='have'?'has':'is')):g.text)+'</button>').join('')+'</div><p class="muted">Towns such as Nairobi or Kampala can stay without GPS.</p></details>':'')
 +'<div class="toolbar"><input class="register-search" id="registerSearch" type="search" value="'+esc(q)+'" placeholder="Search '+label.toLowerCase()+'" aria-label="Search '+label.toLowerCase()+'"><div>'+(only?'<button type="button" data-action="master-gap" data-id="">Show all</button>':'')+(m.edit?'<button type="button" class="primary" data-action="master-edit" data-tab="'+tab+'">+ Add '+(kind==='type'?'job type':kind)+'</button>':badge('View only'))+'</div></div>'
 +'<p class="muted">'+all.filter(x=>x.active).length+' active'+(all.some(x=>!x.active)?' · '+all.filter(x=>!x.active).length+' not active':'')+(only?' · showing '+only.rows.length+' to complete':'')+'</p>'
 +(rows.length?'<div class="tablewrap"><table><thead><tr>'+[...cols.map(c=>c[0]),'Status',...(m.edit?['']:[])].map(c=>'<th>'+esc(c)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(x=>'<tr>'+cols.map(c=>'<td>'+esc(c[1](x))+'</td>').join('')+'<td>'+badge(x.active?'Active':'Not active',x.active?'good':'')+'</td>'+(m.edit?'<td><button type="button" data-action="master-edit" data-tab="'+tab+'" data-id="'+esc(x.id)+'" aria-label="Edit '+esc(x.name)+'">Edit</button></td>':'')+'</tr>').join('')+'</tbody></table></div>':'<div class="empty">Nothing found.</div>');
}
/** The edit window for one record. */
export function masterForm(m,tab,id,bases=[]){
 const kind=MASTER[tab][0],x=rowsOf(m,tab).find(r=>r.id===id)||null,v=x||{};
 const f=(id,label,type='text',more={})=>({id,label,type,...more}),pick=(id,label,list,none)=>f(id,label,'search',{value:v[id]||'',options:[o('',none),...list]});
 const live=(list,keep)=>list.filter(r=>r.active||r.id===keep),usedBy=(field,r)=>m.trucks.find(t=>t.active&&t[field]===r.id&&t.id!==id)?.name;
 const base=f('base_id','Base','choice',{value:v.base_id||'',required:kind==='truck',options:[...(kind==='driver'?[o('','Any base')]:[]),...bases.map(b=>o(b.id,b.name))]});
 const near=s=>words(v.name).filter(w=>words(s.name).includes(w)).length;
 const fields={
  truck:()=>[f('name','Registration','text',{value:v.name,required:true}),base,pick('usual_driver_id','Usual driver',live(m.drivers,v.usual_driver_id).map(d=>o(d.id,d.name,usedBy('usual_driver_id',d)&&'on '+usedBy('usual_driver_id',d))),'No usual driver'),pick('usual_trailer_id','Usual trailer',live(m.trailers,v.usual_trailer_id).map(d=>o(d.id,d.name,usedBy('usual_trailer_id',d)&&'on '+usedBy('usual_trailer_id',d))),'No usual trailer'),
   f('wialon_unit_id','Tracker number in Wialon (empty = no tracker)','text',{value:v.wialon_unit_id||''}),f('type','Type','choice',{value:v.type||'other',options:Object.entries(TYPES).map(t=>o(...t))}),f('ownership','Own or hired','choice',{value:v.ownership||'own',options:[o('own','Own'),o('hired','Hired')]})],
  driver:()=>[f('name','Full name','text',{value:v.name,required:true}),f('phone','Phone number','text',{value:v.phone||''}),base],
  trailer:()=>[f('name','Registration','text',{value:v.name,required:true})],
  client:()=>[f('name','Client name','text',{value:v.name,required:true}),f('free_hours','Usual free hours at this client','number',{value:String(Number(v.free_hours??3)),step:'any',required:true}),f('ethos','Name in Ethos (tick every spelling)','checks',{value:(v.ethos||[]).map(e=>e.id),options:[...(v.ethos||[]),...(m.ethos_names||[])].map(e=>o(e.id,e.name))})],
  place:()=>[f('name','Place name','text',{value:v.name,required:true}),f('sites','Which Wialon place is it? Tick one or more. Leave a town empty.','checks',{value:v.sites||[],options:[...m.sites].sort((a,b)=>(v.sites||[]).includes(b.id)-(v.sites||[]).includes(a.id)||near(b)-near(a)||a.name.localeCompare(b.name)).map(s=>o(s.id,s.name,near(s)?'Similar name':''))})],
  cargo:()=>[f('name','Cargo name','text',{value:v.name,required:true}),f('unit','Counted in','choice',{value:v.unit||'',options:[o('','Not set'),...Object.entries(UNITS).map(u=>o(...u))]})],
  type:()=>[f('name','Job type','text',{value:v.name,required:true}),f('shunting','Is it shunting (local work)?','choice',{value:v.shunting?'yes':'no',options:[o('no','No'),o('yes','Yes')]})]
 }[kind]();
 if(x)fields.push(f('active','Status','choice',{value:x.active?'yes':'no',options:[o('yes','Active'),o('no','Not active','Kept in old records, no longer offered')]}));
 return {title:x?'Edit '+x.name:'Add '+(kind==='type'?'job type':kind),fields,ok:'Save',message:x?'':'Check the list first, so nothing is added twice.',
  /** Values for the save, and the question still to ask when a chosen GPS site has no kind yet. */
  payload:got=>({...got,kind,id:x?.id||'',seen:x?.seen||null,active:got.active!=='no',...(kind==='type'?{shunting:got.shunting==='yes'}:{})}),
  askKind:got=>kind==='place'&&got.sites.some(s=>m.sites.find(q=>q.id===s)?.type==='other')};
}
