// Пересобирает учебные PDF: с текстовым слоем (demo/) и без него (tests/fixtures/).
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
await mkdir('tests/fixtures', { recursive: true });
const browser = await chromium.launch(), page = await browser.newPage();
await page.setContent(`<style>body{font:15px/1.6 Arial;margin:40px}h1{font-size:22px}section{break-after:page}</style>
<section><h1>Памятка трекера · Демоданные</h1><p>Трекер встречается с командой раз в две недели и после каждой встречи обновляет карточку стартапа: стадию, запрос и ближайший шаг.</p><p>Если команда не отвечает десять дней, трекер пишет руководителю программы и отмечает препятствие в задаче.</p></section>
<section><h1>Возмещение расходов</h1><p>Билеты на отраслевые выставки возмещаются по чекам в течение тридцати дней после поездки. Согласовать поездку нужно заранее, не позднее чем за неделю.</p></section>`);
await page.pdf({ path: 'demo/pamyatka.pdf', format: 'A4' });
await page.setContent('<svg width="400" height="400"><circle cx="200" cy="200" r="150" fill="#ccc"/></svg>');
await page.pdf({ path: 'tests/fixtures/no-text.pdf', format: 'A4' });
await browser.close();
