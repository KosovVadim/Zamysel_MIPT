// Локальный запуск отдельной панели на проект. Секреты 404 не наследуются ни Fleet, ни установщиком.
import { execFileSync, fork, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const revision = 'b0e2c04f2545f5b12ce2ebcf30ae6d31b31c3163';
const upstream = 'https://github.com/Kotagiri0/jira-ai-engineer.git';
const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'];
function fail(message: string): never { throw new Error(message); }

function install(dir: string, env: NodeJS.ProcessEnv) {
  const root = join(dir, revision);
  const run = (cwd: string, cmd: string, args: string[]) => execFileSync(cmd, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000,
  }).trim();
  const verify = (cwd: string) => {
    if (!lstatSync(cwd).isDirectory() || !lstatSync(join(cwd, '.git')).isDirectory() ||
        run(cwd, 'git', ['rev-parse', 'HEAD']) !== revision ||
        run(cwd, 'git', ['status', '--porcelain']) || existsSync(join(cwd, 'config', 'local.json')))
      fail('Копия Jira AI Engineer изменена. Сохраните её отдельно и повторите запуск.');
  };
  const deps = (cwd: string) => {
    if (existsSync(join(cwd, 'node_modules'))) return;
    const npm = process.env.npm_execpath;
    run(cwd, npm ? process.execPath : 'npm', [
      ...(npm ? [npm] : []), 'ci', '--ignore-scripts', '--omit=optional', '--omit=dev', '--no-audit', '--no-fund',
    ]);
  };
  if (!existsSync(root)) {
    console.log('Подготавливаю Jira AI Engineer ' + revision.slice(0, 7) + '…');
    const staging = mkdtempSync(join(dir, '.install-'));
    try {
      run(staging, 'git', ['init', '--quiet']);
      run(staging, 'git', ['fetch', '--depth=1', '--no-tags', upstream, revision]);
      run(staging, 'git', ['checkout', '--quiet', '--detach', revision]);
      verify(staging);
      deps(staging);
      renameSync(staging, root);
    } finally { rmSync(staging, { recursive: true, force: true }); }
  } else {
    verify(root);
    deps(root);
  }
  return root;
}

// Панель сама создаёт admin-token и vault-key с правами 0600. О готовности сообщаем
// только после успешного bind, чтобы не отдать токен чужому процессу на занятом порту.
async function panel() {
  const load = (file: string) => import(pathToFileURL(resolve('src', file)).href);
  const { loadConfig } = await load('config.js');
  const { createFleetServer } = await load('fleet/server.js');
  const server = await createFleetServer(loadConfig());
  process.on('disconnect', () => server.close());
  process.send!('ready');
}

async function start() {
  const project = process.argv[2]?.toLowerCase();
  if (process.argv.length !== 3 || !z.uuid().safeParse(project).success)
    fail('Укажите UUID существующего локального проекта. Пример команды — npm run jira:local -- <UUID>.');
  const { readConfig } = await import('../src/runtime.ts');
  const config = readConfig();
  const url = new URL(config.publicUrl), port = Number(process.env.ZAMYSEL_JAI_LOCAL_PORT || 7317);
  if (config.mode !== 'local' || !loopback.includes(config.host) || !loopback.includes(url.hostname) ||
      url.protocol !== 'http:' || url.href !== url.origin + '/' || Number(url.port || 80) !== config.port ||
      (config.databaseUrl && !loopback.includes(new URL(config.databaseUrl).hostname)))
    fail('Для совместного запуска нужен локальный режим, адрес HTTP на localhost и локальная база.');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === config.port)
    fail('Укажите свободный порт панели в ZAMYSEL_JAI_LOCAL_PORT, отличный от PORT.');

  process.umask(0o077);
  const base = join(config.dataDir, 'jira-fleet'), state = join(base, 'projects', project);
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const cleanEnv = { PATH: process.env.PATH, HOME: state, GIT_TERMINAL_PROMPT: '0' };
  const cwd = install(base, cleanEnv);
  const children = new Set<ChildProcess>();
  let closing = false;
  function stop(failed = false) {
    if (closing) return;
    closing = true;
    if (failed) process.exitCode = 1;
    for (const child of children) child.kill('SIGTERM');
  }
  function track(child: ChildProcess) {
    children.add(child);
    child.once('error', () => stop(true));
    child.once('exit', (code, signal) => {
      children.delete(child);
      stop(code !== 0 && signal !== 'SIGINT' && signal !== 'SIGTERM');
    });
    return child;
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop());
  const fleet = track(fork(new URL(import.meta.url), ['--panel'], {
    cwd, env: { ...cleanEnv, JAI_HOST: '127.0.0.1', JAI_PORT: String(port), JAI_RUNTIME_ROOT: state },
    execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  }));
  fleet.once('message', message => {
    if (closing || message !== 'ready') return;
    try {
      const file = join(state, 'fleet', 'admin-token'), stat = lstatSync(file);
      if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077))) fail('Проверьте права на admin-token.');
      const token = readFileSync(file, 'utf8').trim();
      if (!/^[\w-]{43}$/.test(token)) fail('Некорректный admin-token.');
      track(spawn(process.execPath, ['src/server.ts'], {
        stdio: 'inherit',
        env: { ...process.env, ZAMYSEL_JAI_PROJECT_ID: project, ZAMYSEL_JAI_ADMIN_TOKEN: token,
          ZAMYSEL_JAI_URL: 'http://127.0.0.1:' + port },
      }));
      console.log('Ноды проекта — ' + url.origin + '/#/p/' + project + '/nodes');
    } catch {
      console.error('Не удалось запустить Замысел. Проверьте права на каталог панели и admin-token.');
      stop(true);
    }
  });
}

try {
  if (process.send && process.argv[2] === '--panel') await panel();
  else await start();
} catch (error) {
  console.error(error instanceof Error && 'code' in error && error.code === 'EADDRINUSE'
    ? 'Порт панели занят. Остановите другую панель или задайте ZAMYSEL_JAI_LOCAL_PORT.'
    : error instanceof Error && !('code' in error) ? error.message : 'Не удалось подготовить Jira AI Engineer. Проверьте адреса, Git, npm и доступ к каталогу данных.');
  process.exitCode = 1;
}
