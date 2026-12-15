# P20 通用能力组合推理引擎

[设计计划](../rfcs/0024-capability-composition-engine.md) · [引擎](../vendors/dari/packages/dari-model/src/composition-engine.ts) · [规则适配](../vendors/dari/packages/dari-model/src/composition-adapters.ts) · [可运行工厂样例](../vendors/dari/examples/composition.mjs)

## 为什么要联合规划

同一车间、同一班次，A 机器采到 16 和 18 kPa，B 机器采到 20 kPa，C 机器没有有效采样。按机器均值不超过 17 kPa 定义合格。A 恰好达标。有效机器有 2 台，合格 1 台，合格率 50%。

在 vendors/dari 下运行 `node examples/composition.mjs`，查看三个目标集合的执行结果和完整推理记录。样例把直接计算的代价设为 4，把按机器汇总设为 5，汇总后每次计数和除法各为 1。这些数字只用来说明路径选择。

| 请求 | 选择的步骤 | 代价 |
| --- | --- | ---: |
| 仅有效机器数 | 直接统计 | 4 |
| 再要合格机器数 | 先算机器均值，分两路计数 | 7 |
| 同时要合格率 | 复用上述计数，再做一次除法 | 8 |

分别选两次最便宜的单目标路径需要 4 + 4。联合规划会选 5 + 1 + 1。样例还会核对空分母返回 null。

## 规则如何进入引擎

调用 `solveComposition`，用 sources 指定已有事实，用 targets 指定一个或多个目标。每条规则以 id 标识，inputs 按参数角色排序，output 是推导出的事实。requires 指定必需许可，loses 声明丢失的条件，cost 为非负整数，默认 1。decisions 记录会改变答案的口径。调用时可设置 permissions、preserve、decisions 和 budget。

资源名只在当前绑定的语义范围内有效。适配器要先固定主体、时间、单位、范围和粒度。两个不同口径不能只因列名相同就用同一事实标识。版本化评分使用 id@version。通用搜索不会读 SQL、推定字段的业务含义或接受模型上传的执行器。

1. 按目标反推可用生产者，逐一展开每个生产者的必要输入。多个目标共用已求出的节点，相同节点只计费一次。
2. 按分支跟踪已选口径和输入沿途丢失的条件。丢失主体身份后不能继续要求它。直接读取原来源的另一分支仍可使用身份。循环只阻断命中循环的路径。
3. 只有完整可行的图才参与比较。多个可行口径返回 Ambiguous 及 options，不能把最小代价当作默认口径。口径相同时，依次比较总成本、节点数和稳定规则 ID 序列。
4. 返回 Proven 时，selected.steps 是可按顺序读取的依赖图。verifyComposition 对受信任请求重算选择，拒绝受改动的结果。执行前还必须经过 [P19 能力证明](p19-capability-model.md)、本体、编译和会话检查。

默认搜索预算 4096，最大 50000。预算按待处理节点和尝试的生产者计，超限返回 SEARCH_LIMIT，即便此前已有合法候选。每次最多允许 512 条规则。搜索在最坏情况下仍会遇到组合爆炸。规则配置错误返回 INVALID_GRAPH，无可行解返回 NO_PATH。pruned 最多保存 32 个不同的拒绝样例，不是穷举失败日志。

## IC 中的使用位置

| 场景 | 搜索结果 | 独立验证 |
| --- | --- | --- |
| CPU 日均超过 80% 的设备占比 | 从 group.share 反推除法、有效计数、设备条件和设备均值 | 模型重放统计许可和粒度，P19 核对有效分母、单位与主体 |
| 当前在线率与告警率联查 | 两条分子，共用 distinct 和 denominator，共 6 个节点 | 两次本体求解须证明相同主体和总体，分别重放分子路径 |
| 组合评分及其嵌套复核 | 按版本展开到叶子，按依赖顺序计算，重复分项复用 | 原有策略校验权重、时间与口径，执行器核对成员和贡献 |
| 设备与端口对照 | 内部统计使用通用归约，关系路径仍由已验证适配器提供 | 持续核对归属、采样身份、告警冲突和去重 |

模型调用协议不变。对已接入的计划读取 `evidence.capability.search`。targets 为目标，candidates 为完整可行图数量，steps 为节点数，reused 为复用事实，pruned 为剪枝原因类别。reason 的 only 表示只有一个合法方案，cost 表示代价更低，steps 表示同价时节点更少，stable-id 表示按稳定序列决胜。cost 不是时延、Token 或扫描行数。完整路径、规则价格和执行源码不允许由用户通过 plan_ref 改写。

## 复验

- 在 vendors/dari 运行 `node tests/composition-engine-test.ts`，核对全局选优、歧义、损失、篡改、环、版本和预算。
- 运行 `node tests/composition-oracle-test.ts`。固定种子的 500 个小图各有 5 个派生事实、每个事实 2 个生产者。独立枚举全部 32 种生产者分配，去除不可达节点，核对完整候选数和最小代价。
- 在伞仓已构建的隔离副本运行 `just baseline test json` 与 `just baseline assets json`。集成测试逐行比较复用前后的嵌套评分，并核对缺项和下钻。此阶段没有新增任意业务关系发现、数据库代价估算或付费模型实测。
