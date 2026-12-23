import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { fragments, split } from '../src/index-text.ts';
import { preset } from '../src/preset.ts';
import { code, setup } from './helpers.ts';

let t: Awaited<ReturnType<typeof setup>>;
before(async () => { t = await setup(); });
after(() => t.close());
const bytes = (v: string | Buffer) => new Blob([new Uint8Array(Buffer.from(v))]).stream();
async function upload(name: string, mime: string, data: Buffer | string, who = t.anna) {
  const body = Buffer.from(data), up = await t.files.prepare(who, t.projectId, { name, mime, size: body.length, requestId: name });
  await t.files.transfer(up.url.split('/files/')[1], 'PUT', bytes(body));
  const r = await t.files.complete(who, t.projectId, { uploadId: up.uploadId, requestId: name });
  await t.files.idle();
  return { ...r, uploadId: up.uploadId };
}

test('PDF с текстовым слоем читается по страницам и находится с номером страницы', async () => {
  const f = await upload('Памятка.pdf', 'application/pdf', await readFile('demo/pamyatka.pdf'));
  const again = await t.files.complete(t.anna, t.projectId, { uploadId: f.uploadId, requestId: 'x' });
  assert.equal(again.fileId, f.fileId, 'повторное завершение не создаёт второй файл');
  const r = await t.files.read(t.boris, t.projectId, f.fileId);
  assert.deepEqual([r.status, r.pageCount, r.page, r.nextPage], ['ready', 2, 1, 2]);
  assert.match(r.text!, /Трекер встречается/);
  const [hit] = (await t.search.search(t.boris, { mode: 'search', projectId: t.projectId, text: 'билеты на выставки' })).items;
  assert.deepEqual([hit.id, hit.source.page], [f.fileId, 2]);
});
test('A13: PDF без текста доступен, но не считается проиндексированным', async () => {
  const f = await upload('Скан.pdf', 'application/pdf', await readFile('tests/fixtures/no-text.pdf')), r = await t.files.read(t.anna, t.projectId, f.fileId, undefined, true);
  assert.deepEqual([r.status, r.reason, r.text], ['failed', 'NO_TEXT', null]); assert.match(r.explanation!, /нет текстового слоя/);
  const d = await t.files.transfer(r.downloadUrl!.split('/files/')[1], 'GET', null);
  assert.equal(d!.size, (await readFile('tests/fixtures/no-text.pdf')).length); await d!.body.cancel();
});
test('ссылки закрываются отзывом доступа и удалением файла', async () => {
  const f = await upload('Заметки.md', 'text/markdown', '# План\nПозвонить партнёру'), link = async () => (await t.files.read(t.boris, t.projectId, f.fileId, undefined, true)).downloadUrl!.split('/files/')[1];
  const url = await link(), up = (await t.files.prepare(t.boris, t.projectId, { name: 'a.txt', mime: 'text/plain', size: 1, requestId: 'a' })).url.split('/files/')[1];
  await t.access.removeMember(t.anna, t.projectId, t.borisId);
  await assert.rejects(t.files.transfer(url, 'GET', null), code('LINK_EXPIRED')); await assert.rejects(t.files.transfer(up, 'PUT', bytes('a')), code('LINK_EXPIRED'));
  await t.access.acceptInvite(t.boris, await t.token());
  const second = await link();
  await t.ok(t.anna, { op: 'delete', objectId: f.fileId, baseVersion: 1 });
  await assert.rejects(t.files.transfer(second, 'GET', null), code('LINK_EXPIRED'));
});
test('размер и настоящий тип проверяются', async () => {
  await assert.rejects(upload('Подделка.pdf', 'application/pdf', 'просто текст'), code('TYPE_MISMATCH'));
  await assert.rejects(upload('Бинарный.txt', 'text/plain', Buffer.from([0xff, 0xfe, 0, 1])), code('TYPE_MISMATCH'));
  assert.throws(() => t.files.prepare(t.anna, t.projectId, { name: 'a.exe', mime: 'application/x-msdownload', size: 5, requestId: 'e' }), code('UNSUPPORTED_TYPE'));
  const up = await t.files.prepare(t.anna, t.projectId, { name: 'b.txt', mime: 'text/plain', size: 3, requestId: 'b' }), token = up.url.split('/files/')[1];
  await assert.rejects(t.files.transfer(token, 'PUT', bytes('длиннее')), code('TOO_LARGE')); await assert.rejects(t.files.transfer(token, 'PUT', bytes('ab')), code('SIZE_MISMATCH'));
  await assert.rejects(t.files.complete(t.anna, t.projectId, { uploadId: up.uploadId, requestId: 'b' }), code('NOT_UPLOADED'));
});
test('после завершения загрузки байты нельзя подменить, брошенная загрузка удаляется', async () => {
  const start = async (name: string) => { const up = await t.files.prepare(t.anna, t.projectId, { name, mime: 'text/plain', size: 5, requestId: name }), token = up.url.split('/files/')[1]; await t.files.transfer(token, 'PUT', bytes('hello')); return { ...up, token }; };
  const up = await start('c.txt'), { fileId } = await t.files.complete(t.anna, t.projectId, { uploadId: up.uploadId, requestId: 'c' });
  await assert.rejects(t.files.transfer(up.token, 'PUT', bytes('12345')), code('LINK_EXPIRED')); await t.files.idle();
  assert.equal((await t.files.read(t.anna, t.projectId, fileId)).text, 'hello');
  const left = await start('d.txt'), [{ object_key }] = await t.db.query('select object_key from transfers where id = $1', [left.uploadId]);
  assert.ok((await readdir(t.files.dir)).includes(object_key));
  await t.db.query(`update transfers set expires_at = now() - interval '2 hours' where id = $1`, [left.uploadId]); await t.files.idle();
  assert.ok(!(await readdir(t.files.dir)).includes(object_key)); await assert.rejects(t.files.complete(t.anna, t.projectId, { uploadId: left.uploadId, requestId: 'd' }), code('NOT_FOUND'));
});
test('PDF, который раздувается при распаковке, не останавливает сервер', async () => {
  let worst = 0, last = performance.now(); const pulse = setInterval(() => { worst = Math.max(worst, performance.now() - last); last = performance.now(); }, 20);
  const f = await upload('Бомба.pdf', 'application/pdf', bomb(8)); clearInterval(pulse);
  assert.equal((await t.files.read(t.anna, t.projectId, f.fileId)).reason, 'TOO_LONG'); assert.ok(worst < 1500, `сервер молчал ${Math.round(worst)} мс`);
});
test('задача, которая каждый раз обрывает процесс, после пяти попыток снимается с очереди', async () => {
  const f = await upload('Обрыв.txt', 'text/plain', 'текст');
  await t.db.query(`insert into outbox(object_id, kind, text_version, attempts, status) values ($1,'extract',1,5,'processing')`, [f.fileId]); await t.files.idle();
  assert.deepEqual(await t.db.query('select status from outbox where object_id = $1 and kind = $2', [f.fileId, 'extract']), [{ status: 'failed' }]);
  assert.equal((await t.files.retry(t.anna, t.projectId, f.fileId)).ok, true); await t.files.idle(); assert.equal((await t.files.read(t.anna, t.projectId, f.fileId)).status, 'ready');
});
test('длинный текст делится по разделам, короткая карточка остаётся целой', () => {
  const def = preset('osp').types.note, long = `# Первый\n${'Предложение о работе. '.repeat(120)}\n# Второй\nКоротко.`;
  const parts = fragments('Т', { body: long }, def, null);
  assert.ok(parts.length > 2 && parts.every(p => p.text.length <= 1400)); assert.deepEqual([...new Set(parts.map(p => p.section))], ['Первый', 'Второй']);
  assert.equal(fragments('Т', { summary: 'Кратко', body: 'Текст' }, def, null).length, 1);
  assert.ok(split('а'.repeat(5000)).length < 10, 'сплошной текст не зацикливает деление');
  assert.ok(split('а'.repeat(5000) + ' конец').join('').length >= 5005, 'сплошной текст не теряется');
  const started = performance.now(); split('а'.repeat(2_000_000)); assert.ok(performance.now() - started < 1000, 'время деления растёт линейно');
});

/** Одна страница PDF: несколько килобайт на диске, mb мегабайт команд вывода текста после распаковки. */
function bomb(mb: number) {
  const stream = deflateSync(Buffer.from(`BT /F1 9 Tf ${'(aaaaaaaa) Tj 0 0 Td '.repeat(mb * 1e6 / 21)}ET`)), parts = [Buffer.from('%PDF-1.4\n')], at: number[] = [], size = () => parts.reduce((n, p) => n + p.length, 0);
  for (const [i, body] of [['<</Type/Catalog/Pages 2 0 R>>'], ['<</Type/Pages/Kids[3 0 R]/Count 1>>'], ['<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>'],
    [`<</Length ${stream.length}/Filter/FlateDecode>>stream\n`, stream, '\nendstream'], ['<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>']].entries()) {
    at.push(size()); parts.push(Buffer.from(`${i + 1} 0 obj\n`), ...body.map(b => Buffer.from(b as string)), Buffer.from('\nendobj\n'));
  }
  const xref = size();
  return Buffer.concat([...parts, Buffer.from(`xref\n0 6\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`)]);
}
