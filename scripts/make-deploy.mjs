/**
 * scripts/make-deploy.mjs — 生成可直接上传到任意 HTTPS 静态托管的 deploy/ 目录
 * 用法：node scripts/make-deploy.mjs
 * 仅复制运行所需文件（不含 tests/scripts/server.js/start.bat/docs 开发文档以外的内容），保留相对目录结构。
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'deploy');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const files = ['index.html', 'manifest.webmanifest', 'sw.js', 'README.md', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.md'];
const dirs = ['assets', 'models', 'vendor', 'docs'];
for (const f of files) {
  const src = path.join(ROOT, f);
  if (existsSync(src)) cpSync(src, path.join(OUT, f));
}
for (const d of dirs) {
  const src = path.join(ROOT, d);
  if (existsSync(src)) cpSync(src, path.join(OUT, d), { recursive: true });
}
writeFileSync(path.join(OUT, 'DEPLOY_README.txt'), `MICRO-X 静态部署目录
生成时间：${new Date().toISOString()}

使用方式（任选其一）：
1) Netlify Drop：登录 https://app.netlify.com/drop ，把整个 deploy 文件夹拖进去，等待获得 https://xxx.netlify.app 地址。
2) Cloudflare Pages：Workers & Pages -> Create -> Pages -> Upload assets，项目名自取，拖入本文件夹，Deploy。
3) GitHub Pages：新建仓库（公开），上传本文件夹内所有内容到仓库根目录，Settings -> Pages -> Deploy from a branch -> main / (root)，等待 1-2 分钟。

手机打开 https://你的地址/ ，同意使用边界、允许摄像头即可；可添加到主屏幕离线使用。
注意：不要只上传 index.html，assets/models/vendor 目录必须一起上传；更新版本时请把 sw.js 里的 CACHE 版本号改大。
`, 'utf8');
console.log('已生成 deploy/ 目录，可直接拖到 Netlify Drop / Cloudflare Pages / GitHub Pages');
