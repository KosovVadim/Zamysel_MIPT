// Скачивает модель поиска: npm run model. Зависит только от src/embeddings.ts, поэтому слой Docker с моделью не пересобирается при каждой правке кода.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { localEmbedder, MODEL } from '../src/embeddings.ts';

// Ревизия и контрольная сумма закреплены: подменённый файл не запустится.
const base = `https://huggingface.co/${MODEL}/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78`, root = process.env.MODELS_DIR || '.models', dir = join(root, MODEL);
const weights = 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193';
for (const name of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'onnx/model_quantized.onnx']) {
  const target = join(dir, name);
  const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`;
  console.log(`Загрузка ${name}`);
  try {
    const response = await fetch(`${base}/${name}`, { signal: AbortSignal.timeout(900_000) });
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
// Пробный запрос: образ с нерабочей моделью не соберётся ни в CI, ни на стенде.
if ((await (await localEmbedder(root)).embed(['проверка'], 'query'))[0].length !== 384) throw new Error('Модель загрузилась, но вернула вектор другой длины');
console.log(`Модель проверена и сохранена в ${dir}`);
