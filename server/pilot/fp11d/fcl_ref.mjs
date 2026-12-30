// Independent implementation of published nonnegative-weight Tracing Score formula.
// Source: Weiser et al. 2016, doi:10.1371/journal.pone.0151977; not original FCL code.
export const names = ['STRICT_INTERSECTION','COUNT_COVERAGE','FCL_REF'];
export function traceReference(input){
 const {nodes,edges,candidates,evidence}=input;
 if(!Array.isArray(nodes)||!Array.isArray(edges)||!Array.isArray(candidates)||!Array.isArray(evidence)) throw Error('ARRAY_REQUIRED');
 const unique=new Set(nodes);
 if(nodes.some(n=>typeof n!=='string'||!n)||unique.size!==nodes.length)throw Error('INVALID_NODES');
 const adj=new Map(nodes.map(n=>[n,new Set()]));
 for(const e of edges){
  if(!Array.isArray(e)||e.length!==2||!unique.has(e[0])||!unique.has(e[1]))throw Error('INVALID_EDGE');
  adj.get(e[0]).add(e[1]);
 }
 if(new Set(candidates).size!==candidates.length||candidates.some(c=>!unique.has(c)))throw Error('INVALID_CANDIDATES');
 const seen=new Set();
 for(const e of evidence){
  if(!e||!unique.has(e.node)||seen.has(e.node)||!Number.isFinite(e.weight)||e.weight<0||e.weight>1)throw Error('INVALID_EVIDENCE');
  seen.add(e.node);
 }
 const pos=evidence.filter(e=>e.weight>0);
 const total=pos.reduce((x,e)=>x+e.weight,0);
 function reach(root){
  const visited=new Set([root]),stack=[root];
  while(stack.length){const s=stack.pop();for(const n of adj.get(s))if(!visited.has(n)){visited.add(n);stack.push(n);}}
  return visited;
 }
 const rows=candidates.map(id=>{
  const reached=reach(id), matched=pos.filter(e=>reached.has(e.node));
  const weight=matched.reduce((x,e)=>x+e.weight,0);
  return {id,matched:matched.map(e=>e.node).sort(),matchedCount:matched.length,matchedWeight:weight,score:total>0?weight/total:null,intersect:total>0&&matched.length===pos.length};
 });
 // Ties remain ties; stable lexical order only for transparent serialization.
 function ranked(key,eligible){const out=[];const arr=rows.filter(eligible).slice().sort((a,b)=>b[key]-a[key]||a.id.localeCompare(b.id));
  for(const r of arr){
   const last=out.at(-1);
   if(last&&Math.abs(last.value-r[key])<=1e-12)last.ids.push(r.id);
   else out.push({value:r[key],ids:[r.id]});
  }return out;
 }
 return {status:total===0?'INSUFFICIENT_EVIDENCE':'REVIEW_ONLY',totalWeight:total,positiveEvidenceCount:pos.length,rows,
 ranks:{STRICT_INTERSECTION:ranked('matchedCount',r=>r.intersect),COUNT_COVERAGE:ranked('matchedCount',r=>r.matchedCount>0),FCL_REF:ranked('matchedWeight',r=>r.matchedWeight>0)}};
}
export function rankMetrics(groups,truth){
 let before=0; let top1=0,top3=0,mrr=0,inList=0;
 for(const g of groups){const m=g.ids.length;if(g.ids.includes(truth)){
  top1=Math.max(0,Math.min(m,1-before))/m;
  top3=Math.max(0,Math.min(m,3-before))/m;
  for(let j=1;j<=m;j++)mrr+=1/(before+j)/m;
  inList=1;break;
 }before+=m;}
 return {top1,top3,mrr,inList,coverage:+(groups.length>0),topTie:groups[0]?.ids.length??0,returned:groups.reduce((n,g)=>n+g.ids.length,0),reviewCap3:Math.min(3,groups.reduce((n,g)=>n+g.ids.length,0))};
}
