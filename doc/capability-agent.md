# 让模型规划站点设备状态与利用率

[设计计划](../rfcs/0007-agent-capability-planning.md) · [能力求解](../vendors/lab-ontology/rfcs/0016-goal-composition.md) · [工具入口](../vendors/dari/packages/dsh/dsh-plugin-dari/src/capability-tool.ts) · [自动验收](../tests/capability-agent.mjs)

## 从问题到交付

用户问“澄川科技有限公司各站点设备在线率是多少？”时，DSH 通过插件注册的工具描述和 `dari-work` 工作方法引导模型。以下是合成台账的一次调用顺序。

| 顺序 | 工具 | 输入 | 宿主职责 |
| --- | --- | --- | --- |
| 1 | dari_capability | `{"action":"discover"}` | 用本工作区 Wasm 求解预设目标与主体范围，返回可用组合、默认值和可选策略，不读取设备行 |
| 2 | dari_capability | `{"action":"plan","goal":"online_rate","tenant_name":"澄川科技有限公司"}` | 从租户目录核对名称，求解、生成、编译并重放证明。只返回名称、证据和计划引用 |
| 3 | dari_check | `{"plan_ref":"<上一步的引用>"}` | 重新检查托管稿件，确认列类型、可空性和预览上限 |
| 4 | dari_submit | `{"plan_ref":"<同一引用>"}` | 按当前快照执行，逐页核对身份、冲突和比率，通过后交付一次 |

收到交付成功回执后停止。既有的文件入口仍接受 `src_path`。两个入口互斥。计划按会话对象和工作区隔离，十分钟有效，新计划成功时替换旧计划。提交开始后消费引用。失败时依据错误重新规划，禁止把同一引用反复提交。目录查询沿用工作区的只读访问限制。唯一租户匹配只确定查询范围，不会授予数据权限。

## 如何核对证据

- `population=all` 查六域设备。按站点身份分组，每个站点内按资源种类与设备 ID 去重。同名站点不合并，同一设备属于多个站点时分别计入。设备侧、站点侧均限定租户。协作设备当前缺少站点关系，列入 `absent`，不推测归属。
- `online=normal_alarm` 对应正常、告警。分母 `denominator=all` 包含离线、未上线和空状态。空站点的在线数和总数都是 0，比率为空。只有明确要求时才选择仅正常的 `normal` 或只包含正常、告警、离线的 `registered`。
- `operations` 给出导航、去重、计数、求比率和保留空组等步骤。`checked` 是编译器确认的结果键。发现阶段只能证明领域模型允许该组合，不能预知执行数据是否冲突，也不证明存在设备明细下钻。
- 执行在同一只读事务内读取，每页 110 行，最多读取 100 页，含用于判断是否结束的空页。超过预算或发现冲突则不交付。超过 110 个站点时，另附全量 JSON，`rate` 为 0 到 1 的数值或 null，界面中的表格只含预览。

## 纠错

| 回执 | 模型下一步 |
| --- | --- |
| TENANT_REQUIRED、TENANT_AMBIGUOUS、TENANT_SUGGESTION | 询问用户。仅说“澄川”时展示两个候选，不选第一项 |
| INVALID_POPULATION | 端口只支持 count。用户明确问设备时移除误填的端口范围 |
| INVALID_OPTION、INCOMPATIBLE_POLICY | 按字段修正。若涉及业务口径先确认，不静默放宽 |
| HISTORICAL | 保留用户时间窗口，改查历史指标，不拿当前台账代替 |
| CHECK_REQUIRED | 用相同引用检查后再提交 |
| STALE_PLAN、STALE_WORKSPACE | 保留原问题和已确认条件，重新发现并规划 |
| UNAVAILABLE、NO_TARGET、PLAN_REJECTED | 使用标准知识查询与文件流程，保留权限和用户约束。无法满足时说明缺失条件 |

## 复验

在已安装 DARI 工作区依赖、可运行 Node SQLite 的仓库里，指定包含 `capability.solve` 的 IC 模型后从主仓库运行。默认模型路径为 `vendors/lab-ontology/dist/ic-model.wasm`。

```sh
IC_MODEL=/path/to/ic-model.wasm just test-capability-agent
IC_MODEL=/path/to/ic-model.wasm IC_AGENT_INTERACTIVE=1 just test-capability-agent
```

第一条命令在临时目录构建插件和 worker，使用模拟的 DSH 注册、会话、附件和投递服务，执行真实工具、模型与 SQLite 查询。第二条逐行接收 `["工具名",参数对象]`，例如 `["dari_capability",{"action":"discover"}]`。输入 `exit` 结束。同一进程内引用有效。两者均不调用外部模型供应商，不替换运行中的服务。

