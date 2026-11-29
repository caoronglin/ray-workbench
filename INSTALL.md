# Obsidian Workbench v3.16.0 安装与开发说明

## 一、直接安装（只用，不改代码）

1. 把整个 `obsidian-workbench` 文件夹放到你的库：
   ```
   <你的库>/.obsidian/plugins/obsidian-workbench/
   ```
2. 打开 Obsidian → 设置 → 第三方插件 → 关闭「安全模式」→ 刷新 → 启用 **Obsidian Workbench**
3. 左侧栏出现仪表盘图标即为成功

## 二、功能开关

设置 → Obsidian Workbench，每个模块可独立开关：
工作台 / Git 面板 / 番茄钟 / 日记 / 任务 / 项目 / 目标模式 / 多维表格 /
隐私区 / RAG 搜索 / 决策接口 / 附件管理 / 图片工具 / Zotero / 自动格式化

## 三、可选增强（按需）

| 能力 | 安装方式 | 缺失后果 |
|---|---|---|
| AVIF 转换 + 高质量重采样 | `cd .obsidian/plugins/obsidian-workbench && pnpm add sharp` | 图片转换退化为 Canvas（无 AVIF） |
| Office/压缩包内嵌预览 | `pnpm add @open-file-viewer/core` | 退化为系统默认应用打开 |
| 图片/附件 RAG 语义检索 | 插件设置填 SiliconFlow Key | 语义检索不可用 |
| 天气 | 设置填 OpenWeather Key + 城市 | 天气卡不显示 |
| Zotero 云端检索 | 设置填 API Key + 用户/群组 ID | 搜索弹窗给出配置指引 |
| 目标 AI 拆解 | 设置填 AI Base URL + 模型（OpenAI/DeepSeek/Ollama） | 拆解命令报配置提示 |
| 决策模型（Jev） | 本机 magpie 网关 127.0.0.1:3425 | 闪念归类静默跳过 |

`node_modules/` 不会打进包，换机器需重装（平台相关的原生依赖）。

## 四、开发

```bash
pnpm install         # 安装 esbuild/typescript（devDependencies）
pnpm build           # 构建 main.js（esbuild，单文件产物）
pnpm dist            # 构建 + tsc --noEmit 严格类型检查
pnpm test            # 构建 + 29 个单元测试（含 obsidian stub，无需 Obsidian）
```

源码结构：

```
src/
  main.ts              插件入口（46 模块，严格类型化）
  settings.ts          设置面板
  constants.ts         默认设置与功能开关
  utils.ts             日期/迁移/深合并
  services/            20 个服务（严格 TS + 少量 @ts-nocheck 排队）
    zoteroService.ts     Zotero 官方 Web API v3
    hashService.ts       SHA-256 内容寻址
    goalService.ts       目标模式 年=月=周=日
    ragService.ts        SiliconFlow embeddings + rerank
    ...
  modals/              13 个弹窗
  views/               3 个视图（工作台/Git/自测）
  styles/              运行时生成的 CSS 片段
tests/
  plugin.test.mjs      29 个测试
  ts-loader.mjs        .ts 测试加载器（esbuild transform）
  stubs/obsidian.js    Node 环境的 obsidian stub
```

## 五、关键设计（给接手的人）

- **构建**：esbuild bundle 成单文件 `main.js`，`obsidian`/`electron`/`sharp` 为 external
- **附件**：SHA-256 内容寻址 `assets/<YY>/<MM>/<hash16>.<ext>`，同内容自动复用
- **类型**：`src/` 全 TS，严格区 18 文件 tsc 0 错误，其余 `@ts-nocheck` 排队
- **测试**：`tests/ts-loader.mjs` 用 registerHooks 让 `.js` 的 `require("../utils")` 命中 `.ts`
- **数据**：设置存 `data.json`；索引 `*.rag-index.json` 可重建；均不入 git
