import { defineConfig, fontProviders } from 'astro/config';
import preact from '@astrojs/preact';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { satteri } from '@astrojs/markdown-satteri';
import { copyButtons } from './src/lib/copy-buttons.mjs';

const font = (name, cssVariable, file, weight, fallbacks) => ({
  provider: fontProviders.local(),
  name,
  cssVariable,
  fallbacks,
  options: { variants: [{ src: [file], weight, style: 'normal' }] },
});

// SITE_BASE=/ builds a copy for the root mount point, which the tests also serve.
export default defineConfig({
  site: 'https://rajanchavada.github.io',
  base: process.env.SITE_BASE ?? '/dowel',
  outDir: process.env.SITE_OUT ?? './dist',
  trailingSlash: 'always',
  // Compression drops the space between a sentence and a link that starts on the next line.
  compressHTML: false,
  // Shiki's themes bring their own palette (purple included); code blocks use the site's ink tones instead.
  markdown: { syntaxHighlight: false, processor: satteri({ hastPlugins: [copyButtons] }) },
  // Preact's compat layer runs Base UI (written for React) at a fraction of React's size.
  integrations: [preact({ compat: true }), sitemap()],
  vite: {
    plugins: [tailwindcss()],
    // Bundle Base UI when prerendering too, so it renders through preact/compat instead of React.
    environments: { prerender: { resolve: { noExternal: ['@base-ui/react', '@base-ui/utils', '@floating-ui/react-dom'] } } },
  },
  fonts: [
    font('Space Grotesk', '--font-space-grotesk', '@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2', '300 700', ['sans-serif']),
    font('IBM Plex Sans', '--font-plex-sans', '@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2', '100 700', ['sans-serif']),
    font('JetBrains Mono', '--font-jetbrains-mono', '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2', '100 800', ['monospace']),
  ],
});