## 本轮隔离验收

合成目录中“澄川”对应两家公司，必须补全名称。选择“澄川科技有限公司”后，两个名为“同名”的站点 A 和 B 分别得到 6/7（85.71%）和 1/5（20%）。空站点 C 得到 0/0，在线率为空。重复设备、同号跨域设备、多站点归属以及另一租户的设备均在样本内。

验收遍历发现返回的台账目标与主体组合，逐一生成计划并检查。另对默认在线率执行交付测试，覆盖非法参数、错误总体、跨会话访问、引用过期、模型替换、数据库变动、重复提交、审批限制以及 123 个站点的全量返回。最后一页出现冲突状态时不能投递结果。

独立的交互验收由当前助手读取工具输出后选择下一步。它验证了模型可见的字段和回执，未测量外部供应商在自然语言问题集上的工具选择准确率。

## P4 贡献设备下钻

参见[设计计划](../rfcs/0008-capability-contributors.md)、[查询推导](../vendors/dari/packages/dari-model/src/grouped.ts)、[动作绑定](../vendors/dari/packages/dari-model/src/contributor-actions.ts)和[浏览器验收](../tests/capability-browser.mjs)。

对于“各站点设备在线率是多少？点击在线率看参与设备，点击在线数看在线设备”，继续使用上面的在线率计划。无需模型另写一条设备查询。计划回执的 `evidence.drillCandidates` 列出通过类型与粒度检查的候选项，交付回执中的交互能力列出已经绑定到本次表格的动作。

| 点击位置 | 返回集合 | 示例 A | 示例 B |
| --- | --- | ---: | ---: |
| 在线率 | 计入分母的设备，标明是否计入分子 | 7 | 5 |
| 总数 | 与在线率相同的设备集合 | 7 | 5 |
| 在线数 | 只包含分子设备 | 6 | 1 |

- 站点按原始 ID 绑定，设备由种类和 ID 共同标识。零在线且分母非空时，0% 可以打开分母，在线数 0 没有明细。空站点没有设备动作。端口总数也不会生成设备动作。
- 预览内的站点可以点击。每次点击用经过检查的查询模板绑定站点参数，在同一只读事务核对全部设备身份和相关计数，再返回当页。每页展示 25 台，每次读取最多 100 批，每批 110 台，含用于确认结束的空批。预算用尽则拒绝展示不完整明细。
- DSH 使用现有会话和工作区权限。动作与会话、交付、表格和快照绑定，有效期 30 分钟。静态文件、全量 JSON 附件及缺少交互通道的环境不能携带此权限。独立运行时另需调用者提供汇总与明细授权及稳定的快照版本。
- 已在合成台账验证 15 种设备目标组合、修改分母与在线定义、权限撤销、过期快照、同名站点与 115 台设备的分页。Chrome 测试实际挂载 DSH 表格，在排序后点击同名站点的在线率和在线数，并核对弹出的列表。测试用本地桥接替代线上 DSH 连接。

浏览器验收需 UI 依赖、已构建的 `vendors/dataseer-ui/dist/web` 和 Chrome 或 Playwright Chromium。

```sh
IC_MODEL=/path/to/ic-model.wasm IC_AGENT_BROWSER=1 just test-capability-agent
```

## P5 跨指标复用

[设计计划](../rfcs/0009-metric-capabilities.md) · [平台统计规则](../vendors/dari/packages/dari-model/src/metric-reduction.ts) · [观测规划和下钻](../vendors/dari/packages/dari-model/src/observations.ts) · [IC 端口 KPI 声明](../vendors/lab-ontology/icloud_model/src/typed/interface_kpi.telora)

同一个 `dari_capability` 工具提供两类发现结果。台账组合列在 `choices`，按时间聚合的观测列在 `observations`。二者都使用前述的计划引用、检查和交付流程。使用新模型时，五种设备范围各有四种台账目标，加上端口计数共 21 种组合。四种观测各有两种权重，共 8 种日均组合。

| 目标 | 数据及口径 | 点击结果 |
| --- | --- | --- |
| alarm_rate | 当前状态为告警的设备数除以站点全部归属设备数。未上线和空状态在分母中 | 告警设备数查分子，告警率及总数查分母 |
| cpu_mean、memory_mean | 网络设备采样记录中的 CPU 或内存利用率 | 贡献设备、设备各自的均值与有效采样数 |
| port_in_mean、port_out_mean | 网络接口采样记录中的流入或流出带宽利用率 | 贡献端口、端口各自的均值与有效采样数 |

### 调用示例

```json
{"action":"plan","goal":"alarm_rate","tenant_name":"澄川科技有限公司"}
```

