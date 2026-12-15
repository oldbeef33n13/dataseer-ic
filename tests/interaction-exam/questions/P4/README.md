# P4 补充题 · 复跑说明

[实测记录](../../../../doc/p4-real-model-assessment.md)和[独立考官](../../../../README.md#独立考官)配套使用。主考 8 题 10 问，另有 2 道对照题。此组依赖 2026 年 12 月的本地 IC 快照和告警 #8611，不参加通用题库的数据生成，也不改变 I 系列的评分。

选独立考生端口，把 `PORT` 设为该端口。准备好该端口的 IC 模型、只读快照和模型登录配置，启动考生 DSH 及 `just exam-service "$PORT"`。在伞仓另一终端执行下列命令，每批使用新的会话名。会话工作区应能解析到该考场的 `dari.json`。

```sh
for name in alerts sites trends follow; do
  just exam "$PORT" create "$name"
done
just exam "$PORT" enqueue alerts _OPENING P4-001 P4-002 P4-008
just exam "$PORT" enqueue sites  _OPENING P4-003 P4-004
just exam "$PORT" enqueue trends _OPENING P4-005 P4-006
just exam "$PORT" enqueue follow _OPENING P4-007
just exam "$PORT" advance alerts sites trends follow
just exam "$PORT" wait 60
```

按[考官须知](../../../../exam/考官须知.md)处理每次待办。只回复考生问到的澄清点，在某会话完成当前问后单独 `advance` 该会话。007 的两次追问由考官依次派发。最后一次也需推进到 `finished`，然后执行下列命令。

```sh
just exam "$PORT" report alerts sites trends follow
just exam "$PORT" create fullsite
just exam "$PORT" create synced
just exam "$PORT" enqueue fullsite _OPENING P4-009
just exam "$PORT" enqueue synced _OPENING P4-010
just exam "$PORT" advance fullsite synced
```

对照题收卷后用 `just exam "$PORT" report fullsite synced` 单列结果。复考也另开会话。CLI 输出包含计时和异常，按[打分细则](../../../../exam/打分细则.md)复核业务结果。只认成功交付给用户的稿件。检查时分开记录以下各项。

- 首稿、各次预检、最终交付中的声明和动作来源。002、004 需要显式限定，其他题不需要。
- 按「交互复核」实点。截图和请求记录应能区分图、表、时间范围与分页。007 的对象导航和文字回答分别记录。
- 在同一快照复算事件数、站点归属、端口两端、按时间分桶的均值和有效采样数。数据版本变化时重新计算基准。
- 所有原稿、报告和浏览器证据留在本地 `.deploy/`，避免把会话标识和访问凭据放进仓库。

`just test-exam-service` 可离线检查混排顺序、追问和题面隔离，不调用真实模型。
