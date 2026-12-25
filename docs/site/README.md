# dsh-lark-bot 官网

官网首页、使用指南和站点信息页，中英文各一份。由 Cloudflare Pages 直连 GitHub 仓库构建：`main` 上 `docs/site/` 有改动就自动发布（项目名 `dsh-lark-bot`，根目录 `docs/site`，命令 `pnpm build`，输出 `.vitepress/dist`）。

## 技术栈

- VitePress，使用自有主题，不继承默认主题
- Vue 3 组件，页面内容用 Markdown 编写

## 本地开发

```bash
cd docs/site
pnpm install
pnpm dev          # 本地预览，改动即时刷新
pnpm build        # 构建到 .vitepress/dist/，站内断链会报错
pnpm preview      # 预览构建结果
pnpm typecheck    # 检查配置和主题的类型
```

## 目录结构

```text
.vitepress/
  config.mts        站点信息、语言、head 标签、sitemap
  theme/
    index.ts        主题入口
    SiteLayout.vue  按页面类型选择布局
    i18n.ts         首页、导航和侧栏的中英文文案
    site.css        样式
    components/     页眉、页脚、首页、文档页等组件
    fonts/          自托管字体及许可证
docs/
  index.md          中文首页
  about.md  privacy.md  terms.md
  guide/            中文使用指南，7 篇
  en/               英文页面，结构与中文相同
  public/           原样发布的文件，如 logo.svg、llms.txt、robots.txt
```

`sitemap.xml` 由构建生成，不要手工添加。

## 页面与链接

- 首页的 frontmatter 用 `layout: home`，关于、隐私和条款页用 `layout: info`，其余按文档页显示。
- URL 不带扩展名，例如 `/guide/quickstart` 和 `/en/guide/quickstart`。
- 侧栏顺序和标题在 `theme/i18n.ts` 里维护，与每篇的 `#` 标题保持一致。

## 内容维护

- 中英文同步修改。内容以源码为准，命令对照 `src/commands/catalog.ts`。
- 改动命令、权限、通知渠道或安装要求时，一并更新 `docs/public/llms.txt`。
