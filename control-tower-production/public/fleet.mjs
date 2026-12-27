export const reasons={
 yard:'In Yard / Available',breakdown:'Breakdown',accident:'Accident',service:'Maintenance / Service',
 driver:'No Driver',job:'No Job Available',parts:'Awaiting Parts',tyre:'Tyre Issues',
 compliance:'Registration / Compliance',offroad:'Off Road',other:'Other'
};
export const blocked=reason=>!!reason&&!['yard','job'].includes(reason);

// A truck can occur on multiple shifts and in the prior handover. Count its ID once.
export function reconcile(roster,groups,earlier,trucks){
 const assigned=new Set([...groups.flatMap(j=>j.trucks.map(t=>t.truck_id)),...earlier.map(w=>w.truck_id)].filter(Boolean));
 const byId=new Map(roster.map(t=>[t.id,t]));
 for(const t of trucks)if(assigned.has(t.id)&&!byId.has(t.id))byId.set(t.id,t);
 const free=[],counts={Total:byId.size,Allocated:0,Available:0,Unavailable:0,'Reason pending':0};
 for(const t of byId.values()){
  if(assigned.has(t.id)||t.carry){counts.Allocated++;continue}
  const state=!t.reason?'Reason pending':blocked(t.reason)?'Unavailable':'Available';
  counts[state]++;free.push({...t,state});
 }
 return {free,counts};
}