正常和告警都计入在线，告警率只计入当前状态为告警的设备。两项占比可以重叠。合成站点 A 有 7 台设备，6 台在线，其中 1 台告警，在线率为 85.71%，告警率为 14.29%。按告警事件数或按存在未清告警的设备数统计时，应另查相应的数据源。

```json
{"action":"plan","goal":"port_in_mean","tenant_name":"澄川科技有限公司","days":7,"zone":"Asia/Shanghai","weight":"sample"}
```

日均按采样记录上的项目站点和指定时区分组，时间范围为最近 1 至 31 个已经结束的完整自然日。缺少权重时返回 WEIGHT_REQUIRED，缺少时间条件时返回 WINDOW_REQUIRED。方向不明确时先询问用户。该接口计算上报利用率的均值，不推导总流量与总带宽之比。

| 输入 | 主体 x | 主体 y | 站点日均值 |
| --- | --- | --- | --- |
| 有效采样等权 sample | 10%、20%、30% | 80% | (10 + 20 + 30 + 80) / 4 = 35% |
| 有效主体等权 subject | 均值 20% | 均值 80% | (20 + 80) / 2 = 50% |

两种算法都排除空采样，保留真实的零值。只有空采样的分组显示空均值且不能下钻。没有采样记录的站点日期组合不补零。交付表格中的有效数量随权重分别表示有效样本数或有效主体数。日均的完整 JSON 中 reading 以百分数值表示，例如 35 表示 35%，与台账占比 rate 的 0 至 1 取值不同。

### 证据与扩展边界

IC 模型发布时钟、身份、站点引用和统计许可。平台重放模型的分组步骤并检查结果键与单位。点击时沿用原查询的租户和时间窗口，使用站点引用的原类型与当地日界收窄条件。明细按主体求均值并统计有效样本，用原来的权重重新计算汇总。数量或均值不匹配时不显示明细。

浏览器复验沿用 P4 的命令。排序后点击 35% 的单元格，验证两个端口对应的 20% 和 80% 以及各自的有效采样数。

## P6 从本体声明发现日均指标

采样表用 `@capability::site_series` 声明作用域、站点引用、主体名称和量词。模型结合身份、时钟、字段的业务均值许可、结果类型和单位产生候选。默认目标名由数据集和字段生成。原有四个目标用 `@capability::goal_alias` 保留。对满足同一契约的新字段，插件和 TypeScript 无需逐项注册。

宿主分别验证 sample 和 subject，核对模型声明并重放证明。汇总必须保留日期、站点键，明细还要保留主体键。两条查询均通过编译才发布该权重。重名目标被排除。当前 IC 模型的设备、端口和插槽三张表共有 15 个目标，各支持两种权重。该机制只覆盖按站点和完整自然日计算的有单位均值。当前台账占比沿用既定的状态集合和分母策略。

例如用户要看最近七个完整自然日各站点插槽部件的平均温度，按有效采样等权。先调用 `{"action":"discover"}`，核对 observations 中的标题、网络插槽主体、°C 和 weights，再复制本次发现的 goal。

```json
{"action":"plan","goal":"source_NetworkDeviceBoardKPI__hw_entity_temperature_mean","tenant_name":"澄川科技有限公司","days":7,"zone":"Asia/Shanghai","weight":"sample"}
```

沿用同一 plan_ref 检查和交付。温度列在表头标注 °C。测试中，插槽 x 有三次采样（10、20、30），插槽 y 有一次采样（80）。点击 35 °C 可核对两者各自的均值和数量。若改用插槽等权，结果为 50 °C。端口包速率、字节速率也按各自声明的单位显示。

## P7 日统计组合与双占比

[组合设计](../rfcs/0011-capability-reductions.md)采用有界规则搜索。先调用 discover。观测目标的 `goal` 沿用旧名称，`reductions` 给出可选统计。省略 reduction 时使用 mean，此时仍须指定权重。max 和 above_mean_share 不传 weight。台账组合查看相应 population 的 pair。下列三个示例分别规划、检查和交付，下一次规划会替换上一个引用。

```json
{"action":"plan","tenant_name":"澄川科技有限公司","goal":"cpu_mean","reduction":"max","days":7,"zone":"Asia/Shanghai"}
```

按站点、当地日期取所有有效 CPU 采样中的最大值。点击结果可查看所有达到该峰值的设备。某设备一天出现多次相同峰值也只列一次。

```json
{"action":"plan","tenant_name":"澄川科技有限公司","goal":"cpu_mean","reduction":"above_mean_share","threshold":80,"days":7,"zone":"Asia/Shanghai"}
```

