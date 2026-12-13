# RFC 0004 · 对话中图表和表格的交互约定

2026-12-13 · 适用于 dataseer-ic、DSH Web 与 IC SQLite 工作区。沿用 [RFC 0003](0003-dsh-interaction.md) 的交付通道和原文回退机制。

## 1. 谁决定一项操作能否使用

| 操作 | 负责人 | 依据和范围 |
|---|---|---|
| 排序、列筛选、搜索、分页、选择、导出 | 表格组件和查询服务 | 每张新版结果表默认提供，范围由已交付的查询决定 |
| 图形外观、放大、下载 | 图表组件 | 不访问其他数据。折线图还可选点、比较和生成追问草稿 |
| 全量明细 | 查询服务 | 有明确排序、可补齐唯一键的直接投影及 `truncate`。单表明细和支持的 DeviceBase 查询可复查 |
| 饼图、环形图、柱形图和条形图筛表 | 查询服务推导 | 同一回答、同一数据集、筛选和参数一致，原始分组键可还原，目标表可分页 |
| 设备档案 | 查询服务推导 | 可证明设备身份和名称来源。设备名称只是链接文本，同名不合并 |
| 改期、按设备或站点下钻 | 查询服务推导 | 可验证的日期、原始样本、日分桶、分组和关系。多个目标未指定优先级时由用户选择 |
| 限定目标、设优先级、禁用、指定两层路径、附带告警摘要 | 分析稿表达用户意图 | 宿主验证后提供动作。大模型只写符号，执行方式由业务实现决定 |

### 表格覆盖范围

- **全量**。在单表可稳定复查的投影上执行 `order_by(...)` 和 `truncate(110)`。原文只保留预览，交互表按完整命中集合筛选、排序和导出。默认每页 25 行，可选 10、25、50、100 行。单次数据库读取最多 500 行，需要扫描的动作在同一读快照内分批执行。
- **结果集**。用户指定的 Top N 保持原本的上限，排序、过滤只作用于这 N 行。已完整返回的汇总表也可在结果内操作。
- **预览**。无法证明查询能完整复查时，显示可操作行数和已知命中总数。不能用当前页或预览里的数量代替全量结果。任意联表、透视和聚合均不承诺全量回查。

列名按点击顺序形成排序优先级。过滤使用列类型，支持文本、数值、空值、多选及日期条件。图表筛选、表头过滤与搜索取交集。不同维度可以同时选中，同一维度切换时替换其旧值。清除一个条件保留其他条件。失败时保留上一次成功的结果。下载全部匹配行时不额外签发设备档案凭据。

## 2. 什么时候写 interaction!

普通清单、普通趋势和可推导的图表联动可省略整个声明。用户指定具体目标时，在 Answer 里给组件一个独立的 `view="..."`。这里的 `view` 标识一个组件，`data` 指向经过检查的远端结果，`on` 后的字段取投影名。

### 同一清单上追加两项业务信息

[完整设备清单样例](../tests/fixtures/device-catalog.dari) 使用 `Table(view="inventory", data=devices, ...)`。点设备名打开档案，按核实的身份读取站点、当前告警总数及最近三条告警名称。

```text
interaction! {
    on devices.name in inventory {
        open_profile();
        navigate(to: ic::SITE, via: ic::DEVICE_BELONGS_TO_SITE);
        action(ic::current_alarms);
    }
}
```

当前 IC 动作目录提供 `ic::device_profile`、`ic::device_site`、`ic::device_tenant`、`ic::current_alarms`。租户路径可写 `navigate(to: ic::TENANT, via: ic::DEVICE_BELONGS_TO_TENANT);`。这些信息在同一档案中只读展示。不接收查询文本、自定义函数、URL 或写操作。关闭某个视图的档案可用 `open_profile(mode: off);`。

### 指定图表和明细表

[告警示例](../tests/fixtures/linked-alarm-overview.dari) 把级别饼图限定到指定表格，资源类型柱图省略声明，自动匹配。三个组件属于同一条回答。

```text
interaction! {
    on categories.level in severity_chart {
        filter(target: alarm_rows.severity);
    }
}
```

`level` 和 `severity` 可以使用不同别名，必须追溯到同一原始维度。选「重要」后可继续选「PON 网元」并在明细搜索。表格缺失、仅保留 Top N、查询范围不同或同名字段来自不同来源时，不联动。只有分布图时不会擅自新建一张明细表。

