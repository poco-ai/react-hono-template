# Web

Vite + React，部署为 Cloudflare Workers 静态资源（通过 `cf` CLI）。从仓库根目录 `bun run dev` 会和 API 一起启动；只跑 Web 时：

```sh
bun install
bun run dev
```

开发服务器在 <http://localhost:5173>，`/api` 代理到本地 API（`:8787`）。

```sh
VITE_API_URL=https://api.example.com bun run deploy
```

请求 API 时用构建时注入的 `import.meta.env.VITE_API_URL`。若先运行了 `VITE_API_URL=... bun run build`，请直接运行 `bun x cf deploy ./dist`，避免 `bun run deploy` 再次无参构建覆盖产物。

上线步骤见 [docs/部署.md](../../docs/部署.md)。
