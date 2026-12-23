import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Граница провайдера: другой источник векторов подключается реализацией этого интерфейса. */
export interface Embedder { model: string; embed(texts: string[], kind: 'query' | 'passage'): Promise<number[][]> }

export const MODEL = 'Xenova/multilingual-e5-small';
/** Модель работает внутри процесса: тексты ОСП не уходят внешнему провайдеру. Сеть в рантайме не используется. */
export async function localEmbedder(dir: string): Promise<Embedder> {
  if (!existsSync(join(dir, MODEL, 'onnx', 'model_quantized.onnx'))) throw new Error(`Модель не найдена в ${dir}. Выполните npm run model.`);
  const { env, pipeline } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.localModelPath = `${dir}/`;
  const run = await pipeline('feature-extraction', MODEL, { dtype: 'q8', device: 'cpu' });
  return {
    model: `${MODEL}@q8`,
    embed: async (texts, kind) => (await run(texts.map(t => `${kind}: ${t}`), { pooling: 'mean', normalize: true })).tolist() as number[][],
  };
}
