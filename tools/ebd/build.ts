import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyze } from './graph.ts';
import { describe } from './scenarios.ts';

export function build(dir: string) {
  const analysis = analyze();
  const scenarios = describe(analysis);
  const { sources, ...graph } = analysis;
  const data = { version: 1, ...graph, scenarios };
  const assets = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
  const css = assets('style.css').replace(/mulish-\d.woff2/g, file =>
    'data:font/woff2;base64,' + readFileSync('public/' + file).toString('base64'));
  // Keep repository text inert even if a source string contains an HTML end tag.
  const html = assets('index.html').replace('/* STYLE */', () => css)
    .replace('/* DATA */', () => JSON.stringify({ ...data, sources }).replaceAll('<', '\\u003c'))
    .replace('/* VIEW */', () => assets('view.js'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'index.html'), html);
  writeFileSync(resolve(dir, 'graph.json'), JSON.stringify(data, null, 2) + '\n');
  return data;
}

if (import.meta.main) {
  const dir = resolve('.local/ebd');
  const data = build(dir);
  const id = process.argv[2];
  if (!id) {
    console.log(`${data.scenarios.length} сценариев, ${data.nodes.length} узлов, ${data.edges.length} связей\n${dir}/index.html\n${dir}/graph.json`);
  } else {
    const scenario = data.scenarios.find(s => s.id === id);
    const node = data.nodes.find(n => n.id === id);
    if (!node && !scenario) {
      console.error('Нет узла или сценария ' + id + '. Сценарии: ' + data.scenarios.map(s => s.id).join(', '));
      process.exitCode = 1;
    } else {
      const edges = scenario?.links ?? data.edges.filter(e => e.to === id || e.from === id);
      const ids = new Set([id, ...edges.flatMap(e => [e.from, e.to]), ...scenario?.related ?? [], ...scenario?.tests ?? []]);
      const nodes = data.nodes.filter(n => ids.has(n.id));
      const related = data.scenarios.filter(s => [...s.rows.flat(), ...s.related, ...s.tests].includes(id)).map(s => s.id);
      console.log(JSON.stringify({ focus: id, scenario, related, nodes, edges: scenario ? undefined : edges }, null, 2));
    }
  }
}
