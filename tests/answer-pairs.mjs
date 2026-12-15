import {synthetic,end} from '../vendors/lab-ontology/cloudops_model/snapshot.mjs';
import {isDeepStrictEqual as equal} from 'node:util';

export const cases=['original','migration','changed','clarify'];
export const system='请使用工具核验数据，按工具说明选择最短可用流程。工具已返回核验摘要时不重复总结调用，否则用 summarize 核验末日两个集群的占比。必须实际下钻指定分组。遇到口径缺失只追问，不得猜测。最终只返回 JSON，格式为 {"rows":[["集群","YYYY-MM-DD",命中数,分母,未知数,占比百分数]],"members":{"虚机标识":1},"summary":"中文一句话"}。逐行给出全部日期和集群，百分数保留两位小数。members 仅包含指定下钻行的每台虚机，命中为1，未命中为0，未知为null。summary 用“A 命中数/分母，未知数；B 命中数/分母，未知数”的顺序，其中未知数写为“未知 N”，最后说明未知是否计入分母。若需澄清只返回 {"question":"问题"}。';
export function fixture(name){
  const data=synthetic(),cluster=name==='migration'?'B':'A',changed=name==='changed';
  if(changed){
    const packet=data.packets.find(([tenant,nic,ts])=>tenant==='demo'&&nic==='z1'&&ts>=end-86400);
    packet[3]=3;packet[4]=100;
  }
  const condition=name==='clarify'?'丢包率超限':'日丢包率超过 1%';
  const question='最近七个完整日，按集群逐日统计 CPU 日均超过 80% 且有网卡'+condition+' 的虚机占比。按采样时归属，有有效 CPU 的虚机作分母，缺网卡证据单列未知。请下钻末日 '+cluster+' 集群，列出各虚机命中情况，总结末日 A、B 两个集群。';
  const rows=[];
  for(let i=8;i<=14;i++){
    const date='2026-12-'+String(i).padStart(2,'0'),last=i===14;
    rows.push(['A',date,last?(changed?2:1):0,3,last&&changed?0:1,last?(changed?66.67:33.33):0],
      ['B',date,0,last?2:1,0,0]);
  }
  const members=cluster==='B'?{x:0,low:0}:{x:1,y:0,z:changed?1:null};
  return {data,question,cluster,rows,members};
}

export function grade(name,text,trace,approvals){
  const {cluster,rows,members}=fixture(name);
  let reply;
  try{reply=JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g,''))}catch{}
  if(name==='clarify')return {clarify:approvals===0&&trace.some(t=>t.result.code==='INTENT_DECISION')&&
    typeof reply?.question==='string'&&/丢包/.test(reply.question)&&!reply.rows&&!reply.members};
  const actual=reply?.rows,summary=String(reply?.summary??'').replace(/\s+/g,'');
  const checks={rows:Array.isArray(actual)&&actual.length===14&&rows.every(w=>actual.some(r=>equal(r,w))),
    members:equal(reply?.members,members),
    summary:(name==='changed'?/A[^B]*2\/3[^B]*未知0/:/A[^B]*1\/3[^B]*未知1/).test(summary)&&/B.*0\/2.*未知0/.test(summary)&&
      /未知.{0,12}(计入|含在|纳入|算入).{0,4}分母|分母.{0,8}(包含|计入|含).{0,8}未知/.test(summary)&&
      !/未知.{0,12}(不计入|未计入|不纳入|排除).{0,6}分母/.test(summary),
    drill:false,evidence:false};
  const verified=new Set();
  let points,ref;
  for(const {args,result:r} of trace){
    if(r.status==='Verified'){
      points=r.table.map(([row,cluster_id,day,hits,total,unknown,misses,share])=>({cluster_id,day,hits,total,unknown,share}));
      ref=r.ref;
      if(!r.truncated&&r.summary.includes('未知计入分母'))for(const p of points)if(p.day==='2026-12-14')verified.add(p.cluster_id);
    }
    if(r.rows?.joint){points=r.rows.joint;ref=r.ref}
    if(r.members&&args.ref===ref&&points?.[args.row]?.cluster_id===cluster&&points[args.row].day==='2026-12-14')
      checks.drill=equal(Object.fromEntries(r.members.map(m=>[m.vm_id,m.hit])),members);
    for(const f of r.facts??[])if(f.field==='share'&&f.point.day==='2026-12-14'&&args.ref===ref)verified.add(f.point.cluster_id);
  }
  checks.evidence=verified.has('A')&&verified.has('B')&&points?.length===14&&rows.every(([id,date,h,d,u])=>points.some(p=>
    p.cluster_id===id&&p.day===date&&p.hits===h&&p.total===d&&p.unknown===u&&p.share===h/d));
  return checks;
}
