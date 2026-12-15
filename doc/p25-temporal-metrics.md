# P25 通用派生指标与时间语义

## 本地复现

在伞仓库根目录使用 P18 的隔离 Linux 工具链、Node 26、已有依赖和 Chromium。执行 `just test-time-metrics` 验证 P25。执行 `just time-report time-report.html` 生成含四组已执行结果和下钻证据的离线 HTML。执行 `just baseline test json` 与 `just baseline assets json` 复验工程和资产。

示例数据截止 2026 年 12 月 15 日 00:00 UTC。宿主固定截止时间，窗口均为左闭右开。输入为合成快照，没有连接真实生产集群。

## 四个可核对的结果

| 需求 | 口径 | 示例结果 |
| --- | --- | --- |
| 哪些虚机 CPU 连续三天上升 | 12 月 8 至 14 日，每台虚机每天平均有效 CPU 采样，两次相邻日差值都严格大于零 | x 和 z，共 3 个窗口。x 为 50%、55%、60%。z 的末四天为 60%、80%、81%、82%，命中两个重叠窗口 |
| 哪些 Pod 重启次数增长超过 50% | 按集群、命名空间、UID 汇总所有容器有效新增次数，最近七个完整日对比前七个完整日 | east / pay / a 从 7 到 14，增长 100%。b 从 14 到 21，刚好 50%，未命中。c 缺一天，d 前期为零，均不判定 |
| 哪些集群连续三个周期资源不足 | 每 5 分钟检查 CPU 或内存相对可分配量是否严格超过 90% | east 在 12 月 14 日 23:40、23:45、23:50 分别因 CPU、内存、CPU 达到条件。west 缺中间采样，不连续 |
| 迁移前后 CPU 和丢包率改善多少 | 迁移前后各一小时，分别按有效 CPU 样本和全部网卡有效发送尝试统计 | x 于 12 月 14 日 12:00 从 h1 迁到 h2。CPU 从 90% 降至 70%，改善 20 个百分点。丢包率从 2/300 降至 0/900，改善约 0.667 个百分点 |

虚机趋势沿稳定 VM ID 追踪，迁移当日合并两段有效采样。它回答的是虚机本身的变化。P21–P24 原有按集群统计仍按采样时归属。事件对比中每张网卡的发送尝试量参与权重，区别于 P24 按最高网卡日丢包率判断。事件前后差值只表示观测变化，不能单独证明迁移造成变化。

## 请求协议

使用已授权的 P22 会话。discover 返回 temporal 下可用序列、字段、步长、运算和事件。plan 的 temporal 与 goals、expression 互斥。下面的临时公式查找连续上升的虚机。

```json
{
  "action": "plan",
  "domain": "cloudops",
  "temporal": {
    "series": "vm",
    "periods": 7,
    "mode": "subjects",
    "consecutive": 2,
    "formula": {
      "op": "gt",
      "unit": "points",
      "value": 0,
      "arg": {
        "op": "sub",
        "left": "cpu",
        "right": {"op": "lag", "arg": "cpu", "n": 1}
      }
    }
  }
}
```

事件请求使用独立的事件关系与窗口。

```json
{
  "action": "plan",
  "domain": "cloudops",
  "temporal": {
    "event": "migration",
    "metrics": ["cpu", "loss"],
    "seconds": 3600
  }
}
```

用计划 ref 依次 check 和 submit，结果为 rows.temporal。drill 传结果 ref、goal 为 temporal 和原始行号。一个会话保留最后一次结果，切换查询前应先完成所需下钻。时间序列下钻按真实时刻升序返回，包含实际指标、有效样本数与中间节点。description.steps 给出 calc 字段的公式和单位。事件下钻给出前后两侧各个指标的聚合值和有效样本数。示例及调用代码见 scripts/time-examples.mjs。

## 算子和规则

- 指标名引用当前序列的公开字段。lag 按固定步长向前偏移 n 格。sum 和 mean 要求包括当前格在内的连续 n 格全部有值。空格不会被前一条记录填充。可用 offset 将整个查询向前平移指定格数。
- add、sub、divide、change 需要同单位输入。百分数相减得到百分点。divide 返回比值，change 为 100 × (左值 − 右值) ÷ 右值。分母为零返回空。阈值比较支持 gt、gte、lt、lte 和 eq，必须声明一致的单位。and、or 仅接受布尔值，按三值逻辑计算。
- consecutive 为需要连续成立的布尔结果个数。三天上升需要两次正差，因此为 2。连续三个五分钟周期超限需要三次判定，因此为 3。缺测打断命中。某次只有一个资源有值且其超限时，或条件仍然成立。
- mode 为 all 时输出可覆盖完整回看范围的每个窗口，latest 只取截止点前最后一格，matches 输出全部命中窗口，subjects 为每个命中主体保留最近一次及窗口总数。后两者需要布尔表达式。结果中的 at_time 表示最后一格的起始时刻。没有任何源记录的主体不会凭空生成。零基期与缺失证据分别标记 ZERO_BASE、MISSING_EVIDENCE。
- 事件窗口裁剪到相邻驻留段和宿主观察范围。迁移时刻属于后窗。前后两侧独立统计，缺侧时差值留空。事件比较默认按前值减后值输出百分点，本期只开放百分数指标。
- 采用 UTC 固定步长。单次查询最多 4096 格，包含 offset 的回看不超过 62 天，补齐后的主体时间网格最多 10 万行。公式最多 48 个节点，根深度 0，最大深度 10。单个事件半窗最长一天。应用代码负责保证输入为有效的区间新增次数和稳定的采样口径。

## 实现路径

本体定义在 vendors/lab-ontology/cloudops_model/temporal.mjs 与 vendors/lab-ontology/kubernetes_model/temporal.json。平台编译器位于 vendors/dari/packages/dari-model/src/temporal-plan.ts。它将窗口、共享子表达式、比较和事件聚合生成为 P20 可检查的 SQLite 关系步骤，复用 P22 引用和重放检查。DSH 的 dari_domain 接受 temporal，结果读取和下钻继续需要宿主授权。当前验证使用注入的测试宿主，未启用生产部署或外部模型。
