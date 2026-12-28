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

/** Nano shares a loopback-only llama.cpp instance between search and the chat.
 * No document, request or project setting can choose the destination. */
export async function nanoEmbedder(): Promise<Embedder> {
  const provider: Embedder = {
    model: 'multilingual-e5-small@gguf-q8',
    async embed(texts, kind) {
      const result: number[][] = [];
      for (const text of texts) {
        // E5 on the device has a 1024-token window. A byte ceiling also works
        // for emoji and punctuation. Include the tail of long file fragments.
        const chunks = [];
        let part = '', size = 0;
        for (const char of text) {
          const bytes = Buffer.byteLength(char);
          if (size + bytes > 980) { chunks.push(part); part = ''; size = 0; }
          part += char;
          size += bytes;
        }
        chunks.push(part);
        const sum = Array<number>(384).fill(0);
        for (const chunk of chunks) {
          const response = await fetch('http://127.0.0.1:18312/v1/embeddings', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ input: kind + ': ' + chunk }),
          });
          if (!response.ok) throw Error('Nano E5 HTTP ' + response.status);
          const vector = (await response.json()).data?.[0]?.embedding;
          if (!Array.isArray(vector) || vector.length !== sum.length || !vector.every(Number.isFinite))
            throw Error('Неверный формат вектора E5');
          const norm = Math.hypot(...vector);
          if (!Number.isFinite(norm) || !norm) throw Error('Некорректная норма вектора E5');
          const weight = Math.max(1,chunk.length) / norm;
          for (let i=0; i<sum.length; i++) sum[i] += vector[i] * weight;
        }
        const norm = Math.hypot(...sum);
        if (!Number.isFinite(norm) || !norm) throw Error('Некорректный суммарный вектор E5');
        result.push(sum.map(n => n / norm));
      }
      return result;
    },
  };
  await provider.embed(['проверка'], 'query');
  return provider;
}