先按站点、日期、网络设备求日均，再统计严格超过 80% 的设备数，除以当天本站点至少有一次有效采样的网络设备数。threshold 使用原单位，80 表示 80%。零值有效，空值排除。空分母返回空占比。点分子查看超阈值设备，点占比查看所有有效设备及命中情况。

| 设备 | 当日采样（%） | 日均（%） | 计入分母 | 计入分子 |
| --- | --- | --- | --- | --- |
| x | 10、20、30 | 20 | 是 | 否 |
| y | 80 | 80 | 是 | 否 |
| z | 空 | 空 | 否 | 否 |
| p | 100 | 100 | 是 | 是 |
| q | 100、40 | 70 | 是 | 否 |

此例峰值为 100%，p 和 q 并列。日均超阈值占比为 1/4，即 25%。完整数据中占比为 0.25，交互表的 typedRows 使用百分数 25。

```json
{"action":"plan","tenant_name":"澄川科技有限公司","goal":"online_rate","also":"alarm_rate"}
```

当前台账以全部归属设备为共同分母。平台分别求解两种状态集合，在身份、站点路径、租户和分母一致时共用一次去重。默认在线包含正常与告警，告警率只计当前告警的设备。两列分子可分别点击，两列占比展示相同分母并按各自口径标记成员。组合请求拒绝 registered 分母。

## P8 用业务目标规划

先调用 `{"action":"discover"}`。按日观测用 observations 的 subject、title 和 unit，当前台账用 choices 的 label 作为主体。名称须与当前工作区一致。plan 优先使用 intent，保留旧版 goal 供兼容。两个接口不能混用。完整设计见 [RFC 0012](../rfcs/0012-capability-intent.md)。

例如用户要查最近七个完整自然日内，各站点 CPU 日均利用率超过 80% 的网络设备占比，并查看分子和分母。

```json
{
  "action": "plan",
  "tenant_name": "澄川科技有限公司",
  "days": 7,
  "zone": "Asia/Shanghai",
  "intent": {
    "subject": "网络设备",
    "groupBy": ["site", "day"],
    "metric": "网络设备整机 CPU 利用率",
    "condition": {"statistic":"mean", "operator":">", "value":80, "unit":"%"},
    "denominator": "valid_subjects",
    "result": "share",
    "drill": ["numerator", "denominator"]
  }
}
```

平台按主体和指标找到当前模型中的观测，验证单位与分母，推导出按设备日均、严格比较、命中与有效数量统计、求比例的路径。分母仅含当天本站点有有效采样的网络设备。核对 evidence.intent、operations、checked 和 drillCandidates 后，用同一 plan_ref 依次检查和交付。下钻结果按原有口径复算。

以下示例只列 intent。日统计沿用上方外层参数，当前台账省略 days、zone。

| 所求结果 | intent |
| --- | --- |
| 站点日内 CPU 峰值及并列设备 | `{"subject":"网络设备","groupBy":["site","day"],"metric":"网络设备整机 CPU 利用率","result":"max","drill":["contributors"]}` |
| 插槽温度日均，插槽等权 | `{"subject":"网络插槽","groupBy":["site","day"],"metric":"插槽部件温度","result":"mean","weight":"subject"}` |
| 在线率和告警率分别下钻 | `{"subject":"六域设备","groupBy":["site"],"statuses":["online","alarm"],"denominator":"all","result":"share","drill":["numerator","denominator"]}` |
| 各站点网络设备总数 | `{"subject":"网络设备","groupBy":["site"],"result":"count"}` |

### 纠错和交付

- 返回 Ambiguous 时，按 field 和 candidates 核对用户口径。缺少分母、指标或均值权重时不要自行补齐。
- 返回 Blocked 时保留原约束。单位冲突、把严格大于改成大于等于、把台账状态用于历史观测、传入额外字段，均无法取得引用。
- drill 指定必须支持的动作。缺少动作证明、会话不可交互或交付动作不完整时阻止交付。没有成员的分组不生成空明细。省略 drill 时仍会提供通过检查的可用动作，支持静态回退。

## P9 按主体组合统计条件

沿用 P8 的外层调用。先查 discover 中对应观测的 conditions。每项声明一个已验证的 statistic、operator、result 组合。把 result 写到 intent，另两项与数值、原单位写入 condition。平台自行推导每一步的分组键。详见[原子统计规则](../rfcs/0013-atomic-statistics.md)。

**CPU 日均超过 80% 的网络设备数**

```json
{
  "subject":"网络设备", "groupBy":["site","day"], "metric":"网络设备整机 CPU 利用率",
  "condition":{"statistic":"mean","operator":">","value":80,"unit":"%"},
  "result":"count", "drill":["contributors"]
}
```

