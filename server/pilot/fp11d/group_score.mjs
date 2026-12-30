import {traceReference} from './fcl_ref.mjs';
// Evidence lineage mass cap. A missing origin is not evidence of duplication.
// No laboratory/run grouping without demonstrated sample-root equivalence.
export function groupScore(input){
 const ref=traceReference(input), groups=new Map();
 for(const e of input.evidence.filter(e=>e.weight>0)){
  const key=typeof e.origin==='string'&&e.origin.trim()?JSON.stringify(['root',e.origin]):JSON.stringify(['unknown',e.node]);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(e);
 }
 const g=[...groups.values()].map(es=>({es,mass:Math.max(...es.map(e=>e.weight)),sum:es.reduce((s,e)=>s+e.weight,0)}));
 const total=g.reduce((s,x)=>s+x.mass,0);
 const rows=ref.rows.map(r=>{
  const m=new Set(r.matched);
  const numerator=g.reduce((s,x)=>s+x.mass*x.es.reduce((v,e)=>v+(m.has(e.node)?e.weight:0),0)/x.sum,0);
  return {id:r.id,score:total?numerator/total:null};
 });
 const ranks=[];
 for(const r of rows.filter(r=>r.score>0).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))){
  if(ranks.length&&Math.abs(ranks.at(-1).value-r.score)<=1e-12)ranks.at(-1).ids.push(r.id);
  else ranks.push({value:r.score,ids:[r.id]});
 }
 return {ranks,rows,total,groups:g.length,unknown:input.evidence.filter(e=>e.weight>0&&!(typeof e.origin==='string'&&e.origin.trim())).length};
}
