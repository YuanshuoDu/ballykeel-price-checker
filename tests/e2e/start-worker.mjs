import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../../', import.meta.url));
const wrangler = join(project, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
// Playwright clears this output directory before a suite starts.
const output = join(project, 'test-results');
mkdirSync(output, { recursive: true });
const state = mkdtempSync(join(output, 'd1-'));
const port = process.env.WDI_TEST_PORT ?? '8799';
const options = { cwd: project, stdio: 'inherit' };

const migration = spawnSync(process.execPath, [
  wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state,
], options);
if (migration.error) throw migration.error;
if (migration.status !== 0) throw new Error('Could not migrate the test database.');

const worker = spawn(process.execPath, [
  wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', port, '--persist-to', state,
], options);
const stop = () => worker.kill();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const [code] = await once(worker, 'exit');
process.exitCode = code ?? 1;
