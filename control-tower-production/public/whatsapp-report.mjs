// Reads the shift reports the teams already post on WhatsApp. It only proposes lines:
// staff review every truck before anything is saved, and unreadable text is shown, never guessed.
const PLATE=/\b([A-Z]{3})\s*(\d{3})\s*([A-Z])(?![A-Z0-9])/i;
const plateKey=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
const clean=t=>String(t||'').replace(/[\u200e\u200f\u202a-\u202e\ufeff]/g,'').replace(/\r/g,'')
 .replace(/<[^>]*(?:omitted|edited)[^>]*>|\b(?:image|video|audio|document|sticker) omitted/gi,'')
 .replace(/^\[?\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]m)?\]?\s*(?:-\s*)?[^:\n]{1,60}:\s?/gim,'\n\u0001');
const shiftOf=l=>/\b(?:1st|first)\s*shift/i.test(l)?'1st':/\b(?:2nd|second)\s*shift/i.test(l)?'2nd':/\b(?:3rd|third|night)\s*shift/i.test(l)?'3rd':'';
function dateOf(l){const m=l.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{4}|\d{2})\b/i);if(!m)return '';
 const y=m[3].length===2?'20'+m[3]:m[3],d=y+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0');return Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d?d:''}
const total=(l,re)=>{const m=l.match(re);return m?(/nil|none/i.test(m[1])?0:Number(m[1])):null};
function amounts(rest){
 const n=re=>{const m=rest.match(re);return m?Number(m[1]):null};
 if(/\bnil\b/i.test(rest))return {nil:true,trips:0,units:null,unit_type:''};
 const trips=n(/(\d{1,2})\s*(?:trips?|loads?|tr\b)/i);
 const containers=n(/(\d{1,2})\s*(?:c\b|cont\w*|x\s*(?:20|40)\s*(?:ft|'))/i),coils=n(/(\d{1,3})\s*coils?/i),bags=n(/(\d{1,5})\s*bags?/i);
 const unit_type=containers!=null?'containers':coils!=null?'coils':bags!=null?'bags':'';
 const plain=trips==null&&!unit_type?n(/^\W*(\d{1,2})\W*$/):null;
 return {nil:trips===0||plain===0,trips:trips??plain,units:containers??coils??bags,unit_type};
}
function matchTruck(raw,trucks){
 const k=plateKey(raw),exact=trucks.find(t=>plateKey(t.plate)===k);if(exact)return {truck_id:exact.id,suggest:''};
 const near=trucks.filter(t=>{const p=plateKey(t.plate);return p.length===k.length&&[...p].filter((c,i)=>c!==k[i]).length===1});
 return {truck_id:'',suggest:near.length===1?near[0].id:''};
}
export function platesIn(text,trucks){
 const found=[],unknown=[];
 for(const m of clean(text).matchAll(new RegExp(PLATE.source,'gi'))){const r=matchTruck(m[0],trucks);if(r.truck_id){if(!found.includes(r.truck_id))found.push(r.truck_id)}else if(!unknown.includes(plateKey(m[0])))unknown.push(plateKey(m[0]))}
 return {found,unknown};
}
export function readReports(text,trucks){
 const reports=[];let r=null;
 const open=()=>{r={kind:'report',date:'',shift:'',title:[],totalTrips:null,totalTrucks:null,totalContainers:null,rows:[],unread:[]};reports.push(r)};
 for(const raw of clean(text).split('\n')){
  const fresh=raw.includes('\u0001'),line=raw.replace(/\u0001/g,'').replace(/[*_~]/g,' ').replace(/\s+/g,' ').trim();
  const date=dateOf(line);
  if(!r||fresh||date&&r.rows.length)open();
  if(!line)continue;
  const plate=line.match(PLATE),shift=shiftOf(line);
  if(/allocation/i.test(line)&&!plate)r.kind='allocation';
  if(date&&!r.date)r.date=date;if(shift&&!r.shift)r.shift=shift;
  const t=total(line,/total\s*trips?\s*[=:\-.\s]*(\d+|nil|none)/i),k=total(line,/total\s*trucks?\s*[=:\-.\s]*(\d+)/i),c=total(line,/(?:t\.?|total)\s*containers?\s*[=:\-.\s]*(\d+)/i);
  if(t!=null)r.totalTrips=t;if(k!=null)r.totalTrucks=k;if(c!=null)r.totalContainers=c;
  if(t!=null||k!=null||c!=null)continue;
  if(plate){
   const rest=line.slice(plate.index+plate[0].length).replace(/^[\s.=:×x*+\-–—]+/i,'').trim();
   r.rows.push({plate:plateKey(plate[0]),...matchTruck(plate[0],trucks),...amounts(rest),note:/^(?:\d+\s*(?:trips?|c|loads?|coils?|bags?)?|nil)?\W*$/i.test(rest)?'':rest});
  }else if(date||shift){
   const extra=line.replace(/\b(?:1st|2nd|3rd|first|second|third|night)\s*shift\b/i,'').replace(/\bdate\b|\breports?\b|\d{1,2}(?:st|nd|rd|th)?\s*[\/.\-]\s*\d{1,2}\s*[\/.\-]\s*\d{2,4}/gi,'').replace(/[()\s]+/g,' ').trim();
   if(extra)r.title.push(extra);
  }else if(r.rows.length)r.unread.push(line);else r.title.push(line);
 }
 for(const x of reports){
  x.title=x.title.join(' · ').slice(0,160);
  // "Total trips = nil" answers for every listed truck; a container report without trips counts loads as containers.
  for(const row of x.rows){if(x.totalTrips===0&&row.trips==null)Object.assign(row,{nil:true,trips:0});if(row.trips==null&&row.unit_type==='containers')row.trips=row.units}
  x.readTrips=x.rows.reduce((s,w)=>s+(w.trips||0),0);x.missing=x.rows.filter(w=>w.trips==null).length;
  const want=x.totalTrips??x.totalContainers;
  x.agrees=want==null?null:want===x.readTrips&&!x.missing;
 }
 return reports.filter(x=>x.rows.length);
}
