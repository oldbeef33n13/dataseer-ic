# P18 工程基线与能力盘点

[设计计划](../rfcs/0022-engineering-baseline.md) · [能力清单](capability-inventory.json) · [检查程序](../scripts/baseline.mjs) · [隔离检出](../scripts/baseline-copy.mjs)

## 接手时先看三件事

1. 在伞仓根目录运行 `just baseline`。它检查当前 Git 工作区和清单，不安装依赖、不构建。只装有 Git 和 Node 时可直接运行 `node scripts/baseline.mjs`。
2. 核对仓库和工具差异。主仓的五个直接子模块还包含两个语法子模块。任一子仓只在本机修改，即使主仓指针没变，别人检出的代码也会不同。
3. 看执行记录。清单是人工维护的能力范围，独立于 IC 运行时 discover 输出。某项标记为 passed 表示本次关联的测试套件成功退出。只检查了引用、遇到前序失败或没有选择该套件时，显示 not-run。

## 从干净检出开始

使用 Linux 或 WSL 的 Linux 文件系统，在独立目录运行。全量验收需要 Git、Bash、C/C++ 构建工具、Python 3 和 PyYAML、npm、Playwright 对应的 Chromium 及系统库。Node、pnpm、Rust、just、watchexec 的版本以 [mise.toml](../mise.toml) 为准。Playwright 版本以 UI 的 package-lock.json 为准。浏览器预装在自定义目录时导出 PLAYWRIGHT_BROWSERS_PATH。只有部分交互测试读取 DATASEER_UI_CHROME。

以下命令适用于已经包含 P18 的远端版本。把 IC_REF 设为要验收的远端分支或标签，确保所有子模块有读取权限。

```sh
git clone --recurse-submodules --branch "$IC_REF" https://github.com/oldbeef33n13/dataseer-ic.git ic-verify
cd ic-verify
mise trust
mise install
mise exec -- rustup target add wasm32-unknown-unknown
mise exec -- just baseline strict
mise exec -- just baseline release json > ../ic-release.json 2> ../ic-release.log
```

Rust 使用独立安装包时，为同一编译器安装 wasm32-unknown-unknown 标准库。若尚未安装浏览器，可在独立目录用 `npm ci --prefix vendors/dataseer-ui --no-audit --no-fund` 安装锁定依赖，再执行 `vendors/dataseer-ui/node_modules/.bin/playwright install chromium`，并为验收副本沿用该浏览器缓存。建议在另一个副本准备浏览器，npm 安装时可能改动 UI 命令行文件的执行位。

输出重定向到仓库外或被忽略的 .deploy 下，防止报告本身被判为源码变化。安装步骤需要包缓存或依赖源。命令不会启动现有部署、访问客户数据库或调用收费模型。

## 开发和验收入口

| 命令 | 范围 |
| --- | --- |
| `just baseline inventory` | 只读检查七个递归子模块、文件引用、测试入口、工具版本和未提交状态 |
| `just baseline strict` | 在盘点基础上，要求仓库干净、指针一致、工具和 Wasm 目标库齐备 |
| `just test-baseline` | 临时仓库自测，含错误清单、指针偏移、未跟踪文件、缺失检出、阶段选择及失败传播 |
| `just baseline rebuild` | 在独立副本按锁文件安装依赖，构建 Telora、IC、DARI、插件和 UI，跑核心回归 |
| `just baseline test` | 已有依赖、编译器和模型的开发回归，仍会构建 DARI 与交互制品 |
| `just baseline assets` | 已有模型和依赖时复核导航、明细分页、展示知识和格式化 |
| `just baseline release` | 严格检查后依次执行 rebuild 和 assets，结束时核对源码是否变化 |
| `just test-capability-live` | 单独调用真实模型，产生模型费用，详见 [P16](p16-live-capability.md) |

参数末尾附加 `json` 可取得结构化基线报告，例如 `just baseline inventory json`。日志走标准错误。看 mode、ok、errors、drift、failures、steps 和 capabilities，不能只读 ok。阶段失败返回非零，保留子进程退出码，后续步骤停止。开发模式允许已有源码和工具版本差异。缺子模块、坏清单、运行所需的模型缺失会阻断相应模式。

每个仓库记录 HEAD、上级锁定提交、变更数以及 sourceSha256。该指纹由 HEAD 与按路径排序的本地改动内容生成，用于同一环境下检查副本和检测执行期间的变更。操作系统换行规则会影响指纹。模型另记文件 SHA-256。报告不包含源码内容、对话、密钥或数据库。

