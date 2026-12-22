import { defineConfig, type HeadConfig } from 'vitepress';

const ORIGIN = 'https://dsh-lark-bot.arr2018.dpdns.org';
const urlOf = (page: string): string =>
  `${ORIGIN}/${page.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')}`;

export default defineConfig({
  srcDir: 'docs',
  title: 'dsh-lark-bot',
  titleTemplate: ':title · dsh-lark-bot',
  cleanUrls: true,
  appearance: 'dark',
  sitemap: { hostname: ORIGIN },
  locales: {
    root: {
      label: '中文',
      lang: 'zh-CN',
      description: '在飞书和 Lark 里指挥你电脑上的 DeepSeek Harness。开源，运行在你自己的电脑上，没有后端服务。',
    },
    en: {
      label: 'English',
      lang: 'en',
      description: 'Direct the DeepSeek Harness on your computer from Feishu or Lark. Open source, runs on your own machine, no backend service.',
    },
  },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' }],
    ['link', { rel: 'icon', sizes: '32x32', href: '/favicon.ico' }],
    ['link', { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }],
    ['meta', { name: 'author', content: 'PlutoKeating' }],
    ['meta', { name: 'theme-color', content: '#161827' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'dsh-lark-bot' }],
    ['meta', { property: 'og:image', content: `${ORIGIN}/og.png` }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
    codeCopyButtonTitle: '复制 / Copy',
  },
  transformHead({ page, title, description }): HeadConfig[] {
    if (page === '404.md') return [['meta', { name: 'robots', content: 'noindex' }]];
    const chinese = page.replace(/^en\//, '');
    return [
      ['link', { rel: 'canonical', href: urlOf(page) }],
      ['link', { rel: 'alternate', hreflang: 'zh-CN', href: urlOf(chinese) }],
      ['link', { rel: 'alternate', hreflang: 'en', href: urlOf(`en/${chinese}`) }],
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { property: 'og:url', content: urlOf(page) }],
    ];
  },
});
