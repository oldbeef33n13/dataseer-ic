# G11 宿主接入与业务定义发布

## 设计计划

1. 通过 DSH 插件 apply 入口按部署配置启用。宿主将真实会话 ID 与一个授权域、租户、快照和只读发布库绑定。工作区及模型均无管理入口。保留 G10 编程接口。
2. 由管理员在宿主外使用 just 校验、发布、查询历史、切换、回滚和停用。定义内容按 SHA-256 存档。SQLite 事务按域检查预期代次并追加历史，回滚重新分配代次。库中不保存快照、租户凭据或明细。
3. 按调用检查启用版本，切换时重新装载定义，取消旧引用。审批完成后再核对会话和代次。失效配置、停用、读库异常或授权不足时拒绝读取，不回落旧版。
4. 使用本地 DSH rc.5 服务、真实会话、工具注册和审批事件做离线验收。测试允许、拒绝、取消、禁用审批、发布冲突、损坏定义、回滚与会话隔离。终端应答器代替线上用户，合成数据不触发外部模型或在线部署。

## 交付的管理入口

管理员通过 `just definitions` 维护本地 SQLite 发布库。域名对应 N 的 id。每次发布、切换、回滚或停用都会生成一个新的代次。代次按域递增，首次操作的预期代次为 0。N 和 X 自身的版本描述业务定义，代次记录哪次发布正在使用。回滚到相同业务版本仍会使原来的查询和审批失效。

| 操作 | 参数顺序 | 结果 |
| --- | --- | --- |
| check | N 文件、X 文件或 `-`、验收输入 | 编译并执行公开目标，返回目标列表和定义摘要 |
| publish | 发布库、域、预期代次、已核对的摘要、N 文件、X 文件或 `-`、验收输入 | 复验内容与输入，事务内核对代次后启用 |
| history | 发布库、域 | 按代次倒序列出动作、时间和摘要 |
| rollback | 发布库、域、预期代次、较早代次、验收输入 | 复验历史内容，新增回滚记录 |
| activate | 发布库、域、预期代次、已发布的目标代次、验收输入 | 切换到另一个已发布版本，也可用于停用后的恢复 |
| disable | 发布库、域、预期代次 | 停止后续查询，保留历史 |

### 验收输入和部署快照

验收输入是受信 JSON，含 `tenant` 和 `data`，可选 `permissions`、`bindings`。省略权限即没有额外授权。时间指标需要传入 `since` 与 `until` 等声明依赖的参数。示例使用 [合成台账样本](../examples/extensions/support.case.json)。管理命令只读取以上四个字段。业务预期值由 `just test-definition-packages` 的声明式测试核对。管理命令的 check 负责可编译、可执行和数据完整性验证。

部署快照只包含上述 `data` 对象。宿主从部署配置独立取得会话、租户和权限。管理员在只允许受信进程写入的目录维护发布库和快照。建议将完整的新快照写入临时文件，完成后原子替换。发布库只保存 N/X 内容与发布历史，不复制验收样本或部署快照。不要将客户明细、密码或连接串写入公开定义。生产只读进程和管理写入进程应使用分离的文件权限。

### 本地演练

以下命令为使用合成台账的独立 Bash 演练。执行目录为伞仓根目录。命令中的摘要来自前一步校验。真实发布前应核对候选版本、定义和验收结果。

```bash
set -euo pipefail
umask 077
work=$(mktemp -d)
store="$work/releases.sqlite"
n=vendors/lab-ontology/icloud_model/ledger.json
x=examples/extensions/operations.json
g=examples/extensions/support.case.json
digest() { node -p 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).digest'; }
first=$(just definitions check "$n" - "$g" | digest)
just definitions publish "$store" inventory 0 "$first" "$n" - "$g"
second=$(just definitions check "$n" "$x" "$g" | digest)
just definitions publish "$store" inventory 1 "$second" "$n" "$x" "$g"
just definitions rollback "$store" inventory 2 1 "$g"
just definitions activate "$store" inventory 3 2 "$g"
just definitions disable "$store" inventory 4
just definitions history "$store" inventory
```

摘要按解析后的 JSON 内容计算，键顺序变化也可能产生新的摘要。摘要校验用于发现无意修改，不提供签名或管理员身份认证。发生 `RELEASE_CONFLICT` 时先查 history，重新核对变更。不能自动覆盖另一位管理员刚刚发布的版本。历史内容校验失败时拒绝切换。回滚只恢复业务定义，历史数据不随之恢复。

## 真实宿主配置

通过插件加载器在专用 profile 中设置 `definitionAccess`。下面为配置片段，其中的会话 ID、路径和租户均为示例。不能放进模型可改写的工作区配置。每个会话 ID 绑定一个域，重复配置会报错。新增会话授权需更新宿主配置并重新装载插件。更换同一域的发布代次无需重启插件。

```yaml
- insert:
    - id: published-definitions
      name: '@local/dsh-plugin-dari'
      config:
        definitionAccess:
          - sessionId: 'replace-with-authorized-session-id'
            domain: inventory
            store: /srv/dataseer/definitions/releases.sqlite
            snapshot: /srv/dataseer/definitions/devices.json
            tenant: demo
            permissions: []
            bindings: {}
            preview: 50
```

此模式只注册 `dari_domain`，没有管理工具或旧查询入口。未配置时继续使用原有插件。通过 `discover` 发现目录，`plan` 产生计划或待确认问题，`decide` 使用批准后的口径，再以 `check`、`submit`、`summarize` 和 `drill` 完成复核、取数、总结及下钻。

每次工具调用和审批返回时重新检查版本。缓存依据包括代次、定义摘要和快照文件元数据。快照发生变化时重开数据库。发布停用、读取失败或授权不符均会拒绝执行。已经交付的内容不会被追溯删除。快照变更检查依赖本地文件系统元数据，不用于检测恶意篡改。回执中的 `rules.release` 保存发布代次和内容摘要，`snapshot` 指向当前数据版本。已开始执行的同步查询不能被跨进程强行中断。

## 验证方式与范围

- `just test-definition-releases` 使用临时数据库覆盖管理命令、并发代次冲突、摘要变化、定义损坏、权限不足、停用和恢复。已接入工程基线。
- `just test-definition-host /absolute/path/to/node_modules` 依赖真实 DSH 0.2.2-rc.5 模块、构建后的 DARI 插件、UI 的 React、esbuild 和 Playwright。可用 `DATASEER_UI_CHROME` 指定独立测试浏览器。
- 测试启动真实 Cordis 上下文，使用 DSH 的会话、会话投影、原生执行器、工具注册和审批服务，在打开的 turn 内发送合成工具调用。Chromium 运行 DSH 发布包中的审批面板、卡片和按钮处理函数，自动点击拒绝和允许一次。测试桥替代远程连接、槽位容器与基础视觉控件。禁用、取消与发布竞争使用程序化测试条件。9 次审批申请与结果的 ID 逐一匹配。
- 此次没有使用客户数据、线上模型、完整 Web 登录或生产账户，没有改变现有 DSH 启动配置。管理入口为命令行，未交付独立管理网页。
