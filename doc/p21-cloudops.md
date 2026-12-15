# P21 虚拟化网络运维

## 本地复现

在伞仓库根目录使用与 P18 相同的 Linux 工具链和依赖。需要 Node 26、已构建的 vendors/telora/target/release/telora 和 telora-run，以及 UI 测试的 Chromium。编译器可通过 `just telora` 构建。

- `just test-cloudops` 独立编译 CloudOps，检查 Telora 图查询、合成数据、P19 证明、P20 搜索和浏览器下钻。
- `just cloudops-report cloudops.html` 重新生成离线交互样例。数据为内置合成快照，HTML 中包含所有参与明细，仅供本例使用。
- `just baseline test json` 同时回归 IC 和 CloudOps。`just baseline assets json` 另验 IC 下钻与展示资产。
- `just test-cloudops-live` 是单独的付费测试。需事先获得授权，通过已有 DeepSeek 凭据使用 Flash。仅发送合成问题、公开目录和工具约束，最多三次。不向提供方传递记录、计划、结果或用户数据。

## 从问题到结果

`scripts/cloudops.mjs` 的 openCloud 由宿主传入快照、租户、UTC 结束时间和策略。tool 接受 discover、plan、submit。模型仅选择公开目标，可以同时选择多个。错误目标返回允许列表。提交令牌在会话内使用一次。直接 API 的 plan 和 submit 还可用于调试完整证明。计划绑定策略、数据和受信规则，提交时重算并比对。

1. N 层的 cloudops_model/src 使用独立 Telora 注册表发布八类实体、租户复合身份、关系和计数。cloudops/transform 输出参数化查询。测试将真实的 VM 到宿主机关系查询放入租户隔离的 SQLite 快照执行。预览上限为 500，不能直接用这批预览行当分母。
2. N 层的 snapshot.mjs 校验引用与驻留区间，domain.mjs 发布已审查的 SQLite 运算。约定网卡归属、宿主的集群和容量在观察窗内稳定。驻留为左闭右开，有采样却无法定位或驻留重叠均拒绝。当前台账为宿主提供的快照，与历史采样时点区分。
3. 平台 relational-composition.ts 按受信模板中的端口引用建立依赖，以 P20 搜索和复验。每个选中端口只物化一次，检查分母身份，结束或报错均回滚临时表。P19 证明 CPU 均值与阈值的粒度转换。物理 SQL 与声明语义的一致性由领域测试检查。SQL 模板是受信代码，不能由用户或大模型提供。
4. X 层示例策略在 examplePolicy。用户确认的组合题采用 80% 和 1% 严格大于。其他演示默认值可由宿主替换。低利用按当前运行、至少 4 vCPU、七天都有有效 CPU 且各集群日均均低于 10% 判断。健康度按当前运行率 40%、当日 CPU 达标率 30%、当日网络达标率 30% 计算，任一分项缺失则留空。其下钻分别给出台账、CPU 和网络成员。

## 验收索引

| 题目 | 可发现的目标 | 计算约定 |
| --- | --- | --- |
| V01–05 | inventory、daily、high | 空集群数量为零，运行率为空。先算虚机日均，再对虚机等权。可按点下钻 |
| V06–10 | host_load、high_config、lossy、comparison、ranking | 当前网卡数和磁盘容量单独计算。网络吞吐为每网卡有效字节总量乘 8 除以时长之和，再按虚机求和。排行只列有有效 CPU 样本的宿主 |
| V11–15 | host_load、nic_day、daily、low_use | 资源分配取当前全部配置，丢包按每网卡丢弃数之和除以尝试数之和，CPU 加权用当前 vCPU |
| V16–19 | moves、before_after、history、location | 连续且宿主改变的驻留段生成迁移事件。迁移前后各一小时，裁剪到相邻驻留段与观察窗 |
| 综合题 | joint、health | 按各自分母计算。当前台账不可用于回填历史集群 |

例中 2026-12-14 的 A 集群有三台有效 CPU 虚机。x 日均 90%，最高网卡丢包率 2%，命中。y 日均 82%，丢包率恰好 1%，未命中。z 日均 88%，没有正发送量，判定未知。结果 1/3。x 在迁移边界的 70% 采样计入 B 集群。前一天 x 的同一网卡两段丢包分别为 2/100 和 0/900，合计 0.2%。独立 JavaScript 对照测试再生成 150 台虚机，检查空值、不等样本量和多网卡情况。

## 复用边界

P19 的粒度检查和 P20 的搜索、剪枝、共享与复验可以跨域复用。IC 现有的站点、设备、租户入口和专用交互绑定没有移植到 CloudOps。历史与组合指标由受信 SQLite 适配器执行，未通过 DARI 语言编译或挂载生产 DSH。模型测试验证公开目标选择，本地宿主负责规划和执行。尚未覆盖生产云连接、Kubernetes、网卡重新挂载和跨域身份映射。
