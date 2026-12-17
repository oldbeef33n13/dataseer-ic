import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync,globSync} from 'node:fs';
import {zstdDecompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
const root=process.argv[2];
const report=JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('./g34-verify.mjs',import.meta.url)),root,'--with-distribution']));
const sql=new DatabaseSync(root+'/db.sqlite',{readOnly:true});
const ledger=new DatabaseSync(root+'/inference-budget.sqlite',{readOnly:true});
const sessions=globSync(root+'/sessions/*/*/*.zstd').map(file=>{
  const [header,...events]=zstdDecompressSync(readFileSync(file)).toString().trim().split('\n').map(JSON.parse);
  return {header,events};
});
const target=sessions.filter(x=>x.header.cwd.endsWith('/trial-10'));
assert.equal(target.length,1);
const {events:e}=target[0];
const q=e.find(x=>x.type==='user/message'&&x.data.source?.kind==='user').data.content.map(x=>x.text).join('');
assert.equal(q,'江州市澄川精密制造有限公司，请按站点列出网络设备厂商分布，并分别列出每个厂商的型号分布。');
const card=e.find(x=>x.data?.source?.kind==='push-to-user');
const {table}=JSON.parse(readFileSync(new URL(card.data.source.interaction.href)));
assert.deepEqual(table.headers,['站点 ID ↑','厂商','厂商设备总数','型号','型号设备数']);
const expected=sql.prepare(`WITH ledger AS (
 SELECT s.SITE_ID site,d.manufacturer vendor,d.productName model,d.id
 FROM EntNetworkElementView d JOIN V_SITE s ON d.projectId=s.SITE_ID AND d.tenantId=s.TENANT_ID
 JOIN V_TENANT t ON t.REL_TENANT_ID=d.tenantId WHERE t.TENANT_NAME=?
), totals AS (SELECT site,vendor,count(distinct id) n FROM ledger GROUP BY site,vendor)
SELECT l.site,l.vendor,t.n,l.model,count(distinct id) amount
 FROM ledger l JOIN totals t ON l.site=t.site AND l.vendor IS t.vendor
 GROUP BY l.site,l.vendor,l.model,t.n ORDER BY l.site,l.vendor,l.model`).all(q.split('，')[0]);
assert(expected.length>0);
assert.deepEqual(table.rows,expected.map(r=>Object.values(r).map(v=>String(v??'（未登记）'))));
const start=e.find(x=>x.type==='turn/start').time;
const steps=e.filter(x=>x.type==='assistant/message');
const end=e.find(x=>x.type==='turn/end');
assert.equal(end.data.reason.kind,'completed');
const hit=e.some(x=>x.type==='tool/result'&&x.data.message.content?.[0]?.text?.includes('Capability distribution/site/vendor/model'));
assert(hit);
report.push({key:'hierarchy',tokens:steps.reduce((s,x)=>s+x.data.usage.totalTokens,0),firstMs:card.time-start,endMs:end.time-start,
  hit,calls:steps.length,provider:steps[0].data.message.source.provider,model:steps[0].data.message.source.model,
  cacheRead:steps.reduce((s,x)=>s+x.data.usage.cacheReadTokens,0),tool:e.find(x=>x.type==='tool/call').data.name,
  status:'correct',rows:expected.length,devices:expected.reduce((s,r)=>s+r.amount,0),childTokens:0});
for(const {header,events} of sessions){
  const usage=events.filter(x=>x.type==='assistant/message').map(x=>x.data.usage.totalTokens);
  const charges=ledger.prepare('select used from charges where session=? order by started').all(header.id);
  assert.deepEqual(charges.map(c=>c.used),usage);
}
assert.equal(ledger.prepare('select count(*) n from stops').get().n,0);
assert.equal(ledger.prepare('select sum(used) n from charges').get().n,report.reduce((s,r)=>s+r.tokens,0));
console.log(JSON.stringify(report,null,2));