计数不传 denominator。表格同时展示命中数和有有效采样的主体数。点击命中数，查看每个命中主体的日统计值和有效采样数。

**CPU 日最大值超过 90% 的网络设备占比**

```json
{
  "subject":"网络设备", "groupBy":["site","day"], "metric":"网络设备整机 CPU 利用率",
  "condition":{"statistic":"max","operator":">","value":90,"unit":"%"},
  "result":"share", "denominator":"valid_subjects", "drill":["numerator","denominator"]
}
```

按 P7 的样本，设备 p 和 q 的峰值都达到 100%，占 4 台有效设备的 50%。只有 p 的均值高于 80%。同一台设备多次越线只计一次。

**内存日均低于 30% 的网络设备占比**

```json
{
  "subject":"网络设备", "groupBy":["site","day"], "metric":"网络设备整机内存利用率",
  "condition":{"statistic":"mean","operator":"<","value":30,"unit":"%"},
  "result":"share", "denominator":"valid_subjects", "drill":["numerator","denominator"]
}
```

均值为 30% 的设备计入分母，不计入分子。零值有效，只有空采样的主体被排除。某个站点日只有空采样时，命中数和有效数都是零，占比为空。没有任何记录时不补行。

### 验证与限制

- 求解器只在主体键仍然存在时比较。计数后保留站点和日期。占比由同一组的命中数和有效数计算。查看 evidence.operations、statistic、comparison、threshold 和 resultUnit 可复核路径与单位。
- 指标必须具备相应的业务许可。支持日均不代表支持最大值。只接受严格大于和严格小于，不能将大于等于近似成大于。
- 当前有 7 个指标各支持 8 种条件组合，另外 8 个指标各支持 4 种。组合数量取决于模型版本。旧版 above_mean_share 仍对应日均严格大于的占比。

## P10 设备、端口与告警

先查看 discover.related.results 和 metrics。以下请求各自独立，按 plan、dari_check、dari_submit 的顺序执行。只有用户接受当前端口归属时才使用 `attribution: "current"`。模型检查采样、台账和告警各自的查询。宿主在同一只读快照中按身份合并，并在交付前检查最终粒度。详见[跨实体统计设计](../rfcs/0014-related-subjects.md)。

### 日均 CPU 超过 80% 的每台设备当前有几个端口

```json
{
  "action":"plan", "tenant_name":"澄川科技有限公司", "days":7, "zone":"Asia/Shanghai",
  "intent":{
    "subject":"网络设备", "groupBy":["site","day","device"],
    "metric":"网络设备整机 CPU 利用率",
    "condition":{"statistic":"mean","operator":">","value":80,"unit":"%"},
    "related":{"subject":"网络端口","attribution":"current"},
    "result":"count", "drill":["contributors"]
  }
}
```

按采样记录确定站点、日期和设备，先计算每台设备的日均值，再关联当前台账。即使设备已迁站，过去的采样仍保留原站点。端口按台账 ID 去重。当前有设备但无端口显示 0，设备已无法关联时留空。点击非零数量可查看端口 ID。

### 各站点存在告警端口的网络设备占比

```json
{
  "action":"plan", "tenant_name":"澄川科技有限公司",
  "intent":{
    "subject":"网络设备", "groupBy":["site"],
    "related":{"subject":"网络端口","attribution":"current","predicate":"uncleared_alarm"},
    "result":"share", "denominator":"all", "drill":["numerator","denominator"]
  }
}
```

分母是当前归属该站点的全部网络设备，包括没有端口的设备。只取未清除的网络设备告警，按模型解析主设备。MOI 中的 Port ID 是设备内索引。只在同一租户和设备内唯一命中台账端口时才计入。多条告警、多端口都只贡献一台设备。表格说明中列出当前租户未能唯一定位端口的告警数量。点击分子或占比可分别查看命中设备或全部设备。空分母显示空占比。

### 按设备对照 CPU 和端口带宽利用率

```json
{
  "action":"plan", "tenant_name":"澄川科技有限公司", "days":7, "zone":"Asia/Shanghai",
  "intent":{
    "subject":"网络设备", "groupBy":["site","day","device"],
    "metric":"网络设备整机 CPU 利用率", "result":"compare",
    "related":{"subject":"网络端口","attribution":"current","weight":"subject",
      "metrics":["接口流入带宽利用率","接口流出带宽利用率"]},
    "drill":["contributors"]
  }
}
```

以有有效 CPU 采样的设备日为基准。流入、流出两个方向各自先求端口日均，再对相同站点和日期内有有效采样的端口等权平均。无有效数据的方向留空。若端口一的采样为 10%、20%、30%，端口二只有一次 80%，结果是 (20% + 80%) / 2 = 50%。点击对应方向可核对每个端口的均值和有效采样数。结果仅并列展示，不估算相关系数或因果关系。

