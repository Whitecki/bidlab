import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { required } from '../../server/config.ts';
import { mutants, type Mutant } from './mutants.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const COPIED = ['server', 'migrations', 'contract', 'generator', 'test/contract', 'package.json'];
const WORKERS = Math.min(8, availableParallelism());
const TIMEOUT_MS = 60_000;
const databaseUrl = required(process.env, 'TEST_DATABASE_URL');

interface Outcome {
  passed: number;
  failed: number;
  brokenCode: boolean;
}

function runTests(folder: string, database: string): Promise<Outcome> {
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  const env = { ...process.env, TEST_DATABASE_URL: url.href };
  return new Promise((resolve) => {
    execFile(process.execPath, ['--test', 'test/contract/contract.test.ts'], { cwd: folder, env, maxBuffer: 1e8, timeout: TIMEOUT_MS }, (_error, output) => {
      const count = (name: string) => Number(new RegExp(`^\\S+ ${name} (\\d+)$`, 'm').exec(output)?.[1] ?? 0);
      resolve({ passed: count('pass'), failed: count('fail'), brokenCode: /SyntaxError|ReferenceError/.test(output) });
    });
  });
}

async function applyTo(folder: string, { fault, file, from, to }: Mutant): Promise<void> {
  const source = await readFile(join(folder, file), 'utf8');
  if (source.split(from).length !== 2) throw new Error(`"${fault}" must match ${file} exactly once`);
  await writeFile(join(folder, file), source.replace(from, () => to));
}

async function testCopy(database: string, mutant?: Mutant): Promise<Outcome> {
  const folder = await mkdtemp(join(tmpdir(), 'bidlab-mutant-'));
  try {
    for (const path of COPIED) await cp(join(ROOT, path), join(folder, path), { recursive: true });
    await symlink(join(ROOT, 'node_modules'), join(folder, 'node_modules'));
    if (mutant) await applyTo(folder, mutant);
    return await runTests(folder, database);
  } finally {
    await rm(folder, { recursive: true });
  }
}

function verdict({ passed, failed, brokenCode }: Outcome): string {
  if (brokenCode || passed + failed === 0) return 'BROKEN';
  return failed > 0 ? 'caught' : 'MISSED';
}

async function work(database: string, queue: Mutant[], verdicts: string[]): Promise<void> {
  for (let mutant = queue.shift(); mutant; mutant = queue.shift()) {
    const outcome = await testCopy(database, mutant);
    verdicts.push(verdict(outcome));
    console.log(`${verdict(outcome)}  ${String(outcome.failed).padStart(3)} failed  ${mutant.file}: ${mutant.fault}`);
  }
}

const databases = Array.from({ length: WORKERS }, (_, worker) => `bidlab_mutant_${worker}`);
const server = new pg.Client({ connectionString: databaseUrl });
await server.connect();
try {
  for (const database of databases) await server.query(`CREATE DATABASE ${database}`);
  const healthy = await testCopy(databases[0]!);
  if (healthy.failed > 0 || healthy.passed === 0) throw new Error('The tests must pass before any fault is added');
  const verdicts: string[] = [];
  const queue = [...mutants];
  await Promise.all(databases.map((database) => work(database, queue, verdicts)));
  const caught = verdicts.filter((one) => one === 'caught').length;
  console.log(`\n${caught} of ${mutants.length} faults caught; without a fault ${healthy.passed} tests pass`);
  if (caught < mutants.length) process.exitCode = 1;
} finally {
  for (const database of databases) await server.query(`DROP DATABASE IF EXISTS ${database}`);
  await server.end();
}
