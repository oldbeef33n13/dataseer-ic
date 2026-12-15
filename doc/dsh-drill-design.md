# DSH 问数结果的交互与下钻

后续扩展见 [图表和表格交互约定](dari-interaction.md)，其中更新了表格能力、交互声明、联动范围、明细分页和动作回执。

**状态**　IC 模型、SQLite 和 DSH Web 已支持交互结果卡、自然日重查、设备档案和多表独立分页。普通稿件可自动推导回查动作，也可用 `interaction!` 为指定指标优选设备或站点。

**首个用户场景**　用户询问「最近五天各站点的 CPU 日均使用率」。DSH 展示各站点趋势，用户点选某站点的一天，图下显示参与该均值计算的设备、各设备均值和有效样本数。关闭明细后仍保留原图、选中系列和时间范围。

## 1. 当前链路与代码位置

构建、部署、验收以本仓库及锁定的子模块为边界。问数宿主是 DSH Web，首期数据源为 IC 模型和 SQLite。

| 环节 | 现有实现 | 能直接复用的行为 |
|---|---|---|
| 运行环境 | [根构建与安装命令](../justfile) 和 [DSH 版本](../runtime/package.json) | 按端口安装模型、带摘要的数据库、插件和 Web profile。问数客户端内含渲染器 |
| 提交分析稿 | [工具注册与 Worker](../vendors/dari/packages/dsh/dsh-plugin-dari/src/index.ts) 和 [createDariTools](../vendors/dari/packages/dari-model/src/dari-tools.ts) | `dari_submit` 仅接收 `src_path`。默认路径按工作区和会话管理时间上下文，先 `prepare`，再由执行池处理 `resolve` |
| 检查与执行 | [编译器](../vendors/dari/packages/dari-core/src/compiler.ts)、[执行器](../vendors/dari/packages/dari-core/src/runtime.ts) 和 [模型适配](../vendors/dari/packages/dari-model/src/dari-integration.ts) | 检查查询、绑定参数、只读执行。图表交给 `renderFigure` 前已有展示规格、字段和行 |
| 交付 | [服务返回值](../vendors/dari/packages/dari/src/service.ts) 和 [附件投递](../vendors/dari/packages/dari-model/src/dari-tools.ts) | 返回正文、附件、查询次数、数据文档及交付 ID。发布 SVG、HTML 和 Markdown 后以 `push-to-user` 投递正文引用 |
| 会话界面 | [MarkdownMessageView](../vendors/dari/packages/dsh/dsh-plugin-dari-client/src/client.ts) | 读取内联文本或同源附件，在原始图段挂载交互视图，保留原图、题注和其他段落 |
| 渲染组件 | [ViewPayload 与事件](../vendors/dataseer-ui/packages/web/src/contracts.ts) 和 [mount](../vendors/dataseer-ui/packages/web/src/sdk.tsx) | 支持展示稿挂载、组件状态、系列选择和点选回调。需要 DSH 提供展示数据和动作处理 |

## 2. 先让普通分析稿在 DSH 中可交互

每份 Answer 按原文顺序处理前 16 张图和前 16 张表。每个图块按编号和唯一原图引用匹配，同名图、共用查询的图和表可独立操作。`interaction!` 约束相应指标的下钻目标，其他图仍保留本地交互。报告附件保持原有交付方式。

普通折线图可按原数据点绑定动作。其他图形及宽表多度量、双轴、叠加、非等间隔连续时间轴等折线图通过[展示投影](../vendors/dari/packages/dari-model/src/chart/figure-interaction.ts)传递已用于绘图的坐标、标签、单位和数值范围。[客户端适配器](../vendors/dataseer-ui/apps/dsh/figure-plan.mjs)按图形类型和字段白名单生成 `ChartSnapshot`。图形可查看数据、设置显示、放大和导出 PNG。单块无法挂载时保留原图和题注，其他块独立工作。

