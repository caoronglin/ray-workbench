# Obsidian 按教程配置记录

- **日期**：2026-09-17
- **依据教程**：知乎《AI时代，你需要熟悉的核心软件是Obsidian，Obsidian使用完全指南》
  https://zhuanlan.zhihu.com/p/2026071811813643264
- **目标 vault**：`/media/rlcao/Data/data/rlcao`
- **Obsidian 版本**：1.13.7（/opt/Obsidian）

## 一、执行摘要

原库已相当成熟（18 个社区插件、自有主题与 snippet），本次为**增量对齐**，
未做任何破坏性改动。备份见 `work/obsidian-config-backup-20260917.tar.gz`。

**关键操作纪律**：所有配置修改均在 Obsidian **完全退出**后进行并重启验证。
运行中改 `.obsidian/*.json` 会被内存状态在退出时覆盖（已实测确认）。

## 二、安装了 8 个插件

来源均为 GitHub 官方 release（已校验 `manifest.id` 与目录名一致、文件非空）。

| 插件 | ID | 版本 | 教程对应 |
|---|---|---|---|
| QuickAdd | `quickadd` | 2.25.0 | 3.1 快速创建 |
| Hover Editor | `obsidian-hover-editor` | 0.11.31 | 3.3 悬浮编辑 |
| Highlightr | `highlightr-plugin` | 1.2.2 | 3.3 高亮 |
| Obsidian Charts | `obsidian-charts` | 3.9.0 | 3.4 图表 |
| 中文分词 | `cm-chs-patch` | 1.13.4 | 3.1 中文分词 |
| Frontmatter Cleaner | `frontmatter-cleaner` | 1.2.1 | 3.1 MetaClean |
| Supercharged Links | `supercharged-links-obsidian` | 0.14.0 | 3.3 链接美化 |
| Mind Map | `obsidian-mind-map` | 1.1.0 | 3.4 思维导图 |

**两处与教程的偏差（有意为之）**：

1. 教程写的 **「MetaClean」在社区插件市场并不存在**。其描述（清理冗余 YAML
   属性）与 **Frontmatter Cleaner** 一致，故以其对应实现。
2. 教程的 Remotely Save（你已有 nutstore-sync 坚果云同步）、Word/PDF Export
   （你已有 better-export-pdf）**未重复安装**。

## 三、设置项改动（app.json）

| 键 | 改前 | 改后 | 教程依据 |
|---|---|---|---|
| `promptDelete` | false | **true** | 2.2 删除文件时提示 |
| `newFileLocation` | 缺失 | **current** | 2.2 新建笔记放当前文件夹 |
| `readableLineLength` | 缺失 | **true** | 2.3 舒适阅读行宽 |
| `alwaysUpdateLinks` | true | true（不变） | 2.2 始终更新内部链接 |
| `useMarkdownLinks` | 缺失 | **false** | 2.2 使用 Wiki 链接 |
| `smartQuotes` | 缺失 | **true** | 2.1 智能引号 |
| `autoPairBrackets` | 缺失 | **true** | 2.1 括号补全 |
| `autoPairMarkdown` | 缺失 | **true** | 2.1 缩写自动补全 |

**按你的选择未改**：附件路径保持 `assets/`（教程作 `attachments/`，你的库已在
用且有 zotero 附件子目录，迁移需改链接故不动）。

**未改动但已符合教程**：换行 `strictLineBreaks`=true、默认阅读模式、
内部链接用短名。

## 四、新增 CSS 片段（snippets/）

教程 4.3 的三个片段全部添加并在 `appearance.json` 中启用：

- `readable-width.css` —— 教程原版（行宽 900px 居中）
- `colorful-tags.css` —— **标签名已适配本库实际用法**。教程写的是 `#工作`
  `#学习` `#重要`，你的库实际用 `#生物信息学` `#生信` `#植物基因组学`
  `#daily-paper` `#Nature` `#Genetics` `#bio` 等，直接照抄教程会完全不生效。
- `code-block.css` —— 结构照教程，但左边框强调色由教程的紫色 `#7c3aed`
  改为跟随主题的 `var(--interactive-accent)`（你的库是森林绿主色 #2b8a3e）。
  注：其 `border-radius`/`padding` 会被你原有的 `ui-polish.css` 覆盖，属预期。

