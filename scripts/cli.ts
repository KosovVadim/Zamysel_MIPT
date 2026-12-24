// Служебные команды. С локальной базой PGlite запускать при остановленном сервере.
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { openapi } from '../src/contract.ts';
import { migrate } from '../src/db.ts';
import { MODEL } from '../src/embeddings.ts';
import { createRuntime, readConfig } from '../src/runtime.ts';

const { positionals: [command], values: v } = parseArgs({ allowPositionals: true, options: { login: { type: 'string' }, name: { type: 'string' }, project: { type: 'string' }, source: { type: 'string' }, file: { type: 'string' }, as: { type: 'string' } } });
const need = (k: keyof typeof v) => { if (!v[k]) throw new Error(`Укажите --${k}`); return v[k]!; };

if (command === 'openapi') {
  await writeFile(join(import.meta.dirname, '..', 'docs', 'openapi.json'), `${JSON.stringify(openapi(), null, 1)}\n`);
} else if (command === 'model') {
  // Ревизия и контрольная сумма закреплены: подменённый файл не запустится.
  const base = `https://huggingface.co/${MODEL}/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78`, dir = join(readConfig().modelsDir, MODEL);
  const weights = 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193';
  for (const name of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'onnx/model_quantized.onnx']) {
    const target = join(dir, name);
    const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`;
    console.log(`Загрузка ${name}`);
    try {
      const response = await fetch(`${base}/${name}`, { signal: AbortSignal.timeout(300_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (name.endsWith('.onnx') && createHash('sha256').update(bytes).digest('hex') !== weights) throw new Error('Контрольная сумма модели не совпала');
      await mkdir(dirname(target), { recursive: true });
      await writeFile(temporary, bytes, { flag: 'wx' });
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw new Error(`Не удалось установить ${name}: ${(error as Error).message}`, { cause: error });
    }
  }
  console.log(`Модель сохранена в ${dir}`);
} else {
  const config = readConfig(), { app, db, close } = await createRuntime(config);
  try {
    if (command === 'migrate') console.log('Применено:', (await migrate(db)).join(', ') || 'новых миграций нет');
    else if (command === 'user') {
      const password = randomBytes(12).toString('base64url'), user = await app.access.createUser({ login: need('login'), name: need('name'), password });
      const file = join(config.dataDir, `account-${user.id}.json`);
      await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
      await writeFile(file, JSON.stringify({ login: user.login, password }), { mode: 0o600, flag: 'wx' });
      console.log(`Учётная запись создана. Пароль лежит в ${file}: передайте его лично и удалите файл.`);
    } else if (command === 'demo' || command === 'demo-reset') {
      if (config.mode === 'production') throw new Error('Демоданные в production запрещены');
      const { resetDemo, seedDemo } = await import('../demo/seed.ts');
      await migrate(db);
      if (command === 'demo-reset') console.log(`Удалено демопроектов: ${await resetDemo(app)}`);
      const d = await seedDemo(app, config.dataDir);
      console.log(`Демопроект готов: ${d.projectId}\nЛогины и пароли: ${d.accountsFile}`);
    } else if (command === 'import') {
      const { importSource } = await import('../src/sources.ts');
      const [u] = await db.query<{ id: string }>('select id from users where login = $1', [need('as')]);
      if (!u) throw new Error('Нет пользователя --as');
      console.log(JSON.stringify(await importSource(app, { userId: u.id, channel: 'system' }, need('project'), need('source'), async () => JSON.parse(await readFile(need('file'), 'utf8'))), null, 2));
      await app.files.idle();
    } else if (command === 'reindex') { await app.files.reindex(); console.log('Индекс построен заново.'); }
    else { console.error('Команды: migrate, model, openapi, user, demo, demo-reset, import, reindex'); process.exitCode = 1; }
  } finally { await close(); }
}
