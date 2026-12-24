import { build } from 'vite';
import { builtinModules, createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

interface SmokeConfig {
  external: (string | RegExp)[];
  timeout: number;
  minify?: boolean;
}

const smokes: Record<string, SmokeConfig> = {
  'runtime-smoke': {
    external: ['node-pty', /^@earendil-works\//],
    timeout: 45000,
    minify: false,
  },
  'workspace-smoke': { external: ['node-pty', /^@earendil-works\//], timeout: 60000 },
  'remote-smoke': {
    external: ['node-pty', /^@earendil-works\//],
    timeout: 180000,
    minify: false,
  },
  'desktop-smoke': { external: ['node-pty', /^@earendil-works\//], timeout: 60000 },
  'pdf-smoke': { external: ['node-pty', /^@earendil-works\//], timeout: 120000 },
  'terminal-smoke': { external: ['node-pty', /^@earendil-works\//], timeout: 60000 },
  'agent-smoke': { external: ['node-pty', /^@earendil-works\//], timeout: 180000 },
};

const name = process.argv[2] ?? '';
const smoke = smokes[name];
if (!smoke) {
  console.error(`未知冒烟：${name}（可选 ${Object.keys(smokes).join(' / ')}）`);
  process.exit(1);
}

await build({
  configFile: false,
  envDir: false,
  build: {
    target: 'node24',
    outDir: '.tools',
    emptyOutDir: false,
    ...(smoke.minify === false ? { minify: false } : {}),
    lib: {
      entry: `scripts/smoke/${name}.ts`,
      formats: ['cjs'],
      fileName: () => `${name}.cjs`,
    },
    rolldownOptions: {
      external: ['electron', 'better-sqlite3', ...smoke.external, ...builtinModules, /^node:/],
    },
  },
});
const require = createRequire(import.meta.url);
const result = spawnSync(
  require('electron') as string,
  [`.tools/${name}.cjs`, ...process.argv.slice(3)],
  {
    stdio: 'inherit',
    timeout: smoke.timeout,
  },
);
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
