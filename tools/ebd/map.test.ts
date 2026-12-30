import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';
import { build } from './build.ts';

const dir = mkdtempSync(join(tmpdir(), 'zamysel-ebd-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const graph = build(dir);

test('Каждый переход ссылается на исходник, обе вершины и существующую строку', () => {
  const sources = new Map(graph.nodes.map(n => [n.file, readFileSync(n.file, 'utf8').split(/\r?\n/)]));
  const names = new Set(graph.nodes.map(n => n.id));
  assert.equal(names.size, graph.nodes.length);
  for (const n of graph.nodes) assert.ok(n.line > 0 && n.end >= n.line && n.end <= sources.get(n.file)!.length, n.id);
  for (const edge of graph.edges) {
    assert.ok(names.has(edge.from) && names.has(edge.to), JSON.stringify(edge));
    const line = sources.get(edge.file)![edge.line - 1];
    assert.ok(line?.trim(), JSON.stringify(edge));
    if (edge.kind === 'relation') assert.ok(line.includes(edge.label));
    if (edge.kind === 'read' || edge.kind === 'write') assert.ok(line.includes(edge.to));
  }
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'graph.json'), 'utf8')), JSON.parse(JSON.stringify(graph)));
  assert.ok(!('sources' in graph));
});

test('Одноимённые обработчики очередей и MCP сохраняют свои вызовы', () => {
  for (const id of ['mostJobs.run', 'createMcp.run', 'mostJobs.drain', 'deadlineEvents.drain'])
    assert.ok(graph.nodes.some(node => node.id === id), id);
  assert.ok(graph.edges.some(e => e.from === 'mostJobs.drain' && e.to === 'mostJobs.run' && e.kind === 'call'));
  assert.ok(graph.edges.some(e => e.from === 'mostJobs.run' && e.to === 'Graph.atomic' && e.kind === 'call'));
  assert.ok(graph.edges.some(e => e.from === 'createMcp' && e.to === 'createMcp.run' && e.kind === 'call'));
});

test('MCP и МОСТ используют один каталог с отдельными обработчиками инструментов', () => {
  const calls = (from: string, to: string) => graph.edges.some(e => e.kind === 'call' && e.from === from && e.to === to);
  for (const adapter of ['createMcp', 'mostCatalog']) assert.ok(calls(adapter, 'projectTools'), adapter);
  const handlers = {
    projects: 'Graph.manifest', query: 'nodeContext', mutate: 'Graph.mutate',
    sync: 'Graph.sync', members: 'Access.members', files: 'Files.read',
  };
  for (const [name, target] of Object.entries(handlers)) {
    const id = 'MCP ' + name;
    const tool = graph.nodes.find(n => n.id === id);
    assert.equal(tool?.kind, 'mcp', id);
    assert.equal(tool?.file, 'src/project-tools.ts', id);
    assert.ok(calls('projectTools', id), id);
    assert.ok(calls(id, target), target);
  }
});

test('Для link и patch найдены разные вызовы #save, а у about есть правило схемы', () => {
  const get = (id: string) => graph.scenarios.find(s => s.id === id)!;
  const link = get('link');
  const route = get('dispatch');
  assert.equal(route.relation?.label, 'routed_to');
  assert.ok(route.links.some(e => e.from === 'dispatch' && e.to === 'matchesKeyword'));
  assert.ok(get('sync').related.includes('matches'));
  const save = (id: string) => get(id).links.find(e => e.to === 'Graph.#save')!;
  assert.notEqual(save('link').line, save('patch').line);
  assert.match(readFileSync(save('link').file, 'utf8').split('\n')[save('link').line - 1], /op.op === 'link'/);
  assert.equal(link.relation?.label, 'about');
  assert.equal(link.relation?.from, 'task');
  assert.equal(link.relation?.to, '*');
  assert.ok(link.links.some(e => e.to === 'edges' && e.label === 'INSERT'));
  assert.ok(link.links.some(e => e.from === 'MCP mutate' && e.to === 'Graph.mutate'));
  assert.ok(link.links.some(e => e.from.startsWith('POST ') && e.to === 'Graph.mutate'));
  assert.ok(graph.edges.some(e => e.from === 'Graph.get' && e.to === 'edges' && e.kind === 'read'));
  assert.ok(graph.edges.some(e => e.from === 'Graph.#save' && e.to === 'edges' && e.label === 'DELETE'));
});

test('Автономная карта открывает переход, исходник, схему, поиск и JSON на компьютере и телефоне', async () => {
  const browser = await (process.env.UI_BROWSER === 'webkit' ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors: string[] = [];
    page.setDefaultTimeout(4500);
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => { if (/^https?:/.test(r.url())) errors.push(r.url()); });
    await page.goto(pathToFileURL(join(dir, 'index.html')).href);
    for (const s of graph.scenarios) {
      await page.click(`nav [data-scenario="${s.id}"]`);
      assert.equal(await page.textContent('h1'), s.title);
      assert.equal(await page.locator('#wires [data-edge]').count(), s.links.length);
      assert.equal(await page.locator('[data-edge="-1"]').count(), 0);
    }
    await page.click('nav [data-scenario="link"]');
    await page.locator('aside .rel').filter({ hasText: 'Graph.#save' }).click();
    assert.equal(await page.textContent('h3'), 'Graph.#save');
    assert.match(await page.innerText('aside .hl'), /this.#save/);
    await page.click('[data-source]');
    assert.match(await page.innerText('#file .hl'), /this.#save/);
    await page.keyboard.press('Escape');
    await page.click('#agent');
    const json = JSON.parse(await page.inputValue('textarea'));
    assert.equal(json.selectedEdge.to, 'Graph.#save');
    assert.equal(json.scenario.relation.label, 'about');
    await page.keyboard.press('Escape');
    await page.click('[data-focus]');
    assert.ok(await page.locator('aside .rel').count() > 5);
    await page.goBack();
    assert.equal(await page.textContent('h3'), 'Graph.#save');
    await page.click('#heading [data-edge]');
    assert.equal(await page.textContent('h3'), 'Задача');
    assert.match(await page.textContent('aside .hl') || '', /about/);
    await page.keyboard.press('/');
    await page.fill('input', 'advised_by');
    await page.click('#results [data-node="startup"]');
    assert.equal(await page.textContent('h3'), 'Стартап');
    await page.click('.node[data-node="expert"]');
    assert.equal(await page.textContent('h3'), 'Эксперт');
    await page.setViewportSize({ width: 360, height: 740 });
    for (const s of graph.scenarios) {
      await page.click('#menu');
      await page.click(`nav [data-scenario="${s.id}"]`);
      assert.ok(await page.locator('#canvas').evaluate(el => el.scrollWidth <= el.clientWidth), s.id);
    }
    await page.click('.node.selected');
    await page.waitForSelector('aside.open');
    await page.click('#close');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