### 一个查询用于多张图

在 [按设备分类的趋势示例](../tests/fixtures/class-site-memory.dari) 中，主查询已经从网络采样关联设备与站点。可将原声明替换为以下任一规则。用 `in memory_trend` 时需同时为对应的 LineChart 设置 `view="memory_trend"`。

| 规则 | 效果 |
|---|---|
| `on daily.memory { drill_down(by: ic::SITE); }` | 仅按站点查看，省略 mode 等价于 only |
| `on daily.memory in memory_trend { drill_down(by: ic::SITE, mode: prefer); }` | 默认查看站点，保留已核实的其他目标 |
| `on daily.memory in memory_trend { drill_down(by: ic::SITE, mode: off); }` | 关闭指定图在该指标上的下钻，其他图照常推导 |
| `on daily.memory { drill_path(by: [ic::SITE, ic::NETWORK_DEVICE]); }` | 展开站点，再查看该站点下的设备和档案，返回时恢复原站点页 |

局部规则优先。同范围、同一指标的冲突目标会停用该下钻。分类联动中的 `prefer` 只调整明细入口顺序，`off` 排除该目标。语法错误由检查阶段报告。语义或宿主能力不匹配时保留主结果，可查看回执中的警告。

## 3. 计算口径与凭据

- 网络、存储、服务器和 PON 的已支持日均 CPU、内存趋势按选点保留原时间窗口、过滤、分组、租户与样本列。样本均值按非空样本加权。先求设备日均再求均值的口径按设备等权。例如两台设备日均分别为 80% 和 40% 时，等权结果为 60%，与采样次数无关。
- 改期需能定位同一时间列的首日零点及末日次日零点，保留时区，仍受原始行数限制。各图独立改期。重复分类名称无法唯一确定分组时停用相关下钻。单纯展示的比值、最大值、峰值和业务因果关系没有通用下钻规则。
- 站点或设备明细按均值、身份和租户稳定排序，每页最多 110 组。用户可继续翻页。返回上一层恢复原来的站点页。前后页、子层和档案都以短期凭据定位，浏览器不提交租户、设备主键、偏移量或查询计划。
- 服务端按会话、交付、组件、数据及模型状态复核。主服务重启、动作过期或相关文件变更后，应重新提交查询。历史交付保留原文。追问只生成草稿，不代发。

## 4. 如何知道操作来自哪里

每次交付按实际可用的图表和动作生成 `manifest.version = 1`。每个 block 列出动作来源 `default`、`inferred`、`declared`、可用范围和不可用原因。模型从提交回执获取摘要，用户可展开「查看交互能力」。[入口配置](../runtime/interaction.json) 的 `capabilitiesVisible` 控制说明的显示，修改后重新构建。说明本身不授予权限。

- [语言检查与作用域](../vendors/dari/packages/dari-core/src/compiler.ts)
- [联动依据](../vendors/dari/packages/dari-core/src/category-links.ts)
- [表格执行](../vendors/dari/packages/dari-model/src/table-page.ts)和[下钻执行](../vendors/dari/packages/dari-model/src/device-query.ts)
- [动作清单及业务目录](../vendors/dari/packages/dari-model/src/interaction-manifest.ts)
- [DSH 界面](../vendors/dataseer-ui/apps/dsh)和[模型帮助](../vendors/dari/packages/dsh/dsh-plugin-dari/src/help/delivery.md)

## 5. 验收

| 测试入口 | 正向覆盖 | 反向覆盖 |
|---|---|---|
| `just test-interaction` | 语法、编译、回执、混排组件、表头、图表联动、站点返回和明细续页 | 无效声明、跨会话请求、冲突动作、旧响应晚到、单张组件降级 |
| `just test-device-drill <ic-model.wasm 路径>` | 临时 SQLite、七类设备、110/111/221 分页边界、设备等权、分类和列条件叠加 | 同名设备、错误租户、不匹配筛选、Top N 范围、跨批次并发更新 |
| 隔离 DSH | 在新测试会话交付上面的样例，验证分页、筛选、导出、下钻和恢复 | 日常 DSH 不加载试题、示例消息或预置草稿 |

交互只作用于同一条回答中已验证的组件。通用跨域关系、多跳图遍历、通用聚合归因及任意时间粒度切换仍需各自的模型依据和验收。
