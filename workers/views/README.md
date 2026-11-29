# ankaanka.org 浏览量计数 Worker 部署指南

本 Worker 独立部署在 `https://views.ankaanka.org`，与静态主站完全解耦：
即使触发免费额度上限或服务暂未部署，主站阅读体验依然 100% 正常（浏览量字段自动静默隐藏）。

## 方式 A：3 条命令完成部署（推荐）

在仓库根目录执行：

```bash
cd workers/views
npx wrangler login
npx wrangler d1 create anka-blog-views
```

把命令输出的 `database_id` 填进 `workers/views/wrangler.toml`，然后一键部署：

```bash
npx wrangler deploy
```

> Worker 首次收到请求时会自动 `CREATE TABLE IF NOT EXISTS page_views`，无需手动建表。

验证部署成功：访问 `https://views.ankaanka.org/health`，看到 `{"ok":true,"backend":"d1"}` 即完成！

## 方式 B：纯网页后台点击部署（无需命令行）

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com) -> **Storage & Databases** -> **D1 SQL Database** -> **Create**，名称填 `anka-blog-views`。
2. 左侧进入 **Compute (Workers)** -> **Workers & Pages** -> **Create** -> **Start with Hello World!**，名称填 `anka-blog-views` 并部署。
3. 点 **Edit code**，把本目录 `worker.js` 的全部代码粘贴进去，点 **Deploy**。
4. 回到该 Worker 的 **Settings**：
   - **Bindings** -> **Add** -> 选择 **D1 database**，Variable name 填 `DB`，选中 `anka-blog-views`。
   - **Domains & Routes** -> **Add** -> **Custom domain**，填 `views.ankaanka.org`（Cloudflare 会自动配好 DNS 与 HTTPS）。
5. 浏览器打开 `https://views.ankaanka.org/health`，返回 `{"ok":true,"backend":"d1"}` 后，主站就会自动显示每篇文章的阅读量！