### 证据与限制

核对 evidence.cardinality 中的关系方向与基数、inputKeys 中各查询的键、checked 中的目标键以及 operations 中的组合步骤。设备到多条端口记录的路径只能在主体聚合或去重后使用。端口所有者冲突、同一告警流水号指向不同定位信息或超过分页预算时阻断结果。明细按交付快照分页，工作区或数据变化后需重新规划。此版本限本地 IC SQLite 与上述关联方式。

## P20 组合推理

统计、台账和评分计划增加 evidence.capability.search。核对目标、复用节点和选择理由。搜索成本不表示响应时间，也不能替代业务确认。参见[组合推理与示例](p20-composition-engine.md)。

## P19 能力证明

plan 的 evidence.capability 给出输出键、时间、单位、分母、明细候选和待验证条件。用户要求明细时同时核对 sessionDrill 和 drillCandidates。见[示例及证据边界](p19-capability-model.md)。

## P17 定向发现和推理

在 discover 中可选传入 focus，省略时保留完整目录。规划已发布策略可只给 intent.policy 和所需下钻。评分提案会列出推断依据和待定问题。参见[工具示例和实测结果](p17-focused-capabilities.md)。

## P16 真实模型实测

单独运行 `just test-capability-live` 可让 DeepSeek Flash 按自然语言自行选用工具。会产生模型费用。使用隔离数据，需配置测试模型与供应商凭据。[运行条件、首次表现及复验记录](p16-live-capability.md)。

## P15 从业务目标推导新评分

用户想设计一个评分时，先用 discover 检查已有的 businessPolicies。已有同名定义时先核对版本和口径。以下演示在没有配置任何具名策略的工作区设计健康度。

### 发现该主体可用的分项

```json
{"action":"derive","design":{"subject":"网络设备","title":"推导健康度"}}
```

此时返回 Ambiguous、questions 和 choices。模型根据用户目标选择候选的 target，只追问尚未明确的业务决策。台账候选来自已验证的状态统计。具名候选使用 policy/ 加已有策略 ID。观测候选使用 metric/ 加发现的观测目标。没有相应主体或条件时保留用户约束并说明缺口。

### 提供已确认的口径

```json
{
  "action": "derive",
  "design": {
    "subject": "网络设备", "title": "推导健康度",
    "time": "current_by_day", "denominator": "independent",
    "factors": [
      {"target": "online_rate", "weight": 40, "complement": false},
      {"target": "alarm_rate", "weight": 30, "complement": true, "label": "当前无告警率"},
      {"target": "metric/cpu_mean", "weight": 30, "statistic": "mean",
       "operator": "<=", "value": 80, "unit": "%", "label": "CPU 达标率"}
    ]
  }
}
```

台账或具名分项明确指定 complement。观测指定原单位和希望计入的条件，系统按有效采样分母将 <=、>= 分别转成 >、< 的补集。只接受目录中可证明的比较。当前在线率取工作区实际口径，推导时将有效条件写入生成的声明。日后修改 onlinePolicy 不会自动更新已导出的声明。

同粒度可省略 time。混合口径必须明确 current_by_day。各项保留独立分母时用 independent，要求相同设备集合时用 same。权重为正整数百分数，合计 100。Proposed 返回复用项 reused、新声明 additions、说明和一次性 proposal_ref，此时尚无可执行计划。

### 确认与交付

```json
{
  "action": "plan", "proposal_ref": "替换为本会话返回的引用",
  "tenant_name": "澄川科技有限公司", "days": 7, "zone": "Asia/Shanghai",
  "export_policy": true
}
```

只在用户希望保存时传 export_policy。宿主确认框展示租户、权重、时间、分母及是否导出。拒绝、取消或缺少确认服务时不签发计划。提案十分钟内有效，重新推导会替换旧提案。仅当前台账的评分省略 days 和 zone。

获得 Proven 后用同一 plan_ref 先 dari_check 再 dari_submit。可选导出发生在确认并成功规划之后，exported 返回 JSON 附件引用。文件只含新增的 businessPolicies，已有依赖沿用原版本。需要长期使用时将增量并入工作区原数组，保留其余配置，再重新 discover。临时规划本身不会写入配置。

## P14 组合评分

以下是独立的工作区配置示例。将数组并入现有 dari.json 的 businessPolicies，同名同 ID 的声明只保留一份。评分引用命名策略，不自动继承 onlinePolicy 的选项。

