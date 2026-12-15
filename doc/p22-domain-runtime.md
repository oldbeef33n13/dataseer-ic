# P22 业务本体注册与统一执行

## 本地验收

使用 P18 的 Linux 工具链、已安装的 DARI 依赖和已编译的 IC 模型。在伞仓库运行 `just test-domains`，运行 `just test-cloudops` 验证原生清单与报表。用 `just cloudops-report cloudops.html` 生成合成样例。完整回归分为 `just baseline test json` 和 `just baseline assets json`。

| 接入 | 入口 | 能力与物理后端 |
| --- | --- | --- |
| IC | scripts/ic-publication.mjs | 四个网络台账目标。已有 Telora 模型证明、DARI 检查、SQLite 分页、贡献者计数复核 |
| CloudOps | scripts/cloudops.mjs 的 cloudPublication | P21 目录、历史归属、组合占比和健康度。P20 搜索与 SQLite 模板检查，CPU 目标附 P19 证明 |
| 容器样例 | tests/fixtures/container-domain.json | 一个快照清单，按 Pod UID 去重约束，按命名空间统计就绪率。缺失就绪值计入分母，未就绪。无 Kubernetes API 依赖 |

## 添加业务域

对于已经能用关系运算表达的业务，先由本体发布者准备受信清单和数据。清单中 tables 描述列与租户内身份，catalog 是允许发现的目标，definition 给出受信运算、前置许可和不可损失条件，details 和 keys 描述明细来源和分组键。不同分项可以用 portKeys 显式覆盖分组键。数据按表名提供行对象数组，tenant_id 为必需的文本字段。每次打开会话只载入授权租户。清单中的 SQL 需要代码审查，不能来自模型、用户输入或不可信工作区。

以下代码节选自容器样例，完整的三域场景见 tests/domain-runtime.test.mjs。

```js
import {createDomainRegistry} from './vendors/dari/packages/dari-model/src/domain-runtime.ts'
import {snapshotPublication} from './vendors/dari/packages/dari-model/src/snapshot-publication.ts'
import manifest from './tests/fixtures/container-domain.json' with {type:'json'}

const registry = createDomainRegistry()
const data = {pods:[
  {tenant_id:'T1', uid:'p1', namespace:'prod', ready:1},
  {tenant_id:'T1', uid:'p2', namespace:'prod', ready:0}
]}
const remove = registry.register(snapshotPublication(manifest, data))
const session = await registry.connect('T1', ['containers'])
try {
  const {invoke} = session
  const directory = invoke({action:'discover'})
  const plan = invoke({action:'plan', domain:'containers', goals:['online_rate']})
  invoke({action:'check', ref:plan.ref})
  const result = invoke({action:'submit', ref:plan.ref})
  const detail = invoke({action:'drill', ref:result.ref, goal:'online_rate', row:0})
  console.log(directory, result.rows, detail.members)
} finally {
  await session.close()
  remove()
}
```

若已有专用编译器，使用 Publication 接口实现 open 和 compile。compile 必须确定性地产生可克隆的 evidence、步骤、可下钻目标和执行闭包。每个计划在 plan、check、submit 三个阶段重新编译并比较证据。只有 submit 执行闭包。由提供者保证物理约束与语义声明一致，平台无法自动推断任意 SQL 的业务含义。

## 会话和交互

- 域 ID 唯一。更新版本先撤销旧注册，再注册新版本并重新打开会话。撤销使已有引用不可用，宿主仍须关闭会话释放资源。
- 一个计划只能引用一个域。同名目标显式指定域。不同域共用宿主提供的租户标识，不据此推断实体可连接。
- 每次新规划替换待执行计划，提交只生效一次。下钻使用最近成功提交的结果引用、目标和原始行号。展示层排序时保留原行号，避免排序后点到其他分组。
- IC 在连接时固定只读事务，直到关闭。长会话可能延长 SQLite 读锁或 WAL 保留时间，应及时关闭。快照提供者在会话内保存私有内存数据库。大数据集、资源配额和流式返回还需专用实现。
- DSH 插件导出 installDomainTool(ctx, lookup)。宿主按真实会话对象查找已授权连接并负责关闭。submit 和 drill 每次要求单独批准。工具没有加载模块、指定数据库或改变租户的参数。默认插件入口保持原有行为。
- P21 的离线 HTML 在生成时已取回全部合成明细，点击仅展开。它不提供生产授权边界。report() 现在返回 Promise，需要 await。

## 当前范围

本阶段验证统一宿主协议和不同后端的复用。IC 的其他专用查询仍由原工具支持。CloudOps 的历史统计没有转为原生 DARI 查询。容器清单模拟 Pod 快照，没有接入集群。DSH 工具通过注入宿主的测试验证，未在真实宿主启用或部署。
