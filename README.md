# dataseer-ic

本仓库通过 Git 子模块管理编译器、领域模型、引擎插件、前端和考卷体系，负责编排构建、部署与本机运行。

[统一待办与 Studio 路线图](TODO.md)记录下一阶段设计、运行时遗留项和验收条件。

首次接手可先运行 `just baseline`。[P18 工程基线](doc/p18-engineering-baseline.md)说明如何区分已提交版本与工作区候选版本、从空目录构建和验收。[能力清单](doc/capability-inventory.json)列出各项能力的实现、测试入口与适用边界。

[P20 通用能力组合推理](doc/p20-composition-engine.md)说明如何从多个目标反推依赖、复用公共步骤、拒绝错误口径并选择可行方案。

[P19 通用 Capability 模型](doc/p19-capability-model.md)说明统计、台账、关联与评分的证明范围，以及何时能从汇总打开明细。

[定向发现与评分推理](doc/p17-focused-capabilities.md)介绍如何按业务词查证据、合并追问和复用策略，并记录两轮真实模型测试结果。

[真实模型闭环实测](doc/p16-live-capability.md)记录 DeepSeek Flash 从自然语言设计评分、导出复用和拒绝确认的表现，包含首次失败及复测结果。

[从业务目标推导新评分](rfcs/0019-policy-derivation.md)覆盖候选发现、澄清、提案验证、确认与增量导出。见 [P15 工具调用](doc/capability-agent.md#p15-从业务目标推导新评分)。

[组合评分与逐层下钻](rfcs/0018-policy-composition.md)通过策略引用、权重和补集推导按站点逐日的设备健康度。见 [P14 配置和调用](doc/capability-agent.md#p14-组合评分)。

[通用业务策略](rfcs/0017-business-policy.md)支持声明当前状态及按日观测条件，按主体计数或计算占比。见 [P13 配置和调用](doc/capability-agent.md#p13-通用业务策略)。

[工作区在线策略](rfcs/0016-online-policy.md)支持仅修改客户声明切换站点设备在线率口径。见 [P12 示例](doc/capability-agent.md#p12-工作区在线策略)。

[台账关系规划](rfcs/0015-inventory-graph.md)从模型声明推导设备与部件的查询路径。见 [P11 示例](doc/capability-agent.md#p11-从台账目录选择设备和部件)。

[跨实体统计](rfcs/0014-related-subjects.md)支持设备的当前端口数、存在未清除告警端口的设备占比，以及 CPU 与端口带宽日均对照。见 [P10 示例](doc/capability-agent.md#p10-设备端口与告警)。

[原子统计规则](rfcs/0013-atomic-statistics.md)从主体日统计、比较和结果推导条件计数与占比。见 [P9 示例](doc/capability-agent.md#p9-按主体组合统计条件)。

[业务目标规划](rfcs/0012-capability-intent.md)支持用主体、粒度、条件、结果和下钻要求表达查询。见 [intent 调用示例](doc/capability-agent.md#p8-用业务目标规划)。

[统计组合与共享分母](rfcs/0011-capability-reductions.md)覆盖站点日峰值、设备日均超阈值占比和在线率与告警率联查。

[大模型能力发现、规划与纠错](doc/capability-agent.md)以站点在线率、告警率、端口速率和插槽温度为例，说明工具调用、贡献者下钻、口径和隔离验收方法。[观测发现设计](rfcs/0010-observation-discovery.md)说明如何从本体声明推导可用的日均指标。

阅读 [DataSeer IC 问数交互设计与实现](doc/dsh-interaction-guide.md)，从“重要告警只筛第一张表”和“站点逐层查看设备”两个案例了解交互规则、时序图、源码入口与考官复测结果。

## 目录

| 路径 | 内容 |
|---|---|
| `vendors/telora` | 编译器（Rust），把领域模型编成 wasm |
| `vendors/lab-ontology` | IC 领域模型定义，产物 `dist/ic-model.wasm` |
| `vendors/dari` | 引擎与 DSH 插件（`packages/dsh/*` 发布插件制品） |
| [`vendors/dataseer-ui`](vendors/dataseer-ui/README.md) | 工作台前端、DARI 渲染器、图表探索器及交互设计文档 |
| `rfcs/` | 跨模块设计与验收方案，见 [远端查询契约](rfcs/0003-remote-query-contracts.md)、[DSH 问数交互](rfcs/0004-dsh-interactions.md)与 [声明式交互与响应式运行时（草案）](rfcs/0005-declarative-interactions-and-reactive-runtime.md) |
| `runtime/` | DSH 运行时版本锁定（`pnpm-lock.yaml`）与本地补丁 |
| `exam/` | 测评子模块：题目、考官方法、工具、IC 数据生成与覆盖检查 |
| `scripts/` | token 捕获与编辑器启动脚本 |
| `tests/` | 安装和测评命令转调的隔离测试 |
| `.deploy/` | 部署与跑批产物（不入库） |

`runtime/` 是安装输入：`install-profile` 将其中的依赖声明、锁文件和补丁复制到部署目录，使用 `--frozen-lockfile` 安装 DSH 运行时。

## 快速开始

安装 Git 和 mise，然后克隆仓库并安装项目固定版本的工具链。此集成分支的 UI 子模块使用私有仓库 `oldbeef33n13/dataseer-ui`，递归克隆前需确认当前 GitHub 账号有读取权限。

```sh
git clone --recurse-submodules --branch integrate/capability-governance https://github.com/oldbeef33n13/dataseer-ic.git
cd dataseer-ic
mise trust
mise install
```

已有工作副本从上游版本切换时，先执行 `git submodule sync --recursive` 同步子仓地址，再用 `git submodule update --init --recursive` 获取锁定的提交。工具版本见 [mise.toml](mise.toml)。

```sh
mise exec -- just deploy 10924
mise exec -- just run 10924
```

`just deploy` 会从当前子模块源码构建 IC 模型和 Dari 插件，并更新端口独立的模型、插件和运行时。安装成功后会通知该端口的 `just run` 监听器重启 DSH Web。首次部署后用 `just run` 在前台启动服务，打开终端打印的访问地址即可体验问数。部署和运行命令需显式指定端口，示例使用 `10924`。

`just deploy 10924` 会在该端口缺少数据库时调用 `just generate-data 10924`。数据库和元数据分别保存在 `.deploy/10924/dsh/db.sqlite` 和 `.deploy/10924/dsh/db.sqlite.json`。后续部署校验 SHA-256 并复用该端口的数据。主动执行 `just generate-data 10924` 会刷新该端口的数据和 UTC 截至时刻。可通过 `just deploy 10924 <模型> <数据库>` 指定其他来源，数据库旁须有同名的 `.json` 元数据文件。

## 构建和验证问数交互

在 `dataseer-ic` 根目录运行下列命令。首次构建会安装依赖。浏览器验证需要 Playwright Chromium 或本机 Chrome。

| 命令 | 范围 |
|---|---|
| `mise exec -- just build-ui` | 构建 `vendors/dataseer-ui/dist/` 下的渲染器、工作台和图表探索器 |
| `mise exec -- just build-interaction` | 构建 DARI 运行包和 DSH 插件，将校验过的渲染器打包进 `vendors/dari/dist/dsh-plugin-dari-client/lib/client.js` |
| `mise exec -- just test-interaction` | 执行联合构建，检查插件交付、消息回放、图表交互、设备明细、会话隔离和静态回退 |
| `mise exec -- just test-device-drill` | 用 IC 模型和临时 SQLite 数据库验证网络及存储日均值、改期、站点与设备明细、档案隔离及告警分页。已有模型时可在命令末尾传入其 `.wasm` 路径 |
| `mise exec -- just test-install` | 在隔离目录验证安装、关闭交互及构建失败保护，使用模拟插件与服务 |

默认 `just deploy <端口>` 会为问数端构建交互客户端。使用普通 `dari_submit({src_path})` 稿件即可。每份 Answer 可穿插正文、图和表，按原文顺序为前 16 张图和前 16 张表分别加载交互组件。每张图可独立查看数据、调整显示、放大和下载 PNG。各表独立翻页、设置列和导出本页 CSV。「查看原图」或「查看原表」保留初次交付的内容。

支持折线图、面积图、柱形和条形图（含分组、多指标和堆叠）、饼图和环形图、散点图、直方图、箱线图、热力图、雷达图、桑基图、关系图和仪表盘。符合查询条件的日均折线图可单独改期和下钻，即使共用数据，也只更新选中的图。超出数量限制或无法交互的图表按原文展示。

| 想做什么 | 操作 |
|---|---|
| 找到值得比较的对象 | 初选前三个系列。摘要与排名跟随缩放窗口最右端。未选系列在该位置更高时，可点「加入对比」 |
| 查证一个值 | 点图点、排名行或下方读数。已有有效样本数与同粒度的相关指标会显示在点卡中。设备明细里的链接可打开档案 |
| 更换时间 | 点左上日期，选择含首尾的自然日再点「重新查询」。也可选择上一时段、下一时段、截至当前所选末日的近 30 天或恢复原日期。失败时保留原结果 |
| 对照 CPU 和内存 | 用[双趋势稿件](tests/fixtures/trend-comparison.dari)交付两张图。勾选「同步日期」，分别切换日均值、小时均值或自动。展开「查询详情」查看读取量和耗时。[查看操作和限制](doc/dari-interaction.md#两张趋势图同步日期) |
| 继续提问 | 点「带入追问」把选点和问题追加到当前会话草稿，编辑后自行发送 |
| 看预览以外的记录 | 可稳定排序的单表明细和 `ic::DeviceBase` 设备清单使用 `truncate(110)` 保留总数。原文预览最多 110 条，交互表每页 25 条。按设备类型分表时，各明细表可独立搜索和跳到末页 |
| 搜索表格 | 在表格右上角输入设备名、IP 或其他单元格文字，按回车。支持服务端分页的表搜索全部命中行，可继续翻页或清除搜索 |
| 排序和筛选 | 点列名切换排序。依次点多列可按优先级排序，点表头漏斗可按类型设置条件。点「重置表格查询」清除表内条件 |
| 核对站点的告警数 | 在[站点排名样例](tests/fixtures/site-alarm-breakdown.dari)里，点柱子或告警条数可逐页查看原时间窗内的事件。点站点名可打开档案，再看当前告警。详见[两条路径的区别](doc/dari-interaction.md#从站点对比追到物理链路) |
| 核对交互 | 展开结果卡下方的「查看交互能力」，可区分基础操作、自动推导、显式声明和不可用原因 |
| 按图中类别筛选明细 | 在同一条回答中展示按告警级别统计的饼图和同范围的告警明细。点击「重要」后用「查看明细」定位表格，还可以在重要告警中搜索。点击其他类别切换，用「清除筛选」恢复。环形图和普通柱状图也支持此操作 |

原始明细经过多条至多匹配一行的关联，且仍能核实主表身份和稳定排序时，可以全量分页和搜索。分组汇总、可能增加行数的关联和 `top(N)` 等结果只在已返回的行内操作，默认每页 25 条。部分交付时表头标明范围和已知总数。分类图只联动原始维度、查询范围及参数一致且可回查的明细表。

日期重查、下钻、档案与服务端明细翻页依赖 IC 的本地 SQLite 执行池和有效会话。动作有效期最长 30 分钟，重启后需要重新提交。范围过大可能触及主查询行数上限，可缩短查询日期。

### 表头和枚举的中英文显示

[告警示例](tests/fixtures/alarms-localized.dari)直接投影 8 个字段。查询稿保留筛选、排序、时区和列顺序，省去中英文对照表。分页表跟随 DSH 界面语言，切换语言保留页码、选区和列设置。复制和 CSV 使用当前显示名称。原始查询值、告警名称、位置、设备标识和作者写的正文保持原样。

| 配置位置 | 适用范围 |
|---|---|
| 表格放大视图里的列显示名称 | 当前表格的用户改名优先 |
| 查询稿的 `spec.labels` 和 `spec.value_labels` | 独立覆盖表头和整列枚举映射，切换语言保留作者指定的文字 |
| [模型发布的字段名称](vendors/lab-ontology/icloud_model/src/lib.telora)和 [枚举描述](vendors/lab-ontology/icloud_model/src/typed/classifications.telora) | 用数据集公开名称与来源字段匹配，使用枚举类型的中英文描述。改投影别名仍能识别 |
| [IC 展示知识](vendors/lab-ontology/icloud_model/presentation/README.md) | 补齐其他直接投影的双语表头和枚举，按字段应用倍率、单位、精度和时间规则 |
| 未配置的字段与枚举 | 沿用投影名和原值。派生字段可在查询稿中命名 |

模型保留 9 个既有告警字段定义。[存储设备示例](tests/fixtures/storage-presentation.dari)使用独立展示知识。查询返回原值，字段展示层根据单位区分百分数与比例，在表格中补齐单位并保留小数位。DSH 插件的 `dari.locale` 可设置交付原文的默认表格语言，支持 `zh-CN` 和 `en-US`。已交付的原文不随界面语言重写。

默认 IC 部署需要 Python 3.10+ 和 PyYAML 6。部署时从现有 YAML 编译并校验 `ic-model.presentation.json`。它必须与旁边的 WASM 摘要一致。显式设置 `IC_PRESENTATION=0` 可仅使用模型内置标签。用 `just compile-presentation <模型路径>` 单独验证运行包，用 `just test-presentation <模型路径>` 检查原稿生成结果、离线预览和模拟问数。只有需要重新从 `doc/metadata` 提取时才执行 `just presentation <模型路径>`，它会覆盖生成目录内的受管文件。

原始资料 `doc/metadata/` 和生成的预览 `doc/presentation/` 仅存放在本地。重新生成前先备齐原稿，完整核验还会读取生成结果。常规部署和 `just compile-presentation` 使用已入库的展示知识，详见[展示知识工具说明](scripts/presentation/README.md)。

### 配置对话里的图表和表格

点击趋势图标题右侧的齿轮打开「图表设置」。卡片和放大图共享设置，每张图在当前浏览器标签页内单独记忆。设置即时生效，保留选点、缩放和已有明细。点击「恢复默认」只重置这张图的显示设置。

| 选项 | 操作 |
|---|---|
| 数值标签 | 自动、仅末端、最高和最低、逐点显示、无。极值按每条曲线在当前可见区间内的有效数据计算。相同极值取首次出现的位置，密集标签自动避让 |
| 坐标轴和图例 | 单独开关 X 轴标签、Y 轴标签、网格线和图例。X 轴可自动排布、水平、斜排、换行或交错两行 |
| 提示框 | 沿轴查看多个系列，或切换到单个数据点。关闭提示框后仍可点击数据点查看明细 |
| 下载图片 | 将当前图表导出为 PNG，沿用可见区间、系列、标签和图例设置，排除鼠标悬浮提示 |

分页明细使用 `dataseer-ui` 的 `TableView`。在「表格设置」里可隐藏列、冻结首列、复制或下载本页，拖动表头的手柄可调整列顺序和列宽。点击页码跳到指定页，点击「放大表格」查看和编辑显示设置。翻页失败时保留上次成功显示的页面。

新版交互表默认每页 25 行，可切换为 10、50 或 100 行。列条件与搜索、图表筛选共同生效。可导出当前页、选区或全部匹配行。服务端分页表覆盖完整查询，预览表仅操作收到的行。对多图和多表的要求见 [图表和表格交互约定](doc/dari-interaction.md)。

对话图表和表格均隐藏调色板。IC 默认使用 Classic 配色。首次显示交互结果时，客户端按深浅模式从旧版 `dataseer-ic` 偏好复制字体、字号、圆角及线宽到 `dataseer-ic.classic`，保留旧记录，跳过旧主色和色板。已有的 Classic 设置及图表显式声明的颜色继续生效。后续宿主可通过 `themePreferences(window, theme)` 的 `current()`、`save(patch)` 和 `reset()` 接入对话修改。当前尚未注册对话指令。

业务默认值集中在 [runtime/dsh-theme.json](runtime/dsh-theme.json)。在构建或部署前设置环境变量 `DSH_THEME_FILE` 可改用另一份 JSON 文件，路径相对于仓库根目录。配置随交互客户端打包，修改后需重新构建并部署。直接使用 UI 适配器时也可以通过 `mount(..., { theme })` 的第五个参数传入相同结构。配置只控制 DSH 交互卡。

| 配置 | 用途 |
|---|---|
| `preferenceKey` | 每个业务使用不同的标识，如 `dataseer-ic`。按业务和深浅模式隔离主题偏好，省略时只使用配置中的样式 |
| `light`、`dark` | 各自可配置操作主色 `primary` 和曲线色序 `palette`。使用六位十六进制色值，色序包含 3 至 64 色 |
| `fontFamily`、`fontSize`、`axisFontSize` | 本机字体栈、正文字号 12 至 18、坐标轴字号 10 至 18 |
| `radius`、`lineWidth`、`pointSize` | 控件圆角 0 至 16、曲线宽度 1 至 4、数据点大小 4 至 12，单位均为像素 |

### 从日均值查看设备或站点明细

将示例稿件中的日期和租户换成当前工作区的取数范围，保留原始日分桶键，按普通稿件提交。DSH 根据折线图的 `value` 字段识别指标，无需额外交互语法。

| 示例稿件 | 关键字段 |
|---|---|
| [站点 CPU](tests/fixtures/site-cpu.dari) | 保留站点 ID，按 `avg(k.device_cpu_sample)` 计算均值 |
| [站点内存](tests/fixtures/site-memory.dari) | 同时返回两组均值与计数，图表选择 `$.reading` 时使用内存采样，选择 `$.cpu` 时使用 CPU 采样 |
| [存储内存单线趋势](tests/fixtures/storage-memory.dari) | 按自然日查看存储内存日均值、有效样本数和去重设备数，可回查存储设备与光纤交换机档案 |
| [设备分类内存](tests/fixtures/class-memory.dari) | 按 `d.device_class` 分组，用中文标签显示。切换为 CPU 时将 `value` 改为 `$.cpu`，同步调整图题 |
| [设备分类内存按站点展开](tests/fixtures/class-site-memory.dari) | 沿用设备关联站点的路径，按设备分类统计。在稿件中指定 `ic::SITE`，点开某天的交换机即可查看各站点的贡献 |

最后一份示例中的主查询已从采样关联到设备和站点。删除下列声明，点选后可选「按设备」或「按站点」，选定后才查询明细。保留声明则直接按站点查询。把目标改成 `ic::NETWORK_DEVICE` 可直接查看设备。

```text
interaction! {
    on daily.memory {
        drill_down(by: ic::SITE);
    }
}
```

`on` 必须对应图中的数据绑定和数值字段。目标不存在、关系不在主查询中或同一指标声明冲突时，检查回执会标出位置，保留主图并停用该动作。声明不能补充关联或改变筛选条件。详见 [DSH 下钻设计](doc/dsh-drill-design.md)。

切换日期或系列后，单目标或优先目标直接刷新明细，多个无优先级的目标可重新选择分组。关闭明细保留选点和缩放。每个指标独立统计有效采样，零值计入，空值忽略。设备和站点下钻每页最多展示 110 组，超过时可继续翻页。会话结束、动作过期或数据变化后，需重新提交原稿件。

### 仅验证折线图交互

例如下面的本地表可以验证两个系列和百分比的显示。将内容保存为工作区内的 `.dari` 文件，按普通分析稿提交即可。

```text
data rows = table([
  {day:"12-03", site:"甲站", cpu:Ratio(0.724)},
  {day:"12-03", site:"乙站", cpu:Ratio(0.594)},
  {day:"12-04", site:"甲站", cpu:Ratio(0.8418)},
  {day:"12-04", site:"乙站", cpu:Ratio(0.638)}
]);
answer tree! { Answer [
  LineChart(data=rows, spec={title:"站点 CPU 使用率", x:$.day, series:$.site, value:$.cpu})
] };
```

交互设计的背景材料包括[自动推导与显式声明](vendors/dataseer-ui/docs/dari-interaction-design.md#rules)和[图表联动与下钻体验](vendors/dataseer-ui/docs/interaction-experience.md#experience)。本项目的构建和验收见本节、[DSH 下钻设计](doc/dsh-drill-design.md) 和 [图表和表格交互约定](doc/dari-interaction.md)。

## 考核

用 `mise exec -- just run-exam 10922` 在前台启动考官 DSH。其 Web profile、运行状态和登录 URL 保存在 `.deploy/exam/10922/dsh`，运行时使用与考生 DSH 相同的版本和仓库补丁。启动后可用 `touch .deploy/exam/10922/dsh/.ctrl` 重启。

考官在 DSH 中使用 `@local/dsh-plugin-exam`。题库由 `exam` 子模块维护，考务纪律和澄清规则见 [考官须知](exam/考官须知.md)。

### I 系列交互能力测评

[I 系列](exam/questions/README.md)共 35 题 37 问，包括 14 个反向案例。运行 `just plan-i-exam` 用真实考官解析器检查派发内容。用 [DSH 隔离试跑](tests/interaction-exam/README.md) 在 Chromium 中回放 15 份基准稿，检查分页、选点、权限范围、失败保留和追问草稿等行为。试跑不向模型发问，正式作答另按[五维复核规则](exam/docs/interaction-score.md)评分。

### P4 与 P5 真实模型与浏览器复核

[P5 同题复考](doc/p5-real-model-assessment.md)记录了企业简称解析、从告警连续追问到对端、双趋势交互预检的实测结果，并列出模型首稿与交付成品之间的差异。

[P4 实测记录](doc/p4-real-model-assessment.md)对照了模型首稿、交付清单、浏览器点击和独立查询，包含站点历史告警、对象跳转、双趋势改期与失败案例。使用独立考官[分组复跑这 10 题](tests/interaction-exam/questions/P4/README.md)。题目依赖固定的 IC 数据快照，单独统计。

### 独立考官

先启动本机考生 DSH。在终端把 `PORT` 设为考生端口，再运行下列命令。前台进程由 `watchexec` 管理，CLI 通过同一部署目录中的 Unix 套接字连接。需要 Linux 的 `flock`。

```sh
mise exec -- just exam-service "$PORT"
```

另一个终端使用相同的 `PORT`。每次调用输出 JSON，失败返回非零退出码。

```sh
just exam "$PORT" create s1
just exam "$PORT" enqueue s1 _OPENING D2-014 D6-001
just exam "$PORT" advance s1
just exam "$PORT" wait 60
```

按每次回执的 `pending` 逐项处理。入队只追加任务，首轮 `advance` 派发开场白。题号用正式文件名去掉扩展名，周回归清单使用其中引用的正式题号。

- `Completed` 表示本问结束。再次运行 `advance s1` 派下一问，直到 `decisions` 返回 `progress: finished`。
- `Clarification` 带有相对 `exam/` 的题目路径。只按「可澄清点」回答，使用返回的待办 ID 和每个问题的 ID。示例为 `just exam "$PORT" answer s1 "$ITEM_ID" '{"unit":"按十进制换算"}'`。
- `Approval` 需要考官审核后执行 `just exam "$PORT" approve s1 "$ITEM_ID" Allow` 或选择 `Reject`。
- 没有待办时继续 `wait`。用 `list` 查看会话和剩余队列，用 `report s1` 生成逐问统计报告。用 `help` 查看其他命令。

多会话可沿用插件的决策格式，例如 `just exam "$PORT" decide '{"items":{"s1":{"kind":"Advance"},"s2":{"kind":"Follow"}},"timeout":60}'`。决策默认立即返回，`wait` 默认等 60 秒。等待不阻塞其他 CLI。批量决策若有失败，先核对各项回执，避免重发成功项。

用 `touch "${DEPLOY_ROOT:-.deploy}/$PORT/exam-service/.ctrl"` 重启考官。重启后从本地进度恢复队列和派发记录，向考生重新订阅待办。考生登录链接更换后也要重启考官。若 `list` 返回 `retryAdvance: true`，用 `advance` 复用原请求 ID 重试。已有会话可用 `attach` 接入，再通过 `decide` 发送 `Follow` 关注，接入前的派题记录不计入本服务报告。

运行 `just test-exam-service` 可在 `TMPDIR` 中用模拟 DSH 验收。

### 数据生成

配套数据由测评子模块生成，读取选定模型版本发布的 JSON 契约：

```sh
just generate-data 10924 --anchor-utc 2026-11-25T02:44:00Z
```

生成器在发布前执行逐题数据覆盖检查；固定日期题需选择覆盖题面的窗口。题目、场景与工具的维护说明见 [测评仓库](exam/README.md)，抽取来源与边界见 [迁移记录](exam/MIGRATION.md)。数据库、轨迹和测评记录放在 `.deploy/` 或外部目录，不进入 submodule。

## 编辑器（LSP）

`.dari` 的补全、诊断与定义跳转由 `scripts/dari-lsp.sh` 提供。Helix 的 `~/.config/helix/languages.toml` 指向它即可：

```toml
[language-server.dari]
command = "/absolute/path/to/dataseer-ic/scripts/dari-lsp.sh"

[[language]]
name = "dari"
file-types = ["dari"]
roots = ["dari.json", "package.json", ".git"]
language-servers = ["dari"]
grammar = "dari"
```

LSP 以打开的文件为准，向上找到最近的 `dari.json` 作为工作区，读其中的 `model`；`DARI_LSP_ROOT` 可强制指定工作区。`DARI_LSP_MODEL` 可强制指定模型，`DARI_LSP_DEPLOY` 可指定运行时所在的部署；工作区在 `.deploy/<端口>/dsh/demo-ws` 下时自动用同一个部署的运行时。模型缺失时 LSP 仍会启动，模型相关检查退化为 `model-unavailable` 诊断。

## 目录约定

```text
.deploy/<port>/dsh/       部署与运行状态：DSH_HOME、demo-ws 工作区、run.sh、token
.deploy/<port>/exam-service/    独立考官的队列、套接字、重启文件和报告
.deploy/runs/             跑批记录（每轮一份 markdown）
```

`.deploy/` 整体被 `.gitignore` 排除，跑批记录也不入库。

## 环境变量

| 变量 | 作用 |
|---|---|
| `DEPLOY_ROOT` | 部署根目录，默认 `$PWD/.deploy` |
| `DARI_DOMAIN` | 领域标识，默认 `ic`，写进 `dari.json` |
| `DARI_REPO` | 插件来源仓库，默认 `vendors/dari` |
| `DARI_INTERACTIVE_CHARTS` | `deploy` 默认值为 `1`。设为 `0` 或显式指定非空 `DARI_REPO` 时部署普通 Markdown 客户端，保留原图与附件 |
| `TELORA_BIN` | 编译模型用的 telora，伞内固定用 `vendors/telora/target/release/telora` |
| `DSH_CMD` | 覆盖启动 dsh 的命令，默认用 `runtime/` 里锁定的版本 |

## 子模块

子模块通过父仓库 gitlink 固定提交。首次获取和复现当前版本：

```sh
git submodule update --init --recursive
```

升级时在子模块的工作分支完成改动与验收，经授权提交后，再在父仓更新对应 gitlink。`exam` 的题目、数据生成与模型契约需要联合核对。

`just build-model` 会先用 `vendors/telora` 重新编编译器，再编模型，保证编译器与插件运行时 ABI 一致；不要用系统里其它版本的 telora 编产物。