```json
{
  "businessPolicies": [
    {
      "id": "health", "version": 1, "title": "设备健康度",
      "subject": "网络设备", "result": "score",
      "time": "current_by_day", "denominator": "independent",
      "terms": [
        {"id": "active", "version": 1, "weight": 40},
        {"id": "alert", "version": 1, "weight": 30, "complement": true, "label": "当前无告警率"},
        {"id": "hot", "version": 1, "weight": 30, "complement": true, "label": "CPU 达标率"}
      ]
    },
    {
      "id": "active", "version": 1, "title": "当前网络设备在线率",
      "subject": "网络设备", "result": "share",
      "condition": {"in": ["Normal", "Alarm"]}, "denominator": "all"
    },
    {
      "id": "alert", "version": 1, "title": "当前网络设备告警率",
      "subject": "网络设备", "result": "share",
      "condition": {"in": ["Alarm"]}, "denominator": "all"
    },
    {
      "id": "hot", "version": 1, "title": "高负载设备占比",
      "subject": "网络设备", "metric": "网络设备整机 CPU 利用率",
      "condition": {"statistic": "mean", "operator": ">", "value": 80, "unit": "%"},
      "result": "share", "denominator": "valid_subjects"
    }
  ]
}
```

先 discover，检查 businessPolicies 和 policyDiagnostics。用以下参数规划，再用返回的 plan_ref 依次检查和交付。

```json
{
  "action": "plan", "tenant_name": "澄川科技有限公司",
  "days": 7, "zone": "Asia/Shanghai",
  "intent": {
    "policy": {"id": "health", "version": 1},
    "subject": "网络设备", "groupBy": ["site", "day"],
    "result": "score", "drill": ["contributors"]
  }
}
```

表格显示百分制总分和每项未加权的百分比。点击分数可看加权贡献，继续点击分项核对设备和有效采样。当前两项使用全部网络设备作分母，空状态也在其中。无告警率按当前告警率取补集。CPU 日均不超过 80% 算达标。当天无有效采样时保留当前分项，CPU 分项和总分均留空。当前数据在各日重复展示，不能据此推断过去的设备状态。

每个 score 有 2 至 8 个不同的 share 或 score 依赖，必须指定版本和正整数百分比权重，权重和为 100。complement 对未加权比例取补集。time 为 same 时所有直接依赖粒度一致，混用当前与按日项须用 current_by_day。denominator 为 independent 时各项独立计算，为 same 时须证明同一总体且运行时逐一核对身份集合。只用当前项时 groupBy 为 ["site"]，省略 days 和 zone。

## P13 通用业务策略

在工作区现有 `dari.json` 顶层增加 `businessPolicies`，保留原 domain、model、dataFile 等成员。这些是可选的命名指标。原在线率及告警率继续按已有口径执行。下例中的健康率仅为演示定义。

```json
{
  "businessPolicies": [
    {
      "id": "healthy", "version": 1, "title": "设备健康率",
      "subject": "六域设备", "result": "share",
      "condition": {"in": ["Normal"]},
      "denominator": "known", "exclude": ["Unregistered"]
    },
    {
      "id": "offline", "version": 1, "title": "离线设备数",
      "subject": "网络设备", "result": "count",
      "condition": {"in": ["Offline"]}
    },
    {
      "id": "hot", "version": 1, "title": "高负载设备占比",
      "subject": "网络设备", "metric": "网络设备整机 CPU 利用率",
      "condition": {"statistic": "mean", "operator": ">", "value": 80, "unit": "%"},
      "result": "share", "denominator": "valid_subjects"
    }
  ]
}
```

每个工作区最多 64 条，id 与 title 分别唯一。id 使用英文字母开头，后接字母、数字、下划线或短横线，最多 48 字符。名称允许中英文、数字、内部空格、下划线和短横线，最多 48 字符。版本为正整数，修改含义时递增。

| 条件 | 主体与粒度 | 结果约束 |
|---|---|---|
| in | 台账主体按站点、完整身份去重。状态用 Normal、Alarm、Offline、Unregistered | share 选 all 或 known。all 含空状态，known 可再用 exclude 排除状态。分子必须在分母内 |
| statistic、operator、value、unit | 从 observations 复制主体、指标和原单位，按站点、自然日和主体先取 mean 或 max，再严格比较 > 或 < | share 用 valid_subjects，仅统计当天本站有有效采样的主体。80% 写 80 |

两类条件均可用 count，此时省略 denominator 和 exclude。分母为零时比例留空。策略不可传原始表达式。目录中的 policyDiagnostics 按数组下标从 0 报错，-1 表示整个列表有误。

先用 `{"action":"discover"}` 核对 businessPolicies，再按已发布版本规划。以高负载设备占比为例。