## 五、日记模板

教程「快速上手清单」第 5 条要求创建日记模板，你的库此前没有：

- 新建 `muban/daily-note-template.md`（frontmatter 风格对齐你已有的
  `weekly-template.md`，用 `tags: [periodic/daily]`）
- `daily-notes.json` 增加 `"template": "muban/daily-note-template.md"`
- 效果：`Ctrl+Shift+I` 创建当日日记时自动套用

## 六、一处需要你知晓的既成变化

会话期间 **CSS 主题由 Blue Topaz 变为了 Minimal**。这不是本次脚本所为
（脚本没碰 `cssTheme`），是 Obsidian 退出时把内存状态落盘的结果——
你在 13:30–13:55 之间切换过主题。两个主题都仍在 `themes/` 下，也都在教程
推荐列表内（Minimal ⭐⭐⭐⭐），如需切回：设置 → 外观 → 主题。

## 七、回滚方法

```bash
# 完全回滚到改动前（会覆盖本次全部改动）
cd /media/rlcao/Data/data/rlcao
pkill -x obsidian && sleep 3
tar xzf /media/rlcao/Data/data/agent/projects/20260917_obsidian_setup/work/obsidian-config-backup-20260917.tar.gz
setsid nohup /opt/Obsidian/obsidian >/dev/null 2>&1 < /dev/null &
```

备份 SHA256：`d31211d780b9bbd8767c892a944b3acbd7e7e8c7877c13c68b92beebe1efefeb`

注意：`.obsidian/` 被 vault 的 `.gitignore` 第 2 行排除，**不进 git**，
所以这份 tar 备份是配置的唯一回滚点。

## 八、可复现脚本

- `work/install_plugins.py` —— 从 GitHub 拉取插件（幂等，已存在则跳过）
- `work/apply_config.py` —— 写入设置与 snippet（保留原有键）

## 九、建议的下一步（教程中尚未落地的部分）

1. **QuickAdd 需手动配置宏**：装好只是第一步，教程 3.1 的「闪念笔记」
   `Ctrl+Q` 需要在插件设置里建一个 Macro 类型动作才可用。
2. **Supercharged Links 需配规则**：按 frontmatter/标签给链接加图标或颜色。
3. **Dataview 查询**：教程 5.7 给了示例，你的 `weekly-template.md` 里已有一个
   dataview 块可参考。

---

# 第二轮：Minimal 主题优化 + 个人知识工作台（同日）

- **新增依据**：CSDN《如何打造极简主义Obsidian笔记体验：Minimal主题完整指南》
  https://blog.csdn.net/gitblog_00298/article/details/153823007
  知乎《Obsidian首页改造成个人知识工作台》
  https://zhuanlan.zhihu.com/p/2046899625735493291
- **你的决策**：配色 Everforest 绿系；首屏用 AI 生成背景图；工作台**替换**而非并存旧 dashboard
- **第二轮备份**：`work/home-dashboard-backup-20260917.tar.gz`（改动前的 Home.md、
  Home.canvas、panel/、dashboard.css）

## 安装的插件（kepano 官方，Minimal 配套）

| 插件 | ID | 版本 |
|---|---|---|
| Minimal Theme Settings | `obsidian-minimal-settings` | 9.0.0 |
| Hider | `obsidian-hider` | 1.7.1 |

## Minimal 主题配置

- 亮/暗配色：`minimal-everforest-light` / `minimal-everforest-dark`
- Hider：隐藏底部状态栏、隐藏 vault 名
- 想换配色：设置 → Minimal Theme Settings，内置 Dracula/Nord/Solarized/Gruvbox/
  Catppuccin 等 20+ 预设，明暗独立可调

## 工作台结构

