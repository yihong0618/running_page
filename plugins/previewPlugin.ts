import { createServer, type Plugin, type ResolvedConfig } from 'vite';
import yaml from '@modyfi/vite-plugin-yaml';

// Render only the above-the-fold Classic stats. The browser still owns all
// interactions and reads exactly the same metadata as this build-time render.
async function renderStats(config: ResolvedConfig, buffer: ArrayBuffer) {
  const renderer = await createServer({
    configFile: false,
    root: config.root,
    mode: config.mode,
    appType: 'custom',
    resolve: { alias: config.resolve.alias },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [yaml()],
  });
  try {
    const { renderPreview } = await renderer.ssrLoadModule(
      '/plugins/classicPreview.tsx'
    );
    return renderPreview(buffer) as { markup: string; preset: string };
  } finally {
    await renderer.close();
  }
}

export function previewPlugin(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'classic-stats-preview',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    async transformIndexHtml(html, { bundle }) {
      if (!bundle) return;
      const files = Object.values(bundle);
      const meta = files.find(
        (file) =>
          file.type === 'asset' && file.names.includes('activities-meta.bin')
      );
      if (meta?.type !== 'asset' || typeof meta.source === 'string') return;
      const { markup, preset } = await renderStats(
        config,
        new Uint8Array(meta.source).buffer
      );
      const themes: Record<string, { scripts: string[]; styles: string[] }> =
        {};
      for (const file of files) {
        if (file.type !== 'chunk' || !file.isDynamicEntry) continue;
        const match = file.facadeModuleId?.match(
          /\/src\/themes\/(classic|dashboard)\/index\.tsx$/
        );
        if (!match) continue;
        const scripts = [file.fileName, ...file.imports].filter(
          (name) => !html.includes(`"${config.base}${name}"`)
        );
        themes[match[1]] = {
          scripts: scripts.map((name) => config.base + name),
          styles: Array.from(
            file.viteMetadata?.importedCss ?? [],
            (name) => config.base + name
          ),
        };
      }
      const assets = JSON.stringify(themes).replaceAll('<', '\\u003c');
      return html
        .replace('/* theme-assets */ null', () => assets)
        .replace(
          '__DEFAULT_PRESET__',
          preset === 'classic' ? 'classic' : 'dashboard'
        )
        .replace(
          '<!-- classic-preview -->',
          () => `<template id="classic-preview">${markup}</template>`
        );
    },
  };
}
