import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit, type Page } from 'playwright';

// Общий компонент графа в гостевом чате и в окне проекта. Запросы к серверу не нужны.
async function fixture(page: Page) {
  await page.route('http://graph.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') {
      await route.fulfill({ contentType: 'text/html', body: `<!doctype html>
        <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="stylesheet" href="/app.css">
        <link rel="stylesheet" href="/infobot.css">
        <link rel="stylesheet" href="/knowledge.css">
        <link rel="stylesheet" href="/themes.css">
        <dialog id="graph"><div id="graphBody"></div></dialog>
        <script type="module">
          import { knowledgeGraph } from '/knowledge.js';
          const items = [
            { id: 'a', type: 'note', title: 'Ёмкость архива' },
            { id: 'b', type: 'note', title: 'Отдельно' },
            { id: 'c', type: 'shared_context', title: 'Регламент' },
            { id: 'd', type: 'node', title: 'Исполнитель', links: [{relation: 'context', toId: 'a'}] },
            { id: 'e', type: 'task', title: 'Расчёт', links: [{relation:'routed_to',toId:'d'}], sources:['a','a','deleted'] },
          ];
          let graph;
          window.redraw = () => {
            graph?.destroy();
            graph = knowledgeGraph({ items, previous: graph?.state,
              storageKey: location.search ? undefined : 'unit', open(id) { document.title = id; } });
            document.querySelector('#graphBody').replaceChildren(graph.root);
          };
          document.querySelector('#graph').showModal();
          window.redraw();
        </script>` });
    } else if (/^\/[a-z\d.-]+$/.test(path)) {
      await route.fulfill({ path: 'public' + path });
    } else await route.abort();
  });
  await page.goto('http://graph.test/');
  await page.waitForSelector('output:has-text("%")');
}

test('Граф · фильтры, два шага, сохранение центра и ручной раскладки, гостевая вкладка', async () => {
  const browser = await (process.env.UI_BROWSER === 'webkit' ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await fixture(page);
    const count = () => page.locator('.graph-count').innerText();
    const search = page.getByLabel('Поиск в графе', { exact: true });
    const center = page.getByLabel('Объект графа');
    const relation = page.getByLabel('Вид связи');
    const archive = page.getByRole('button', { name: 'Заметка · Ёмкость архива' });
    const restore = page.getByLabel('Сбросить расположение узлов');
    assert.equal(await count(), '5 узлов · 4 связи');
    await relation.selectOption('source');
    assert.equal(await count(), '2 узла · 1 связь', 'повтор фрагмента не создаёт ещё одно ребро');
    await search.fill('нет совпадений');
    await page.getByLabel('Сбросить фильтры').press('Enter');
    assert.equal(await count(), '5 узлов · 4 связи');
    await page.getByLabel('Заметка · 2').press('Enter');
    assert.equal(await count(), '2 узла · 0 связей');
    await search.fill('АРХИВА емк');
    assert.equal(await count(), '1 узел · 0 связей');
    await search.press('Enter');
    assert.equal(await center.inputValue(), 'a');
    assert.equal(await count(), '3 узла · 3 связи');
    await page.getByLabel('Показать связи на два шага').press('Enter');
    assert.equal(await count(), '4 узла · 4 связи', 'общий контекст доступен через ноду');
    await search.fill('Регламент');
    await page.evaluate('window.redraw()');
    await page.waitForSelector('output:has-text("%")');
    assert.equal(await search.inputValue(), 'Регламент');
    assert.equal(await count(), 'Найдено 1 · 3 узла · 2 связи', 'виден путь к найденному документу');
    assert.equal(await center.inputValue(), 'a');
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    await page.getByLabel('Предыдущий центр графа').press('Enter');
    assert.equal(await center.inputValue(), '');
    await archive.press('Shift+Enter');
    assert.equal(await center.inputValue(), 'a');
    await center.selectOption('');
    await archive.press('ArrowRight');
    assert.equal(await restore.isEnabled(), true);
    const values = () => page.evaluate(() => JSON.stringify(sessionStorage));
    assert.doesNotMatch(await values(), /Ёмкость|Регламент/);
    await page.reload();
    await page.waitForSelector('output:has-text("%")');
    assert.equal(await restore.isEnabled(), true);
    await restore.press('Enter');
    assert.equal(await restore.isDisabled(), true);
    const mode = page.getByLabel('Переходить по связям при нажатии на узел');
    await mode.press('Enter');
    await archive.press('Enter');
    assert.equal(await center.inputValue(), 'a');
    assert.equal(await page.title(), '', 'в режиме «Связи» карточка не открывается');
    await mode.press('Enter');
    await archive.press('Enter');
    assert.equal(await page.title(), 'a', 'обычное нажатие открывает карточку');
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('http://graph.test/?guest');
    await archive.press('ArrowDown');
    assert.equal(await values(), '{}', 'гостевая раскладка не попадает в хранилище');
    for (const [width, height] of [[320, 568], [844, 390], [1366, 920]]) {
      await page.setViewportSize({ width, height });
      const fits = await page.locator('#graph').evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
      assert.ok(fits, 'Панель графа при ' + width + '×' + height);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