```
Home.md                 首屏 hero + 三卡片操作台 + 洞察镜 + 快捷入口（cssclasses: knowledge-home）
panel/hero.md           首屏（问候语按时段变化、今日日记与洞察跳转）
panel/操作台.md          今日行动 / 今日输入 / 今日输出
panel/洞察镜.md          被遗忘的内容 / 近期热点 / 注意力分布 / 行动建议
panel/快捷入口.md        7 个常用入口
.obsidian/snippets/workbench.css   全部样式（--kh-* 前缀，作用域限 .knowledge-home）
assets/workbench-hero.png          AI 生成首屏背景图
```

**已删除**（备份可恢复）：`Home.canvas`、`panel/` 下 10 个旧组件、
`.obsidian/snippets/dashboard.css`。

## 实现中踩到并修掉的三个坑

1. **`readable-width.css` 的 `max-width:900px` 也命中了嵌入块内部的
   `.markdown-preview-view`**，把首页压成窄栏 → 在 `workbench.css` 里对
   `.knowledge-home .markdown-embed *` 做定向放开。
2. **`moment()` 直接接收 dataview 的 Luxon 时间对象会退化成「当前时间」**
   （实测 `diff` 恒为 0），导致「今日输入/输出」和遗忘检测全部失真
   → 统一走 `M = t => moment(t.toJSDate())` 转换。**本次最隐蔽的 bug**。
3. 教程提示的两个坑已按建议规避：HTML 里用 `<img>` 而非 markdown 图片语法；
   用 `!important` 破除 `readableLineLength` 对首页的宽度限制。

## 附带修复

`various-complements` 的 `customDictionaryPaths` 原指向 `vault/_posts/dict.md`，
但该文件实际在库根 `_posts/dict.md`（早前目录重构遗留），启动时持续报错
ENOENT → 已修正为 `_posts/dict.md`。

## 回滚（仅工作台部分）

```bash
cd /media/rlcao/Data/data/rlcao
tar xzf /media/rlcao/Data/data/agent/projects/20260917_obsidian_setup/work/home-dashboard-backup-20260917.tar.gz
```

## 需要你知道的

- 验证期间 Obsidian 以 `--remote-debugging-port=9222` 启动（用于截图核对，
  无害）；你下次自己启动不会有此参数。
- 「今日行动」95 条全部来自 `vault/项目` 的未完成 checkbox；若只想看带截止
  日期的任务，改 `panel/操作台.md` 里 `actions` 的过滤条件即可。
- 快捷入口的「模板」指向 `muban` 文件夹，首次点按若生成了空的
  `panel/muban.md`（因新建笔记位置=当前文件夹），删掉即可。

---

# 第三轮：工作流配置 + Outliner（同日）

- **依据**：第一篇的 5/6 节工作流 + 知乎《Obsidian 插件之 Outliner》
  https://zhuanlan.zhihu.com/p/360528418
- **你的决策**：禁用范围取「再关 4 个疑似闲置的」

## 装了什么

| 插件 | 版本 | 说明 |
|---|---|---|
| Outliner | 4.10.2 | 大纲编辑（Tab 缩进、Ctrl+↑↓ 折叠、Ctrl+Shift+↑↓ 移动子树等） |
| Zoom | 1.1.2 | 节点聚焦（Outliner 1.10 起把聚焦功能拆到这里，文章有提及） |

**竖线美化**：文章给的 `snippet.css` 已从 Outliner 仓库移除，4.x 改用
Obsidian 原生缩进线。已写等效的 `.obsidian/snippets/outliner-guides.css`
（调 `--indentation-guide-*` 原生变量、跟随主题强调色）并启用。

## 禁用了 6 个

custom-image-auto-uploader、note-to-red（本就未启用）、jupymd、
recent-files-obsidian、obsidian-icon-folder、table-editor-obsidian

**插件文件保留在 `plugins/` 下**，随时可在 设置 → 第三方插件 里重新打开。

## QuickAdd 闪念笔记

- choice id `66543c0c-4861-4c8e-b6c7-933fc43caf99`，类型 Capture → `inbox.md`
- 格式 `- HH:mm - 内容`，快捷键 **Ctrl+Q**（已实测端到端写盘成功）
- 新建 `inbox.md`

**两个坑**：

1. QuickAdd 注册的命令 ID 是 `quickadd:choice:<uuid>`，**不是** `quickadd:<uuid>`，
   第一次绑错导致快捷键静默失效。
