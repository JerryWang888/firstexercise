# 醇藏 · 酒商专用库存经营助手

单页 Web 应用（无后端依赖，数据默认存浏览器 localStorage；可选接入 Supabase 做多端同步）。

## 目录结构

```
index.html              # 仓库根：构建产物，供 GitHub Pages 使用
CNAME                   # 自定义域名
chuncang/index.html     # 单文件构建产物（内联 JS/CSS）
chuncang-app/           # 源码
  src/main.ts           # 应用主逻辑、视图与交互
  src/application/      # Store（状态与持久化）、Supabase 云端客户端
  src/domain/           # 库存投影、预警规则、报表、命令（纯函数，便于测试）
  src/ui/               # 渲染与中英文文案
  src/data/             # 演示数据
  supabase/schema.sql   # 云端表结构、RLS 策略、账号角色设置
  tests/                # 单元、集成、E2E（Playwright）
  scripts/              # 构建与本地静态服务
```

## 本地开发

```bash
npm install
npm run dev        # Vite 开发服务器
npm run typecheck  # TypeScript 类型检查
npm test           # 单元 + 集成测试（vitest）
npx playwright test # E2E（需先有 4173 端口的静态服务）
npm run build      # 生成 chuncang/index.html 单文件产物
```

## 数据与备份

- 本地数据键：`chuncang.state.v2`；损坏时会自动备份到 `chuncang.corrupt.*` 并在页面顶部常驻提示。
- 页面「数据备份」支持导出/导入 JSON、按批次回滚导入、下载损坏文件。
- 云端同步需在 `supabase/schema.sql` 建表后在「数据备份 → 云端同步」中填写 Project URL 与 anon key。

## 权限说明

角色（老板/销售/仓管/财务）在前端控制入口；接入 Supabase 后角色以服务端 `profiles.role` 为准，写操作由 RLS 校验。销售角色不能直接用「记一笔」改库存。