## 如何复现未提交的候选版本

```sh
just baseline-copy head > ../head.json
just baseline-copy candidate > ../candidate.json
```

两条命令各创建一个独立临时目录，不改源仓索引或远端。报告中的 dir 是副本路径。head 按本地提交和递归指针检出，可用 baseline 字段判断这份提交是否已有检查程序。candidate 在同样的干净检出上叠加本地变更，校验指纹后再交给使用者。在其 dir 内依次运行 `just baseline rebuild` 和 `just baseline assets`。这两项检查只证明候选源码的表现。

复制前必须有完整且指针一致的子模块。本机未跟踪的普通 md、mjs、ts、telora、dari 和 json 文件会一并复制，其他未跟踪文件需先核对。忽略的依赖、部署目录和展示原稿不会复制。临时副本含本地源码和 Git 历史，请留在本机，验收结束按报告路径清理。此命令不会验证远程对象可访问性。

## 能力范围与剩余风险

| 能力族 | 验证内容 | 仍需独立验证 |
| --- | --- | --- |
| 交互、语言、导航、展示、考官 | 浏览器联动、诊断、身份与分页、双语标签与单位、模拟考官 | 原生宿主、正式考卷、客户展示原稿 |
| P0–P3 | 声明、推导、口径和工具交付 | 第二业务本体 |
| P4–P9 | 贡献者、观测发现、条件与占比 | 任意维度和时间窗口 |
| P10–P11 | IC 关联、部件身份和去重 | 任意实体路径搜索 |
| P12–P15 | 客户口径、版本、评分、提案与确认 | 自动发布、回滚和跨租户治理 |
| P16–P17 | 真实模型场景独立运行，离线验证定向发现和推理 | 大规模模型稳定性与生产成本 |

`just test-presentation-runtime` 使用随仓发布的展示知识。完整的 `just test-presentation` 还需本地 doc/metadata 下的原始 YAML 和 doc/presentation/index.html。原稿校验不能被运行时校验替代。插件的真实 rc.5 激活测试需 DSH_SUBAGENT_MODULE，UI 原生 DSH 另需宿主和夹具，基础回归不证明这两项。

发布前先把各子仓的变更分开复核和发布，再更新伞仓的 Git 指针并纳入新增文件，最后从目标远端重新递归克隆，运行 release 并归档报告。任何一步尚未完成，都要保留候选版本标识。

## 2026-12-15 候选源码复验记录

基底为伞仓 `647b9cb`，在本机克隆七个递归子模块。head 副本干净，但没有 P17 定向发现和 P18 入口。candidate 副本包含伞仓与 DARI、UI、lab-ontology 三个子仓的本地修改。strict 和 release 都在执行任何构建前报告这四处差异。测试使用 WSL、锁定的五项工具、Rust Wasm 标准库、包管理器缓存、预装浏览器和合成数据。Windows 另测只读盘点、临时仓库及候选复制。

冷构建最初暴露了四个问题。干净机器要单独准备 Wasm 标准库和 Playwright 浏览器。分发测试要先构建 DARI 运行时。板卡温度已有中文别名，来源例外表仍记为缺失。缺少 TMPDIR 时，考官测试应使用系统临时目录。这些问题均在基线或对应来源处理。

最终在同一候选副本分别执行 rebuild 和 assets，核对了八个仓库的源码指纹和模型哈希。13 个核心阶段和 2 个扩展阶段均通过，关联 23 项能力中的 22 项。P16 付费实测未运行。基线自测 5 项、来源检查 27 项、本体能力测试 12 项、DARI 49 个测试文件、插件 36 个测试文件通过。插件套件内的 rc.5 激活用例按环境跳过。未使用原生 DSH 跑 UI 夹具。

本地记录在忽略的 `.deploy/p18-verification/` 下。final.json 与 final-assets.json 分别记录两组结果，release-gate.json 记录严格阻断，build.sha256 对应 ic-build-linux-x64.tar.gz 中的编译器和 IC 模型。这些本地文件不随 Git 克隆分发。

**复现边界**。同一目录连续构建的 IC Wasm 哈希相同。不同路径独立编译 Telora 时，Wasm 包含构建目录。用 Rust 路径映射去掉临时目录名称后，两份产物的 SHA-256 仍不同。把同一个 Telora 可执行文件用于两个源码目录，所得 Wasm 经逐字节比较相同。若需重放某一份制品，需归档当时使用的编译器、模型和哈希。当前验收检查功能与语义，不保证独立构建的编译器逐字节一致。