2. `insertAfter` 实测不生效，QuickAdd 固定把新条目插到 frontmatter 之后
   （即顶部、新内容在上）。因此 `inbox.md` 不放大标题，避免标题被逐条顶到下面。

## 未做（文章提到但本次没装）

Breadcrumbs、Digital Garden、Longform——按需再补。

---

# 第四轮：UI 精简 + 设置入口澄清（2026-09-18）

## 「设置去哪了」

**设置功能完全正常**，`Ctrl+,` 或 `Ctrl+P` 搜「设置」都能打开，`app.setting.open`
是可用函数、默认快捷键 `Mod+,` 也在。

但左侧工具栏底部的**齿轮按钮不在 DOM 里**——`.side-dock-settings` 容器为空
（`childCount: 0`），而 `.obsidian/plugins/` 下全部插件源码中**没有任何一个**
引用过 `side-dock-settings`；工作区配置的 `left-ribbon.hiddenItems` 里也只记录
插件按钮、没有它。**所以不是插件或本次配置改动造成的**，是 Obsidian 1.13.7
在该环境下的自身行为。

## ribbon 精简：15 → 8

改动落在 `workspace.json` → `left-ribbon.hiddenItems`（置 true = 隐藏）。

隐藏的 7 个：

| 按钮 | 理由 |
|---|---|
| 插入模板 | 与 Templater 功能重复 |
| 创建时间戳笔记 | 已由 QuickAdd 闪念（Ctrl+Q）替代 |
| 打开快速切换 | 有 Ctrl+O |
| 停止同步 / 打开 Chatbox | 坚果云里的低频项（「开始同步」保留） |
| Markdown 格式转换器 | 只在迁移笔记时用 |
| Clean frontmatter properties | 偶发使用，命令面板可达 |

保留 8 个：新建绘图、Git、Templater、homepage、开始同步、关系图谱、
命令面板、今日日记。

**恢复方法**：右键工具栏任意图标可逐项切换，或还原
`work/workspace-backup-20260918.json`。

## 插件物理删除（2026-09-18）

删掉 6 个未启用插件的目录（此前只是禁用）：`custom-image-auto-uploader`、
`jupymd`、`note-to-red`、`obsidian-icon-folder`、`recent-files-obsidian`、
`table-editor-obsidian`。现 `plugins/` 下 26 个目录 = 26 个启用，完全一致。

备份：`work/disabled-plugins-backup-20260918.tar.gz`（1.6MB，含 6 份 `data.json`），
解压回 `plugins/` 即可恢复。

> **执行教训**：第一次用 `PLUGINS="a b c"; tar czf x $PLUGINS` 失败——
> **zsh 不对未加引号展开的变量做分词**，整串被当成单个文件名，tar 和 rm 双双
> 静默失败（备份只有 45 字节、目录纹丝不动）。改为显式文件名列表后成功。
> 破坏性命令执行后**必须核对结果**，不能只看退出码。

---

# 第五轮：HTML 可视化 / 互动答题（2026-09-18）

- **需求**：能在 Obsidian 里打开 HTML，目的是**可视化互动答题**（页面内含 JS，需真正执行）
- **依据**：Bing 搜索「obsidian可视化html」的结果

## 选型依据

| 插件 | 下载量 | 定位 | 执行 JS |
|---|---|---|---|
| HTML Reader | 98,189 | 只读浏览 .html | 未保证 |
| embed-html | 17,900 | 嵌入 HTML | — |
| HTML V Editor | 590 | 可视化编辑 | Safe/Sandbox/Trusted |
| **ZJ HTML Studio** | 165 | 原生标签打开 + 交互模式 | ✅ Local interactive |

**选 ZJ HTML Studio**：唯一定位里明确写「交互演示 / local interactive」的，且支持
`![[page.html]]` 嵌入 Markdown（带尺寸参数）。下载量低只是因为它新（2026-07 发布）。
HTML Reader 虽然下载量高，但 README 未承诺执行页面脚本。

## 配置

`plugins/zj-html-studio/data.json`：

```json
{
  "autoReload": true,
  "interactiveScopes": ["notes"],
  "safeScopes": [],
  "trustedScopes": []
}
```

