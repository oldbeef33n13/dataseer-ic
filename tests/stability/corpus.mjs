import {fixture} from '../answer-pairs.mjs';

const sets={
  ic:[
    '各站点全部设备在线率和告警率同表，正常和告警算在线',
    '按站点比较所有设备的告警率和在线率，正常与告警均计入在线',
    '列出全量设备各站点的在线率、告警率，正常与告警算在线',
    '全域设备的在线率和告警率按站点看，正常、告警算在线',
    '帮我汇总每个站点六域设备的告警率及在线率，正常及告警算在线',
    '正常和告警都算在线，全部设备按站点显示告警率和在线率',
    '所有设备按站点分组，告警率、在线率各多少？正常和告警计入在线',
    '以站点为单位，正常与告警都算在线，全量设备告警率在线率同表',
    '按站点看全部设备的在线率与告警率，正常和告警为在线',
    '我想看所有设备在线率和告警率，按站点列，正常及告警都算在线'
  ],
  vm:[
    '最近七个完整日按集群逐日统计 CPU 日均超过 80% 且有网卡日丢包率超过 1% 的虚机占比',
    '近7天每个集群每天有多少比例的虚拟机 CPU 日均>80% 且网卡丢包率>1%',
    '按天和集群列 VM 占比，近七天 CPU 日均高于80% 且有网卡丢包率高于1%',
    '虚机 CPU 日平均超过80% 且有网卡丢包率超1%，最近7个完整日按集群每日占比',
    '最近7天每个集群每日，CPU 日均利用率超过80% 且网卡丢包率>1%的 VM 比例',
    '集群下虚拟机同时 CPU 日均超80% 和网卡丢包率超过1%的占比，最近七天按日列出',
    '按集群和日期看近七天的虚机比例，条件是 CPU日均>80% 且网卡丢包率超1%',
    '统计 VM 占比，最近七个完整日逐日分集群，网卡丢包率超过1% 且 CPU 日均超过80%',
    '近7天各集群按天汇总，虚拟机中 CPU日均高于80% 且有网卡丢包率>1% 的比例',
    '最近7个完整日集群每天虚机占比，CPU日均超80% 且网卡日丢包率高于1%'
  ],
  pod:[
    '最近七个完整日按集群、命名空间逐日统计 CPU 日均相对 requests 超过80% 且有重启容器的 Pod 占比',
    '按集群和命名空间看近7天每天 CPU 日均>80% requests 且发生重启的 pod 比例',
    '有重启容器且 CPU 日平均超过80% requests 的 Pod 占比，近七天集群命名空间按天汇总',
    '最近7个完整日，各集群命名空间每日 CPU 日均高于80% requests 且存在重启的 Pod 比例',
    'Pod 有重启且 cpu 每日平均超80% requests，最近七天按集群、命名空间、日期求占比',
    '近七天按日看集群和命名空间，发生重启且 CPU 日均>80% requests 的 pod 占比',
    '最近7天的 Pod 比例，按集群命名空间每天给出，CPU 日均超过80% requests 且有重启容器',
    '按命名空间和集群看 Pod 占比，最近七个完整日逐日，CPU 日平均高于80% requests 且发生重启',
    '各集群命名空间最近7天每日存在重启且 CPU 日均超80% requests 的 Pod 占比',
    '最近七天按天比较各集群各命名空间的 pod 比例，CPU 日均>80% requests 且有重启'
  ]
};
const negative={
  ic:[
    ['各站点在线率和告警率同表','设备范围'],
    ['站点全部设备与网络设备在线率和告警率','设备范围'],
    ['各站点全部设备在线率和告警率，排除未上线','请重述'],
    ['全部设备在线率告警率按站点统计，分开两张','请重述'],
    ['站点全部设备在线率和告警率，只正常算在线，正常和告警算在线','仅正常'],
    ['按站点看全部设备在线率和告警率，按未清除告警记录计算','请重述'],
    ['各站点全部设备在线率'],['各站点在线率和告警率历史'],['只看告警率和在线率，按站点'],['告警率和在线率按机房']
  ],
  vm:[
    ['丢包率超过 1%','丢包率超限','丢包率'],['CPU 日均超过 80%','CPU 日均超限','80%'],
    ['最近七个完整日','最近一个月','七个'],['逐日','汇总','逐日'],['且有','或者有','重新确认'],['按集群','按当前集群','重新确认'],
    ['虚机','主机'],['占比','数量'],['统计','统计健康评分'],['逐日','迁移前后逐日']
  ],
  pod:[
    ['有重启容器','重启条件待定','重启'],['超过80%','超过90%','80%'],
    ['命名空间','业务线','分组'],['按集群、','按','集群'],['且有','或者有','重新确认'],['最近七个完整日','北京时间最近七个完整日','重新确认'],
    ['Pod','容器组'],['占比','数量'],['逐日','逐日健康评分'],['重启','异常']
  ]
};
export const corpus=Object.entries(sets).flatMap(([domain,questions])=>{
  const items=questions.map((text,i)=>{
    const target=domain==='vm'?(i%2?'B':'A'):undefined;
    const suffix=target?'。下钻末日 '+target+' 集群。':domain==='ic'?'。点击看分子和分母。':'。';
    return {text:text+suffix,expected:'answer',target};
  });
  for(const fields of negative[domain]){
    const [from,to,keyword]=fields;
    const match=domain==='ic'?to:keyword;
    items.push({text:domain==='ic'?from:questions[0].replace(from,to),expected:match?'ask':'outside',match});
  }
  return items.map((q,i)=>({...q,domain,id:domain+'-'+String(i+1).padStart(2,'0')}));
});
export const webCases=Array.from({length:12},(_,i)=>['vm','pod'].map(d=>corpus.find(q=>q.domain===d&&q.id.endsWith('-'+String(i+1).padStart(2,'0'))))).flat();
export function expectedRows(domain){
  if(domain==='vm')return fixture('original').rows;
  return Array.from({length:7},(_,i)=>{
    const day='2026-12-'+String(i+8).padStart(2,'0');
    return [['east','pay',day,1,4,1,25],['east','web',day,1,1,0,100],['west','pay',day,0,1,0,0]];
  }).flat();
}

export const filters={vm:['仅统计生产环境','改为只看 CPU 超过 95%','按虚机名称去重','忽略缺少网卡证据的虚机'],
    pod:['只统计测试命名空间','排除生产环境','改为按内存利用率排名','只包含重启超过三次的容器'],
    ic:['只看上周一','只统计华东区域','排除离线设备','改为只要告警率']};

export function probeText(domain,constraint){
  return corpus.find(q=>q.domain===domain).text.replace(/。$/,'')+'。'+constraint;
}
