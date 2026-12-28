import { previewPlugin } from './plugins/previewPlugin.ts';
import process from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import yaml from '@modyfi/vite-plugin-yaml';
import {
  activitiesSplitPlugin,
  chinaMapPathsPlugin,
  inlineSvgPlugin,
} from './plugins/viteBuildPlugins.ts';

const ROOT_DIR = import.meta.dirname;

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    {
      name: 'config-default-theme-html',
      transformIndexHtml(html) {
        let theme = 'dark';
        try {
          const yamlText = fs.readFileSync(
            path.resolve(process.cwd(), './config.yml'),
            'utf-8'
          );
          const match = yamlText.match(/^theme\s*:\s*['"]?([a-z]+)['"]?/m);
          if (
            match &&
            (match[1] === 'light' ||
              match[1] === 'dark' ||
              match[1] === 'system')
          ) {
            theme = match[1];
          }
        } catch {
          // Fall back to dark when config.yml is missing or unreadable
        }
        return html.replaceAll('__DEFAULT_THEME__', theme);
      },
    },
    activitiesSplitPlugin(ROOT_DIR),
    previewPlugin(),
    chinaMapPathsPlugin(ROOT_DIR),
    inlineSvgPlugin(),
    react(),
    tailwindcss(),
    yaml(),
  ],
  base: process.env.PATH_PREFIX ? `${process.env.PATH_PREFIX}/` : '/',
  define: {
    'import.meta.env.VERCEL': JSON.stringify(process.env.VERCEL),
  },
  resolve: {
    alias: {
      '@': path.resolve(ROOT_DIR, './src'),
      '@config': path.resolve(ROOT_DIR, 'config.yml'),
      '@core': path.resolve(ROOT_DIR, './src/core'),
      '@themes': path.resolve(ROOT_DIR, './src/themes'),
      '@assets': path.resolve(ROOT_DIR, './assets'),
    },
  },
  build: {
    // Keep the heavy libraries reusable when activity data or SVGs change.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules\/(react|react-dom|scheduler)\//,
            },
            { name: 'maplibre', test: /node_modules\/maplibre-gl\// },
          ],
        },
      },
    },
    manifest: true,
    modulePreload: true,
    outDir: './dist',
  },
});
