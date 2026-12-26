// The backup file: one line per part of a table, exactly as the database wrote it, then a closing line.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mb=b=>b<1048576?Math.max(1,Math.round(b/1024))+' KB':(b/1048576).toFixed(1).replace(/\.0$/,'')+' MB';
const day=t=>new Date(t).toLocaleDateString('en-GB',{timeZone:'Africa/Nairobi',day:'numeric',month:'short',year:'numeric'});
/** call(name,args). Rows arrive as text and are written as they came, so the browser never re-writes a number. */
export async function collect(source,call,progress=()=>{}){
 const first=await call('ct_backup_start',{p_source:source}),total=first.tables.length+first.big.length;let rows=0;
 if(!total)throw Error('Nothing to save was found.');
 const lines=[JSON.stringify({backup:'control-tower',version:1,source,made:new Date().toISOString(),tables:total})],add=(t,p)=>{lines.push('{"table":'+JSON.stringify(t)+',"rows":'+p.rows+'}');rows+=p.n};
 for(const t of first.tables)add(t.table,t);
 for(const [i,t] of first.big.entries()){
  progress(i+1,first.big.length);
  for(let after=null;;){const p=await call('ct_backup_part',{p_source:source,p_table:t,p_after:after});if(p.n||!after)add(t,p);if(p.n<1000)break;after=p.next}
 }
 lines.push(JSON.stringify({end:true,tables:total,rows}));
 return {text:lines.join('\n')+'\n',tables:total,rows};
}
export const pack=async text=>new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
export function storageHtml(s){
 if(!s)return '';
 if(s.failed)return '<section class="card storage"><h3>Storage and backup</h3><p>Could not be checked. Refresh the page to try again.</p></section>';
 const btn=(src,label,cls='')=>'<button type="button" class="'+cls+'" data-action="backup" data-id="'+esc(src)+'">'+esc(label)+'</button>';
 return '<section class="card storage"><h3>Storage and backup</h3><div class="meter" role="img" aria-label="'+s.percent+' percent used"><i class="'+(s.warn?'warn':'')+'" style="width:'+Math.min(100,Math.max(1,s.percent))+'%"></i></div><p>'+mb(s.bytes)+' of '+mb(s.limit)+' used ('+s.percent+'%).'+(s.warn?' <b>Storage is filling up. Tell your system support now.</b>':'')+'</p>'
 +'<p>'+(s.last_at?'Last backup: <b>'+day(s.last_at)+'</b> by '+esc(s.last_by)+'.':'<b>No backup file has been made yet.</b>')+(s.due?' Make one now, then once a week.':'')+'</p><div class="actions">'+btn('live','Download backup file',s.due?'primary':'')+'</div><p class="muted">Keep the file in your company Google Drive. It holds customer and staff details, so do not share it. Passwords are not in it.</p>'
 +(s.old.length?'<details><summary>Older safety copies inside the system · '+s.old.length+'</summary>'+s.old.map(o=>'<div class="oldcopy"><span><b>'+esc(o.name.replace(/^backup_(\d{4})(\d\d)(\d\d)_?(.*)$/,(_,y,m,d,w)=>day(y+'-'+m+'-'+d+'T09:00:00Z')+(w?' '+w:'')))+'</b> · '+mb(o.bytes)+(o.saved?' · saved to a file on '+day(o.saved):'')+'</span>'+btn(o.name,'Download')+'</div>').join('')+'</details>':'')+'</section>';
}
/** One line on the first page, for the administrator only, when something needs doing. */
export const storageNote=s=>!s||s.failed||!s.warn&&!s.due?'':'<div class="backupnote"><span>'+(s.warn?'<b>Storage is '+s.percent+'% full.</b> Tell your system support. ':'')+(s.due?(s.last_at?'The last backup file is from '+day(s.last_at)+'.':'No backup file has been made yet.'):'')+'</span><button type="button" data-action="open-storage">Open storage and backup</button></div>';
