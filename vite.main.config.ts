import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

function prepareMacosIcons(outputDirectory: string) {
  if (process.platform !== 'darwin') return;
  mkdirSync(outputDirectory, { recursive: true });
  const filename = 'Nisyro.png';
  const destination = resolve(outputDirectory, filename);
  execFileSync(
    '/usr/bin/sips',
    ['-z', '824', '824', resolve('assets', filename), '--out', destination],
    { stdio: 'pipe' },
  );
  execFileSync('/usr/bin/sips', ['-p', '1024', '1024', destination, '--out', destination], {
    stdio: 'pipe',
  });
}

export default defineConfig({
  envDir: false,
  plugins: [
    {
      name: 'tokenizer-license',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'gpt-tokenizer.LICENSE',
          source: readFileSync(resolve('node_modules/gpt-tokenizer/LICENSE')),
        });
      },
    },
    {
      name: 'macos-icons',
      buildStart() {
        if (process.platform === 'darwin') this.addWatchFile(resolve('assets', 'Nisyro.png'));
      },
      writeBundle(output) {
        prepareMacosIcons(resolve(output.dir!, 'icons'));
      },
    },
  ],
  build: {
    target: 'node24',
    outDir: 'out/main',
    license: { fileName: 'BUNDLE_LICENSES.md' },
    lib: {
      entry: {
        index: 'src/app/main/index.ts',
        'quickjs-worker': 'src/app/main/quickjs-worker.ts',
        'telemetry-worker': 'src/modules/telemetry/main/worker.ts',
        'feedback-worker': 'src/modules/chat/main/feedback/worker.ts',
      },
      formats: ['cjs'],
      fileName: (_, name) => `${name}.cjs`,
    },
    rolldownOptions: {
      external: [
        'electron',
        'electron-updater',
        /^@earendil-works\//,
        'openai',
        'typebox',
        'better-sqlite3',
        'node-pty',
        ...builtinModules,
        /^node:/,
      ],
    },
  },
});