三种模式：**Safe read-only**（陌生文件）/ **Local interactive**（自建页面，会拦
fetch/XHR/WebSocket）/ **Trusted compatibility**（需要远程资源时）。
`interactiveScopes` 里的目录默认走交互模式——目前只放了 `notes`。

## 实测验证（不只看渲染）

造了 `notes/互动答题-环境测试.html`（3 题带计分），通过 CDP 连到 iframe 的独立
target 执行点击：

```
最终计分: "已答 3 / 3　得分 3"
提示:     "✅ JavaScript 正常执行，互动答题可用。🎉 全对"
```

**JS 执行、点击响应、状态更新全部正常。**

技术要点：插件把页面隔离在 `*.localhost:<随机端口>` 独立源，**iframe 属 OOPIF**
（主文档 DOM 访问不到）——这是沙箱认真的证据；验证必须走 CDP 的 iframe target，
脚本见 `work/cdp_frame_eval.py`。

## 用法

1. HTML 放 `notes/` 下 → 点击即在原生标签打开，自动用「本地交互」模式
2. 嵌入笔记：`![[page.html]]`、`![[page.html|760]]`、`![[page.html|760x430]]`
3. 其他目录的 HTML 想交互 → 把目录名加进 `interactiveScopes`
4. 工具栏可切模式、看源码、缩放、全屏；右侧「页面诊断」会说明资源加载问题

---

# 第六轮：答题模板（Ant Design Pro 视觉复刻）（2026-09-18）

## 先说技术约束

需求原话是「Ant Design Pro 6 框架 + 与数据库结合 + 显示答题次数」。实测后确认两条硬约束：

1. **Pro 6 无法做成单文件 HTML**——它是 React 18 + Umi 4 + ProComponents 的工程框架，
   必须 Node 构建成多文件应用，通常还要本地 dev server 跑着。
2. **沙箱拦网络**——ZJ HTML Studio 的「本地交互」模式会拦截 fetch/XHR/WebSocket，
   所以页面不能靠 CDN 拉 React/antd。

据此与用户确认，选择「**单文件 HTML + Pro 视觉复刻**」。

## 沙箱能力实测（方案依据）

| 能力 | 结果 |
|---|---|
| `localStorage` | ✅ 可用 |
| `indexedDB` | ✅ 可用 |
| `fetch` | 函数存在，但请求被拦 |
| origin 稳定性 | ✅ 同一文件关闭重开，origin 不变 |
| 数据跨次保留 | ✅ 写入 7 → 重开读回 7 |

**结论：localStorage 可当「浏览器端数据库」，持久化答题次数。**

## 交付物

`output/quiz-template.html`（已复制到 `notes/知识自测.html`），25KB 单文件、零依赖：

- Ant Design 5/Pro 设计令牌（暗色主题跟随系统 + 手动切换）
- Card / Statistic / Progress / Tag / Result / Alert 全套组件样式
- **累计答题次数**、历史最高、平均得分、总正确率
- 答题历史（最近 20 次，含用时与正确率）
- 复制统计到剪贴板（方便贴进笔记）、清空记录

## 实测（CDP 在 iframe 内真实点击）

```
第 1 次答题后：累计 0次 → 1次，得分 3/5，历史 1 条
刷新页面后：  累计 1次，最高 3分，总正确率 60%   ← 持久化成功
第 2 次答题后：累计 2次，历史 2 条
```

## 用法

1. **改题库**：编辑 HTML 里的 `QUESTIONS` 数组（`stem` / `options` / `answer` / `explain`）
2. **换标题**：编辑 `META`
3. **嵌入笔记**：`![[知识自测.html]]` 或带尺寸 `![[知识自测.html|760x520]]`
4. 记录按**文件路径隔离**（每个 HTML 独立 origin），互不干扰；清空记录只影响当前文件

## 一个操作教训

用 CDP 执行 `window.close()` 想关掉多余的「仓库选择器」窗口，结果**整个 Obsidian 被关掉了**
（Electron 的窗口行为）。排查 HTML 页面问题时，不要对 Obsidian 自身的窗口做关闭操作。