1. **构建和安装**　[打包脚本](../scripts/bundle-dsh-client.mjs) 核对 UI 发行清单和文件摘要，将渲染器、样式及适配器合入客户端脚本。DSH 按原有插件方式加载，遇到交互消息才初始化渲染器。考官 profile 独立
2. **生成展示数据**　[折线图投影](../vendors/dari/packages/dari-model/src/chart/line-interaction.ts) 复用原图的倍率、时间格式和图例。交互 JSON 携带交付 ID、图块 ID、原图引用、标题、单位和展示行。每行包含 `category`、`series`、`value`。宿主可附上动作标识和经过校验的展示字段。消息的 `source.interaction` 记录版本、交付 ID 与附件引用
3. **挂载与回退**　原有正文和附件继续投递。客户端只为带有受信展示引用的 DARI 消息挂载视图。目标图块报告 `ready` 后才切换，缺资源、超时、`unsupported` 或 `error` 时保留原内容。会话切换时销毁实例并取消未完成的请求
4. **点选与联动**　[视图适配器](../vendors/dataseer-ui/apps/dsh/line.mjs) 只接受版本 1 的展示行，使用固定展示语法构造 `ViewPayload`。每张图都有独立坐标表，点选后高亮当前点，并显示可见系列在该位置的读数。缺失值显示为短横线，零值可选。缩放后对比范围同步收窄，移除已选系列后取消其高亮

## 3. 从站点日均值派生设备明细

**自动推导**　[示例稿件](../tests/fixtures/site-cpu.dari)沿用普通 `LineChart`。编译器在绑定上保留通过校验的 `IntentType`，执行器将每张符合条件的折线图的字段、原始行和已绑定参数交给[设备查询推导逻辑](../vendors/dari/packages/dari-model/src/device-query.ts)。仅在 IC 的 SQLite 执行池中启用。原始行、参数与查询计划留在服务端。改期时校验原稿位置、图块 ID、绑定、指标、单位和日期，防止误用另一张图的结果。

- 识别单一设备 KPI 来源、按日分桶和原始 CPU 或内存采样列的 `avg`。按折线图引用的结果列追溯到实际采样列，并匹配同列的 `count`。允许稿件同时投影多项指标，每张交互图选择一项。峰值、复合公式和来源不明的指标不提供回查
- 支持采样的 `project_id`、经设备关联的 `site_id` 及设备的 `device_class`。站点名必须能还原唯一站点键。设备分类沿用模型的枚举映射，原始编码 `LSW` 和 `ne.category.switch` 同属交换机，显示标签可本地化
- 展示附件增加 `chart.drill.actionId`、可回查的零基行号 `rows` 和表头所需的 `metric`。旧附件省略指标时沿用 CPU，未知指标仅提供本地交互。[客户端](../vendors/dari/packages/dsh/dsh-plugin-dari-client/src/client.ts)只提交选点标识，[会话路由](../vendors/dari/packages/dsh/dsh-plugin-dari/src/device-drill.ts)校验所有者权限、活动会话和请求格式。服务端重新识别指标并核对动作
- [动作存储](../vendors/dari/packages/dari-model/src/device-actions.ts)随插件生命周期保留最近 32 个动作，有效期 30 分钟。执行前后核对会话、工作区、运行审批设置、模型和数据库文件状态。重启或失效后原图仍可读，重新提交稿件可取得新动作
- 派生查询复用原过滤条件，追加站点键或设备分类及当地日的半开时间边界，按租户和设备标识计算有效样本数和均值。按均值降序取 111 行，第 111 行仅用于判断截断。完整结果按样本数加权复算，主图含有效样本数时一并核对。校验不一致则不展示明细

```mermaid
sequenceDiagram
    actor U as 用户
    participant C as DSH 客户端与 UI
    participant P as DSH 问数插件
    participant D as DARI 检查与执行
    participant M as IC 模型与 SQLite
    P->>D: 提交普通分析稿
    D->>M: 校验并执行站点日均查询
    M-->>D: 站点日结果
    D-->>P: 正文、展示数据及可推导的动作
    P-->>C: 正文引用、展示引用和可用动作
    U->>C: 点选一个站点日
    C->>P: 交付、视图版本、图块、行和动作标识
    P->>P: 核对会话、权限、版本及动作归属
    P->>D: 按已选行绑定分组键和日期，用原指标采样列派生设备分组
    D->>M: 重新校验派生计划并执行
    M-->>D: 设备均值、有效样本数和覆盖范围
    D-->>P: 校验后的明细结果
    P-->>C: 返回与请求对应的设备视图
    C-->>U: 仅展示当前选点的结果
```

