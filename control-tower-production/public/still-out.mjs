import {SHIFTS,HANDOVER_STATES,NO_FILE,PENDING_FILE,partyKey,newLine,matchingFiles} from './dispatch-model.mjs';
/** Trucks still on earlier work when planning this date and slot. auto: the system carries them to the next report by itself. */
// Loading shunts are still working until released.
export function stillOut(data,slot){
 // A backdated plan must show work carried into the selected operating day.
 const incoming=new Map((data.handover?.carry||[]).filter(h=>h.target_shift==='1st').map(h=>[h.truck_id,h]));
 const shunt=id=>!!data.types?.find(t=>t.id===id)?.is_shunting,shifts=!!data.bases?.find(b=>b.id===data.base)?.has_shifts,out=new Map();
 for(const work of data.continuity?.open_work||[]){
  const h=incoming.get(work.truck_id);
  const w=h&&data.date<data.today?{...work,state:h.state}:work;
  const shunting=shunt(w.plan?.job_type_id);if(w.state==='available'&&!w.on_road)continue;
  out.set(w.truck_id,{...w,shunting,on_road:!!w.on_road||w.state==='on_road',auto:!!w.on_road||shifts&&!!w.state&&w.state!=='available',label:w.on_road&&w.state==='standby'?'Standby · journey open':w.on_road?'On the road':w.state?HANDOVER_STATES[w.state]:'Not finished'});
 }
 // Same day, earlier shift.
 const at=SHIFTS.indexOf(slot),plate=id=>data.trucks.find(t=>t.id===id)?.plate||'';
 if(shifts&&at>0){
  const last=new Map();
  for(const h of data.handover?.current||[])if(SHIFTS.indexOf(h.shift)<at&&!(SHIFTS.indexOf(last.get(h.truck_id)?.shift)>SHIFTS.indexOf(h.shift)))last.set(h.truck_id,h);
  for(const h of last.values())if(h.state&&h.state!=='available'){const l=data.lines.find(x=>x.id===h.allocation_truck_id),j=data.jobs.find(x=>x.id===l?.job_id),shunting=shunt(j?.job_type_id);
   out.set(h.truck_id,{truck_id:h.truck_id,plate:plate(h.truck_id),since:data.date+' · '+h.shift,customer:j?.ethos_customer_name,consignee:j?.ethos_consignee,job_file:l?.job_file,shunting,auto:true,on_road:h.state==='on_road',label:HANDOVER_STATES[h.state]})}
  for(const r of data.road||[])if(r.started_date===data.date&&SHIFTS.indexOf(r.started_shift)<at&&!out.has(r.truck_id))out.set(r.truck_id,{truck_id:r.truck_id,plate:r.plate,since:r.started_date+' · '+r.started_shift,customer:r.client,auto:true,on_road:true,label:'On the road'});
 }
 return [...out.values()].sort((a,b)=>Number(b.auto)-Number(a.auto)||a.plate.localeCompare(b.plate));
}
/** Put one unfinished truck on the plan, with the job it already has. Trucks of the same old job share one job. */
export function continueJob(groups,w,data,statusId=''){
 const p=w.plan||{},file=w.job_file?matchingFiles({ethos_customer:p.ethos_customer||'',ethos_consignee:partyKey(w.consignee)},data.files||[]).some(f=>f.name===w.job_file)?w.job_file:'':p.file_state==='none_yet'?NO_FILE:p.file_state==='not_sure'?PENDING_FILE:'';
 const line={...newLine(),truck_id:w.truck_id,driver_id:p.driver_id||'',trailer_id:p.trailer_id||'',file,continues:w.line_id};
 let j=p.id&&groups.find(g=>g.continuesJob===p.id);
 if(!j){j={key:line.key+'-job',job_type_id:p.job_type_id||'',client_id:'',ethos_customer:p.ethos_customer||'',ethos_consignee:partyKey(w.consignee),cargo_type_id:p.cargo_type_id||'',from_place_id:p.from_place_id||'',to_place_id:p.to_place_id||'',status_id:statusId,vessel:p.vessel||'',note:'',file,trucks:[],continuesJob:p.id};groups.push(j)}
 if(!groups.some(g=>g.trucks.some(t=>t.truck_id===w.truck_id)))j.trucks.push(line);
 return j;
}
/** A copied plan leaves out trucks that are still on the road, and links unfinished ones to the job they already have. */
export function tidyCopy(copied,out){
 const left=[],by=new Map(out.map(w=>[w.truck_id,w]));
 for(const j of copied)j.trucks=j.trucks.filter(t=>{const w=by.get(t.truck_id);if(!w)return true;if(w.on_road&&!w.shunting){left.push(w.plate);return false}if(w.line_id&&!w.on_road)t.continues=w.line_id;return true});
 return {groups:copied.filter(j=>j.trucks.length),left:[...new Set(left)]};
}
