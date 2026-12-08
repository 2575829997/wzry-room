# 王者开黑组队（wzry-room）

免注册、免登录的十人开黑临时房间工具。第一版采用 Cloudflare Workers + Durable Objects + Workers Static Assets。

## 功能
- 浏览器本地保存昵称、位置和固定 userId
- 创建 6 位临时房间号、分享邀请链接、加入房间
- WebSocket 实时成员同步
- 房主权限校验、退出、解散、房主转移
- 服务端校验十人及五路可行性，随机分配蓝队/红队
- 不保存历史战绩，不使用 D1 或独立业务数据库

## 部署前说明
- 本项目使用 Cloudflare Durable Objects 管理临时房间。
- 房间状态仅在 Durable Object 内存中维护；对象回收/重启后房间可能消失，这是第一版接受的限制。
- 房间最长有效期按 12 小时检查；全部成员离线时房间立即清空。
- Durable Objects 的 SQLite 类迁移是 Cloudflare 对象类型配置要求，本项目没有创建历史数据表或使用持久化业务数据。
- 建议先在 Cloudflare Workers 的免费额度内测试；免费额度和平台政策可能调整。

## 本地开发（可选）
需要 Node.js 及 Wrangler：
```bash
npm install -D wrangler
npx wrangler dev
```

## 部署
```bash
npx wrangler deploy
```

部署后使用 Wrangler 输出的网址访问。
