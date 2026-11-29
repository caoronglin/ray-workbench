## 变更说明
- 简要描述本 PR 解决的问题或新增的能力：

## 变更类型
- [ ] `feat`: 新功能
- [ ] `fix`: Bug 修复
- [ ] `perf`: 性能优化
- [ ] `refactor`: 代码架构重构
- [ ] `docs` / `ci`: 文档或 CI/CD 流程

## 合并前自查清单
- [ ] 遵循严格懒加载（不用就不启动，无新增启动期急切 `require`）
- [ ] 通过 `pnpm lint`（0 安全与规范错误）
- [ ] 通过 `node --test scripts/verify-core.mjs` 与 `pnpm test:ablation`
- [ ] 若修改了 `go-engine/`，已通过 `cd go-engine && go test -v -race ./...`
- [ ] 兼容桌面端（Win/macOS/Linux）与移动端（iOS/Android 优雅降级）