```json
{
  "action": "plan", "tenant_name": "澄川科技有限公司",
  "days": 7, "zone": "Asia/Shanghai",
  "intent": {
    "policy": {"id": "hot", "version": 1},
    "subject": "网络设备", "groupBy": ["site", "day"], "result": "share",
    "drill": ["numerator", "denominator"]
  }
}
```

台账策略只按 site 分组，不传 days 或 zone。计数明细用 contributors。核对 evidence.businessPolicy 及 requiredActions，用同一 plan_ref 检查并交付。遇到 STALE_POLICY 重新发现并核对版本。遇到 POLICY_OVERRIDE 不可擅自删除用户要求或替换指标，先确认所需口径。更新声明后旧计划与明细失效。

## P12 工作区在线策略

在客户工作区现有 `dari.json` 顶层增加以下成员。下面是验收用的示例，未配置时沿用正常和告警在线、全部归属设备作分母。

```json
{
  "onlinePolicy": {
    "id": "strict",
    "version": 1,
    "online": ["Normal"],
    "denominator": "known",
    "exclude": ["Alarm", "Unregistered"]
  }
}
```

可用状态为 Normal、Alarm、Offline、Unregistered。分母选 all 时包含空状态且不能排除，选 known 时只含已知状态，再减去 exclude。online 必须非空且为分母子集。版本为正整数，变更时应递增。配置作用于整个工作区，多个客户使用不同策略时需分工作区。

先 discover 核对 onlinePolicy.eligible，再用同一问题规划。工具不接受策略对象。

```json
{"action":"plan","tenant_name":"澄川科技有限公司","intent":{"subject":"六域设备","groupBy":["site"],"result":"share","statuses":["online"],"drill":["numerator","denominator"]}}
```

核对 evidence.onlinePolicy，使用 plan_ref 检查并交付。示例站点 A 为 5/6，B 为 0/2，C 为空。只有分母含全部设备时才能和告警率共享分母。若发现返回 policyError，修正声明后再试。遇到 INCOMPATIBLE_POLICY 时保留用户要求并澄清。变更配置后重新规划，旧引用与旧明细失效。

## P11 从台账目录选择设备和部件

调用 `{"action":"discover"}`，从 inventory 的同一项取 subject 和 part。每项的 route 标明关系和遍历方向，daily 列出可以按日筛选的设备指标，metrics 列出可以参与等权对照的部件指标。空列表表示当前没有通过该项验证的观测。口径和验证方法见[台账关系规划](../rfcs/0015-inventory-graph.md)。

| 设备 | 当前可计数的部件 | 核对要点 |
| --- | --- | --- |
| 网络设备 | 网络端口、网络机框、网络插槽 | 插槽包括板卡、风扇和电源。仅凭 CPU 采样不能筛出板卡 |
| 服务器 | 服务器磁盘、服务器风扇 | 通过来源资源身份关联，不直接将部件的 parentResId 与台账主键比较 |
| 存储设备 | 存储磁盘 | 按存储设备身份关联，设备和磁盘均受租户约束 |

### 每台服务器有几块磁盘

```json
{
  "action":"plan", "tenant_name":"澄川科技有限公司",
  "intent":{
    "subject":"服务器", "groupBy":["site","device"],
    "related":{"subject":"服务器磁盘","attribution":"current"},
    "result":"count", "drill":["contributors"]
  }
}
```

当前计数使用设备的台账站点，保留没有部件的设备。点击数量查看部件 ID。若要查风扇，替换 related.subject 为服务器风扇。查存储磁盘时，两个 subject 分别取存储设备、存储磁盘。当前台账不传 days 或 zone。

### 整机 CPU、插槽温度和插槽 CPU 日均对照

```json
{
  "action":"plan", "tenant_name":"澄川科技有限公司", "days":7, "zone":"Asia/Shanghai",
  "intent":{
    "subject":"网络设备", "groupBy":["site","day","device"],
    "metric":"网络设备整机 CPU 利用率", "result":"compare",
    "related":{"subject":"网络插槽","attribution":"current","weight":"subject",
      "metrics":["插槽部件温度","插槽CPU利用率"]},
    "drill":["contributors"]
  }
}
```

日期和站点来自采样。每个插槽先按有效采样求日均，再按当前设备归属对有效插槽等权。温度和利用率分别计算并保留原单位。核对 evidence.partSampleIdentity 和 partIdentity 可以看到采样引用的 native_id 与台账 slot_id 的区别。一个原生 ID 映射到多个插槽时拒绝交付。

也可以沿用 P10 的 CPU 阈值请求，将 related.subject 换为网络插槽或网络机框，得到每台命中设备的当前数量。未发布的服务器与虚拟机关系不能凭名称推断。告警端口仍沿用 P10 的 IC 定位策略。