| 约束 | 设备查询必须保持的口径 |
|---|---|
| 采样身份 | [设备 KPI](../vendors/lab-ontology/icloud_model/src/typed/device_kpi.telora) 按 `res_id + tenant_id + ts` 标识采样，沿用原租户和过滤条件，避免关联后重复计数 |
| 归属关系 | [站点模型](../vendors/lab-ontology/icloud_model/src/typed/site.telora) 有项目、子网两种映射。沿用主查询已选路径，无法判定时停用自动下钻 |
| 日期 | 使用原时区下选中日的起止瞬时值，与原查询半开时间窗口取交集。保留 [calendar_bucket](../vendors/dari/docs/LANGUAGE.md) 的分桶键，按当地日历计算次日边界 |
| 聚合 | 使用 [CPU 和内存指标](../vendors/lab-ontology/icloud_model/src/typed/metric_values.telora) 各自的非空采样。每台设备返回 `avg(采样列)` 和 `count(采样列)`，整组无有效值的设备不计入贡献设备 |
| 结果完整性 | [行数约束](../vendors/dari/packages/dari-core/src/plan.ts) 为远端最多 500 行，折线图输入最多 500 行，其他图表和表格输入最多 110 行。截断时明确展示范围，覆盖未知时不作完整性结论 |

服务端按工作区、会话、交付与视图版本保存动作。设备查询必须重新通过模型检查和参数绑定。数据或模型发生变化、动作过期或无权限时，保留原图并提示重新查询。连续改选时取消旧请求，忽略迟到结果。

**复算规则**　完整明细下，设备有效样本数之和应等于站点有效样本数。用未舍入的设备均值乘各自有效样本数，求和后除以总样本数，再按主图精度显示。总样本数为零时显示缺失。验收按同一份数据库复算，记录 `db.sqlite.json` 的 `sha256`、`anchor_utc`、模型版本和时区。

## 4. 在多个下钻目标中选择

[设备分类内存稿件](../tests/fixtures/class-site-memory.dari)的主查询沿采样、设备、站点三者的关系取数，按设备分类和当地日期分组。站点和设备均可在原采样范围内进一步分组。设备分类稿件若没有关联站点，仅可查看设备。已按站点分组的稿件也只提供设备明细。

```text
interaction! {
    on daily.memory {
        drill_down(by: ic::Site::SOURCE);
    }
}
```

| 声明方式 | 设备分类图的点选行为 |
|---|---|
| 省略声明，原查询已关联站点 | 显示「按设备」「按站点」。选定目标后查询，切换目标时取消旧请求 |
| 指定 `ic::Site::SOURCE` | 查询该分类当天在各站点的均值和有效样本数 |
| 指定 `ic::NetworkDevice::SOURCE` | 查询该分类当天各设备的均值和有效样本数 |
| 同一指标优选不同目标、目标未经过或当前无法细分 | 工具回执标出声明位置，保留有效主图，停用该指标的下钻 |

