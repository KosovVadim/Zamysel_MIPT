import { Fault } from './domain.js';

export const MAX_READABLE_BYTES = 4 * 1024 * 1024;
const PAGE_CHARACTERS = 12000;

export async function readAttachmentText(
  format: 'text' | 'pdf',
  stream: ReadableStream<Uint8Array>,
  offset: number,
) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_READABLE_BYTES) {
        await reader.cancel();
        throw new Fault('TOO_LARGE', 'Чтение через MCP ограничено файлами до 4 МиБ.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks);
  let text: string;
  try {
    if (format === 'pdf') {
      const { getResolvedPDFJS, extractText } = await import('unpdf');
      const { getDocument } = await getResolvedPDFJS();
      const loading = getDocument({ data: new Uint8Array(bytes), disableFontFace: true });
      try {
        const pdf = await loading.promise;
        if (pdf.numPages > 150) throw new Fault('TOO_LARGE', 'Для чтения через MCP разделите PDF на части до 150 страниц.');
        const extraction = await extractText(pdf, { mergePages: false });
        text = extraction.text.map((page, index) => page.trim() ? `[Страница ${index + 1}]\n${page}` : '').filter(Boolean).join('\n\n');
      } finally {
        await loading.destroy();
      }
    } else {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault('UNREADABLE_FILE', 'Не удалось извлечь текст. Сохраните файл как UTF-8 или PDF с текстовым слоем.');
  }
  if (!text.trim() || text.includes('\u0000')) {
    throw new Fault('NO_TEXT', 'В файле нет читаемого текста. Для скана загрузите версию с текстовым слоем.');
  }
  if (offset >= text.length && offset !== 0) throw new Fault('INVALID_OFFSET', 'Начните чтение с offset=0.');
  let end = Math.min(offset + PAGE_CHARACTERS, text.length);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
}
