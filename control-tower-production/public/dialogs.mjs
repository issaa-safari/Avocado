// In-page dialogs: choices are buttons and searchable lists, never typed codes.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let serial=0;
const listOf=(f,values)=>typeof f.options==='function'?f.options(values):f.options||[];
const optionsHtml=(list,value,q='')=>list.filter(o=>!q||(o.label+' '+(o.hint||'')).toLowerCase().includes(q)).slice(0,300).map(o=>'<option value="'+esc(o.value)+'" '+(o.value===value?'selected':'')+'>'+esc(o.label+(o.hint?' · '+o.hint:''))+'</option>').join('');
function fieldHtml(f,id,values){
 const value=values[f.id]??'',label='<span>'+esc(f.label)+'</span>',a='id="'+id+'" data-f="'+esc(f.id)+'"';
 if(f.type==='choice'||f.type==='checks')return '<fieldset class="choices"><legend>'+esc(f.label)+'</legend>'+listOf(f,values).map(o=>'<label class="choice"><input type="'+(f.type==='checks'?'checkbox':'radio')+'" name="'+id+'" data-f="'+esc(f.id)+'" value="'+esc(o.value)+'" '+((f.type==='checks'?value.includes?.(o.value):value===o.value)?'checked':'')+'><span>'+esc(o.label)+(o.hint?'<small>'+esc(o.hint)+'</small>':'')+'</span></label>').join('')+'</fieldset>';
 if(f.type==='search')return '<label>'+label+'<input type="search" data-filter="'+esc(f.id)+'" placeholder="Type to search" autocomplete="off"></label><select '+a+' size="'+(f.size||6)+'" aria-label="'+esc(f.label)+'">'+optionsHtml(listOf(f,values),value)+'</select>';
 if(f.type==='textarea')return '<label>'+label+'<textarea '+a+' rows="'+(f.rows||3)+'" placeholder="'+esc(f.placeholder||'')+'">'+esc(value)+'</textarea></label>';
 return '<label>'+label+'<input '+a+' type="'+(f.type||'text')+'" value="'+esc(value)+'" placeholder="'+esc(f.placeholder||'')+'" '+(f.type==='number'?'min="0" step="'+(f.step==='any'?'any':'1')+'" inputmode="decimal" ':'')+' '+(f.autocomplete?'autocomplete="'+f.autocomplete+'"':'')+'></label>';
}
/** Resolves to the entered values, or null when cancelled. */
export function ask({title,message='',fields=[],ok='OK',cancel='Cancel',danger=false,check=null}){
 return new Promise(resolve=>{
  const d=document.createElement('dialog'),n='dlg'+(++serial),values=Object.fromEntries(fields.map(f=>[f.id,f.value??(f.type==='checks'?[]:'')]));
  d.className='ask';d.setAttribute('aria-labelledby',n);
  d.innerHTML='<form method="dialog" novalidate><h2 id="'+n+'">'+esc(title)+'</h2>'+(message?'<p>'+esc(message)+'</p>':'')+fields.map((f,i)=>'<div class="askfield" data-field="'+i+'">'+fieldHtml(f,n+i,values)+'</div>').join('')+'<p class="askerror" role="alert"></p><div class="askbuttons">'+(cancel?'<button type="button" data-cancel>'+esc(cancel)+'</button>':'')+'<button type="submit" class="'+(danger?'primary dangerfill':'primary')+'">'+esc(ok)+'</button></div></form>';
  const done=v=>{d.close();d.remove();resolve(v)};
  d.addEventListener('input',e=>{
   const id=e.target.dataset.filter;if(!id)return;
   const f=fields.find(x=>x.id===id);d.querySelector('select[data-f="'+id+'"]').innerHTML=optionsHtml(listOf(f,values),values[id],e.target.value.trim().toLowerCase());
  });
  const take=e=>{
   const id=e.target.dataset.f;if(!id)return;const f=fields.find(x=>x.id===id);
   values[id]=f.type==='checks'?[...d.querySelectorAll('input[data-f="'+id+'"]:checked')].map(x=>x.value):e.target.value;
   if(e.type!=='change')return;
   // A list that depends on another answer is rebuilt; an answer no longer offered is dropped.
   fields.forEach((g,i)=>{if(typeof g.options!=='function'||g.id===id)return;const list=g.options(values);if(!list.some(o=>o.value===values[g.id]))values[g.id]='';d.querySelector('[data-field="'+i+'"]').innerHTML=fieldHtml(g,n+i,values)});
  };
  d.addEventListener('input',take);d.addEventListener('change',take);
  d.addEventListener('cancel',e=>{e.preventDefault();if(cancel)done(null)});
  d.addEventListener('click',e=>{if(e.target.closest('[data-cancel]'))done(null)});
  d.addEventListener('dblclick',e=>{if(e.target.closest('select[size]')&&fields.length===1)d.querySelector('form').requestSubmit()});
  d.querySelector('form').addEventListener('submit',e=>{
   e.preventDefault();
   const empty=fields.find(f=>f.required&&!(f.type==='checks'?values[f.id].length:String(values[f.id]).trim()));
   const problem=empty?'Complete: '+empty.label:check?.(values);
   if(problem){d.querySelector('.askerror').textContent=problem;return}
   done(values);
  });
  document.body.append(d);d.showModal();
  (d.querySelector('input:not([type=radio]):not([type=checkbox]),textarea,select')||d.querySelector('button[type=submit]')).focus();
 });
}
export const sure=(title,message='',ok='Confirm',danger=false)=>ask({title,message,ok,danger}).then(Boolean);
/** Long lists become a button that opens a searchable dialog. The select keeps the value and its events. */
export function searchable(root){
 for(const s of root.querySelectorAll('select[data-search]')){
  const b=document.createElement('button');b.type='button';b.className='picker';b.disabled=s.disabled;
  const label=s.getAttribute('aria-label')||s.dataset.search;b.textContent=s.selectedOptions[0]?.textContent||'Choose…';b.title=b.textContent;
  b.setAttribute('aria-label',label+': '+b.textContent);b.setAttribute('aria-haspopup','dialog');s.hidden=true;s.after(b);
  b.addEventListener('click',async e=>{
   e.preventDefault();e.stopPropagation();
   const got=await ask({title:label,ok:'Choose',fields:[{id:'v',label:'Search',type:'search',value:s.value,options:[...s.options].map(o=>({value:o.value,label:o.textContent}))}]});
   if(got&&got.v!==s.value){s.value=got.v;b.textContent=s.selectedOptions[0]?.textContent||'';s.dispatchEvent(new Event('change',{bubbles:true}))}
  });
 }
}