1. [语法与检查](../vendors/dari/docs/LANGUAGE.md#指定下钻目标)限定为引用既有绑定、指标和数据集。相同声明合并。语法错误阻止执行，语义问题以警告返回。`dari_check` 检查来源、字段、展示、目标和路径，`dari_submit` 还会核对当前宿主能否执行该细分
2. [推导](../vendors/dari/packages/dari-model/src/device-query.ts)按原始采样列和关系筛选候选。声明只能缩小候选范围。按站点拆分时，以采样租户、站点 ID 和站点名称分组。对每个候选取一个有效点做模型预检，预检只做类型和计划证明。明细 SQL 在选定目标后才执行，且以实际原行复检
3. [插件](../vendors/dari/packages/dari-model/src/dari-tools.ts)为每个目标分配独立的 `actionId`。单目标使用 `chart.drill`，多目标使用 `chart.drills`。目标为 `device` 或 `site`，单设备动作兼容旧格式。浏览器请求不增加字段，返回对应的 `devices` 或 `sites` 及截断标记，原查询、参数和声明留在服务端

## 5. 实施与验收

| 阶段 | 通过条件 |
|---|---|
| 构建基线 | 运行 `just test-interaction`。[浏览器回放](../tests/interaction-browser.test.mjs) 使用[普通稿件生成的消息与附件](../vendors/dari/packages/dsh/dsh-plugin-dari/tests/interaction-chart-test.ts)和实际构建的客户端。测试替代 DSH 模块注册、Markdown 组件及附件传输 |
| 一期 · DSH 挂载 | 普通分析稿在问数会话内生成可点选折线图。缩放和选择不新增查询。关闭增强功能、资源加载失败及历史消息回放时，正文和附件均可读 |
| 二期 · 自动下钻 | 首答只执行主查询。点选后查设备，复算均值与样本数。验证同名站点、零值、全空、跨日、截断、无权限、过期和连续改选 |
| 三期 · 跨指标复用 | 换用内存指标，沿用相同的识别、分组、执行和展示流程。参考 [T1-016](../exam/questions/T1/T1-016.md) 验证同一时间窗口、时区和采样级均值，另测多种设备样本数不等的情形 |
| 四期 · 显式声明 | 对多条合法下钻路径提供可选声明。省略声明仍可自动推导，声明不能放宽数据权限或跳过模型检查 |

一期起需要在显式端口的隔离 DSH 实例验收。发布时将插件、渲染器清单和静态文件作为同一组版本记录。发生兼容问题时停用增强展示，恢复同一组已验证的插件与资源，原有 Markdown 交付继续可读。

### 一期验收记录

2026-12-12 在隔离的 DSH Web `0.2.2-rc.5` 中回放了[两站点五天的示例稿件](../vendors/dari/packages/dsh/dsh-plugin-dari/tests/interaction-chart-test.ts)。使用 `dari_submit` 生成的消息、正文、交互附件和 SVG 构造本地历史会话。此次验证未调用大模型或查询业务库。

- 首次打开和重新打开会话时，DSH 均通过带版本号的附件地址加载交互图，展开「查看原图」可见原始 SVG
- 点选江州高新园区 12 月 2 日的数据点，读数为 59.2%。切换至 12 月 4 日，两个园区的读数分别为 84.18% 和 63.8%。移除选中系列后，高亮消失，对比区只显示另一系列
- 模拟交互 JSON 返回 HTTP 404 时，原图仍可见，页面未重复显示图表

### 二期验收记录

2026-12-12 在隔离的 DSH Web `0.2.2-rc.5` 中使用真实 Agent 工具执行普通稿件和交互回查。使用合成数据，无需调用大模型。锁定的 IC 模型源码为 `84a277c`，编译器为 `930f36d`，测试数据库的 `anchor_utc` 为 `2026-12-04T16:00:00.000Z`，时区为 `Asia/Shanghai`，SHA-256 为 `106e0a354d04d9c443dde868c455748fe99c3c6bf4218cce22d86cbe654f813c`。

- 页面首次加载零次回查。点选 12 月 2 日的江州高新园区、切换至 12 月 4 日、切换至滨江园区，分别触发一次请求。关闭明细后选点保留
- 江州高新园区 12 月 4 日的 4 台设备均值分别为 95.42%、95.4%、94%、0%，有效样本数分别为 1、3、4、1。按 9 个样本复算得到 84.18%，全空设备未计入
- 运行 `just test-device-drill` 可用[合成数据验收脚本](../tests/device-drill-sqlite.mjs)重新核对两条主查询路径、20 个点、不完整日期、夏令时、同名站点与截断边界。运行 `just test-interaction` 可检查授权、失效、改选和关闭等行为

### 三期验收记录

2026-12-12 使用同一版本的 IC 模型、编译器和 DSH Web，在同一隔离会话中提交四份普通稿件。使用[合成采样](../tests/fixtures/device-samples.mjs)，数据库 SHA-256 为 `88b77df013d8f84a1dca2f451a62241b9936adbf1800ff7cabcb00f2c0311f45`，截至 `2026-12-04T16:00:00.000Z`，时区为 `Asia/Shanghai`。

| 12 月 4 日点选 | 日均使用率 | 贡献设备数 | 有效样本数 |
|---|---:|---:|---:|
| 江州高新园区 · CPU | 84.18% | 4 | 9 |
| 江州高新园区 · 内存 | 60% | 4 | 8 |
| 交换机 · CPU | 89.84% | 3 | 5 |
| 交换机 · 内存 | 64.67% | 2 | 3 |

- [站点稿件](../tests/fixtures/site-memory.dari)验证同一投影中的两项指标。两种站点归属路径、两项指标共 40 个数据点均与独立 SQLite 查询一致
- [设备分类稿件](../tests/fixtures/class-memory.dari)参考 T1-016 的三日窗口，验证 21 个可回查点。无线接入点的 3 个 CPU 全空点没有动作，同期内存可正常回查。此次覆盖分类日均趋势及单机明细，未覆盖题目中的峰值排行和报告生成
- 在 DSH 中同时展开两张图，切换内存日期后 CPU 仍停留在选中的日期。图表首次显示不请求设备明细

### 四期验收记录

2026-12-12 使用三期相同的合成数据库、时区、模型和隔离的 DSH Web 版本。测试会话用 `dari_submit` 提交四份稿件，浏览器实际点选图下读数。未调用大模型。

- 省略声明时，点选 12 月 4 日的交换机仅显示选项。依次选择站点和设备，各请求一次。指定站点和指定设备的稿件点选后各请求一次。四次请求均成功，未提供的目标收到定位警告且不发明细请求
- 交换机内存日均值为 64.67%。江州高新园区为 75%（2 个样本），滨江园区为 44%（1 个样本），按样本加权可复算主值
- [SQLite 回归](../tests/device-drill-sqlite.mjs)按设备和站点分别复算 12 个内存分类日点和 9 个 CPU 分类日点。3 个 CPU 空值点没有动作。另测同一结果表的第二张图、冲突声明、缺失字段、未展示的字段、未知目标、缺少关系、无法细分的目标和伪造选项

## 结果卡与二次取数

本仓库通过 [DSH 适配器](../vendors/dataseer-ui/apps/dsh/interaction.mjs) 接入[交互设计](../vendors/dataseer-ui/docs/interaction-experience.md)。原设计中独立产品的 HTTP 路径和场景配置文件不适用于当前 DSH。服务端按检查过的 DARI 查询识别可用动作。每次交付至多增强一块，折线图优先。

| 操作 | 实现和边界 |
|---|---|
| 比较趋势与排名 | [摘要计算](../vendors/dataseer-ui/apps/dsh/summary.mjs)用当前窗口最右侧的值比较已选系列。默认前三个系列，高值优先。其他系列严格更高时才提示加入。排名和图点沿用源行号。连续自然日可比较首尾变化，首尾样本数偏少时可排除相应日期 |
| 点选与追问 | [点卡](../vendors/dataseer-ui/apps/dsh/card.mjs)只补充可核实的同粒度信息，例如相同采样列的计数、另一项均值和去重设备数。追问通过 DSH 原生会话输入接口追加草稿，用户自行决定是否发送 |
| 日期重查 | [日期边界](../vendors/dari/packages/dari-model/src/view-actions.ts)要求分桶列有可识别的一对完整自然日参数。按原时区将含首尾的日期转成左闭右开区间，沿用原稿、会话时间快照和其他筛选条件。重查重新绑定点选。空结果、验证失败或可能截断的多系列新范围保留当前卡片。原图、正文及报告始终对应初次交付 |
| 设备档案 | 网络和存储 CPU、内存支持无系列日均趋势。[档案查询](../vendors/dari/packages/dari-model/src/device-profile.ts)使用明细行对应租户和设备标识。存储样本可能来自存储阵列或光纤交换机，匹配不唯一时拒绝展示 |
| 多表呈现 | Answer 的前 16 张表按原文编号独立匹配，允许与交互折线图混排。组件就绪后保留「查看原表」。缺少可用数据或匹配失败的表保留原文，不影响其他表 |
| 明细表翻页 | [表格计划](../vendors/dari/packages/dari-model/src/table-page.ts)识别有总数、排序与唯一键的单数据集 `truncate` 明细表。[设备清单](../vendors/dari/packages/dari-model/src/union-page.ts)另行校验各分支的 `ic::DeviceBase` 转换与直接字段投影，在业务排序后补充全局唯一的 `device_id`。每张表单独授权，每页 25 行 |
| 搜索明细 | 服务端在原查询和当前分类筛选范围内分批读取，按投影列的中英文格式化文本匹配，累计总数并返回请求页。关键词最多 128 个字符，匹配忽略大小写和全半角差异。额外添加的排序键不参与显示或搜索 |
| 分类图联动 | [匹配规则](../vendors/dari/packages/dari-core/src/category-links.ts)校验同一条 Answer 内单维度分类图和明细的来源、条件与参数。饼图、环形图及普通柱状图用原始分组行号选取服务端保存的值。筛选后回到第一页，保留关键词。清除分类时若关键词未变，恢复原页 |
| 已交付结果翻页和搜索 | 聚合、联表、透视表、无唯一键或 `top` 等结果复用初次渲染的可见表头和格式化单元格。浏览器在这些行内分页和搜索，保留截断提示，无需发起查询。透视表按索引行计数，最多包含 12 个数据列和 1 个索引列 |

请求复用当前会话的 `POST /api/dari/drill/<sessionId>`，在选点协议外分别支持 `view`、`profile` 和 `page`。服务器保存查询参数和动作上下文。动作有效期最长 30 分钟，进程重启、注册表淘汰、数据版本或权限变化会提前失效。丢失动作后重新提交原稿，旧附件仍可阅读。

### 验收记录

2026-12-12 在独立测试端口及本地 10924 上分别用 Chromium 验证 5 张趋势图和告警清单。数据为 31 天 IC 合成数据。打开卡片没有发出下钻请求。单轮 12 次日期、分页、下钻和档案请求均成功。

- 12 月 11 日初选最高 CPU 日均值为 56.32%，未选的无线控制器为 89.76%。加入对比后改查 12 月 1 日至 9 日，排名首位为无线控制器 89.48%，点选显示 23 个有效样本，与江州总部明细一致。独立会话中验证已有草稿保留且追加成功
- [存储单线](../tests/fixtures/storage-memory.dari)在 12 月 11 日的内存日均值为 46.97%，7,150 个有效样本，313 台去重设备。明细明确显示截断至前 110 台，首行可打开光纤交换机档案
- [分页验证](../tests/table-page-sqlite.mjs)覆盖稳定顺序、翻页和返回、末页、过滤以及越界拒绝。本地告警共 10,046 条，第 6 页显示第 126 至 150 条，第 402 页显示末尾 21 条
- 2026-12-13 在隔离 DSH 中验证[设备清单](../tests/union-page-sqlite.mjs)和[分类筛选](../tests/table-filter-sqlite.mjs)。1,049 台设备末页有 24 条，搜索「防火墙-98」能找到最后一行。点选「重要」匹配 1,842 条告警，叠加搜索「网元」后剩 293 条
- 同日重放按 `resource_kind` 分表的原始查询。编译器将 5 类设备各化简为单个成员，PON 网元保留 OLT 与 ONU 两个成员。两种查询都按原排序和设备标识分页。汇总表有 6 行，6 张明细逐页核对共 45 页、1,049 条，协作设备第 6 页有 25 条，搜索「会议终端-99」命中末行
