import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';

const shell: boolean = process.platform === 'win32';
let failed: boolean = false;

function run(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): boolean {
  const result: SpawnSyncReturns<Buffer> = spawnSync(command, args, { stdio: 'inherit', shell, env });
  if (result.error) console.error(result.error);
  return result.status === 0;
}

function runMode(mode: 'browser' | 'desktop'): void {
  console.log(`\n=== ${mode.toUpperCase()} FEATURE TESTS ===`);
  rmSync('.nyc_output', { recursive: true, force: true });
  const passed: boolean = run('npx', ['playwright', 'test'], { ...process.env, TEST_MODE: mode });
  if (!passed) failed = true;
  if (!existsSync('.nyc_output')) {
    console.error(`No coverage was collected for ${mode}.`);
    failed = true;
    return;
  }
  const raw: string = `.nyc_output-${mode}`;
  rmSync(raw, { recursive: true, force: true });
  renameSync('.nyc_output', raw);
  console.log(`\n=== ${mode.toUpperCase()} COVERAGE ===`);
  if (!run('npx', ['nyc', 'report', `--temp-dir=${raw}`, `--report-dir=coverage/${mode}`, '--reporter=text', '--reporter=html', '--reporter=lcov'])) failed = true;
}

for (const name of ['coverage', '.nyc_output', '.nyc_output-browser', '.nyc_output-desktop']) rmSync(name, { recursive: true, force: true });
mkdirSync('coverage', { recursive: true });
runMode('browser');
console.log('\n=== BUILDING INSTRUMENTED DESKTOP APP ===');
const built: boolean = run('npx', ['vite', 'build', '--mode', 'desktop'], { ...process.env, VITE_COVERAGE: 'true' }) &&
  run('npx', ['esbuild', 'desktop/main.ts', '--bundle', '--platform=node', '--format=cjs', '--external:electron', '--outfile=desktop-dist/main.cjs']) &&
  run('npx', ['esbuild', 'desktop/preload.ts', '--bundle', '--platform=node', '--format=cjs', '--external:electron', '--outfile=desktop-dist/preload.cjs']);
if (built) runMode('desktop');
else { console.error('Desktop test build failed.'); failed = true; }
process.exit(failed ? 1 : 0);
