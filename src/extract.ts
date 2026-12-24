// Текст из загруженного файла. PDF недоверенный, поэтому разбирается в отдельном потоке с пределом времени и памяти: сервер продолжает отвечать.
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

export const MAX_PAGES = 300, MAX_TEXT = 2_000_000, NO_TEXT = 'NO_TEXT', TOO_LONG = 'TOO_LONG';
const SECONDS = 60, MEMORY_MB = 512;
type Extracted = { pages: string[] | null; reason: string | null };
const none = (reason: string): Extracted => ({ pages: null, reason });

export async function extract(bytes: Buffer, kind: string): Promise<Extracted> {
  if (kind === 'text') {
    const text = bytes.toString('utf8').replace(/^\uFEFF/, '').trim();
    if (text.length > MAX_TEXT) return none(TOO_LONG);
    return text ? { pages: Array.from({ length: Math.ceil(text.length / 12_000) }, (_, i) => text.slice(i * 12_000, (i + 1) * 12_000)), reason: null } : none(NO_TEXT);
  }
  const worker = new Worker(new URL(import.meta.url), { workerData: { pdf: bytes }, resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB } });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => resolve(none(TOO_LONG)), SECONDS * 1000);
      worker.once('message', resolve);
      worker.once('error', e => (e as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY' ? resolve(none(TOO_LONG)) : reject(e));
      worker.once('exit', () => reject(new Error('Разбор файла прервался')));
    });
  } finally { clearTimeout(timer); await worker.terminate(); }
}
async function readPdf(bytes: Uint8Array): Promise<Extracted> {
  const { extractText, getDocumentProxy } = await import('unpdf');
  let pdf;
  try { pdf = await getDocumentProxy(bytes); } catch { return none('UNREADABLE'); }
  if (pdf.numPages > MAX_PAGES) return none(TOO_LONG);
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = text.map(t => t.replaceAll('\0', '').trim());
  if (pages.reduce((n, p) => n + p.length, 0) > MAX_TEXT) return none(TOO_LONG);
  return pages.some(p => /[\p{L}\p{N}]/u.test(p)) ? { pages, reason: null } : none(NO_TEXT);
}
if (!isMainThread && workerData?.pdf) parentPort!.postMessage(await readPdf(workerData.pdf));
