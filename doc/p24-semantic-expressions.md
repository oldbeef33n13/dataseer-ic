# P24 临时语义表达式

## 如何运行

在具备 P18 工具链、DARI 依赖与 Chromium 的伞仓库根目录执行以下命令。

- `just test-expressions` 验证语义、执行、审批和浏览器。
- `just expression-report expressions.html` 生成离线示例，包含两域共 12 个已检查并执行的配置。切换阈值或逻辑连接词时选取对应结果。展开可核对每个参与者的值和判定。
- `just baseline test json` 验证工程基线，`just baseline assets json` 补充 IC 资产回归。

真实执行路径为 P22 的 discover、plan、check、submit、drill。示例调用方在 scripts/expression-examples.mjs。表达式是数据，可以在同一个会话中换用新条件。调用方无法安装新表、传入 SQL、指定租户或直接提交计划体。

## Kubernetes 口径和请求

按集群、命名空间、UTC 日、Pod UID 对齐。使用同一采样时刻的 Pod 总用量和 requests，分别求 CPU 和内存的有效采样比值，再求算术平均。用量负数、requests 非正或缺失的采样不参与相应指标。允许超过 100%。重启数据按 Pod 汇总当日所有容器已观测的非负新增次数，不能直接传累计计数器。没有有效观测时留空。缺少部分容器采集时不会推断未观测的增量。

```json
{
  "action": "plan",
  "domain": "kubernetes",
  "expression": {
    "population": ["cpu", "memory"],
    "where": {"not":{"field":"environment","op":"eq","value":"test","unit":"text"}},
    "match": {
      "all": [
        {"any":[
          {"field":"cpu","op":"gt","value":80,"unit":"percent"},
          {"field":"memory","op":"gt","value":90,"unit":"percent"}
        ]},
        {"field":"restarts","op":"gt","value":3,"unit":"count"}
      ]
    }
  }
}
```

population 取有效指标对应的主体键并集。同一 Pod 同一天只有一票。where 仅保留明确为真的行，示例中 environment 精确等于 test 的 Pod 与标签为空的 Pod 均不进入分母。标签由样例台账提供，观察窗口内视为稳定，不按命名空间名称推测。match 对保留下来的主体求三值结果。无分母的组不生成行。

2026 年 12 月 14 日 east 集群 pay 命名空间的合成数据如下。

| UID | CPU 日均 | 内存日均 | 新增重启合计 | 判定 |
| --- | --- | --- | --- | --- |
| a | 85% | 40% | 3 | 未命中，严格大于 3 |
| b | 80% | 95% | 4 | 命中，内存超限 |
| c | 90% | 未知 | 未知 | 未知 |
| d | 未知 | 99% | 5 | 命中，内存有效 |
| e | 100% | 50% | 0 | 测试环境，排除 |
| unlabelled | 100% | 未知 | 6 | 无法确认环境，排除 |

默认值为 2/4，未知 1。将重启条件改为大于 2 后为 3/4。切换为 CPU 和内存都超限后为 0/4。历史固定目标 joint 仍保留原有分母和未知规则。

## CloudOps 口径

虚机的相同结构使用 cpu、memory 和 loss。loss 为当日各网卡丢弃总数与尝试总数之比的最大值，按采样时集群归属。默认命中条件为 CPU 日均超过 80% 或内存日均超过 90%，并且最高网卡日丢包率超过 1%。分母同样为 CPU 或内存至少一项有效的虚机。示例中 A 集群 12 月 14 日的结果为 1/3，未知 1。丢包率阈值提高到 2% 后变为 0/3。

## 表达式语法与回执

- discover 返回每个可用域的公开字段、单位和是否可作为分母来源。只允许使用已发布字段。plan 使用 expression 或原有 goals，两者互斥。
- 数值比较支持 gt、gte、lt、lte、eq、ne。文字只允许 eq、ne。百分数用 percent 和百分数值，例如 80 表示 80%。百分数统一换算后保留 12 位小数再比较，避免常见的浮点边界误判。次数用 count 与安全整数。可用 `{"field":"cpu","op":"gt","other":"memory"}` 比较同单位字段。
- all、any 接受 2 至 32 个条件，not 接受一个条件。`{"known":"restarts"}` 表示是否有重启证据。真或未知为真，假且未知为假，非未知仍未知。其余无法确定的比较保留未知。只把真计入分子。
- 限制每个请求 16 个分母源，条件共 96 个节点，根深度为 0，最大深度 12。文字字面量最多 128 个 UTF-16 码元。重复条件只计算一次。where 和 match 共用子条件证据。
- 计划的 description 包含冻结的表达式、对照用的 tests 和实际单位。先用计划引用 check，再用同一引用 submit。结果在 rows.expression。drill 用结果引用、goal 为 expression 和原始行号。成员包含实际字段值、test_0 等判断和 hit，1 为真，0 为假，null 为未知。
- DSH 的 dari_domain 入口沿用显式宿主安装、会话隔离和读取审批。用注入的宿主测试执行与下钻，未连接生产 DSH 或在线模型。

## 实现边界

P23 已证明主体日粒度的指标才能暴露给表达式。属性表必须具有同一主体身份。P24 生成主体并集、左连接对齐、比较、过滤与汇总，交回 P20 搜索和 P22 复验。表达式只在一次会话计划内有效，不向目录写入新规则。当前支持同一域内的主体日占比、多条件与属性过滤。跨域身份对齐、任意算术公式、时间窗口表达式和持久化策略另行建模。
