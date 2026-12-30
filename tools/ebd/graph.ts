import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { API, SymbolFlags } from 'typescript/sync';
import * as ts from 'typescript/ast';
import { preset } from '../../src/preset.ts';

type Kind = 'code' | 'http' | 'mcp' | 'table' | 'entity' | 'web' | 'test';
export type Location = { file: string; line: number };
export type Vertex = Location & { id: string; kind: Kind; end: number; description?: string };
export type Edge = Location & { from: string; to: string; kind: 'call' | 'read' | 'write' | 'relation' | 'request'; label: string };
const read = (file: string) => readFileSync(file, 'utf8').split(/\r?\n/);

export function analyze() {
  const nodes: Vertex[] = [], edges: Edge[] = [];
  const sources: Record<string, string[]> = {};
  const declarations = new Map<string, string>();
  const calls: { owner: string; expr: ts.Expression; at: Location }[] = [];
  const names = new Set<string>();
  function add(node: Vertex) {
    if (names.has(node.id)) throw new Error('Повтор узла ' + node.id);
    names.add(node.id);
    nodes.push(node);
  }
  function anchor(file: string, match: string) {
    const lines = sources[file] ??= read(file);
    const line = lines.findIndex(s => s.includes(match)) + 1;
    if (!line) throw new Error(`Нет привязки ${match} в ${file}`);
    return { file, line };
  }

  for (const name of readdirSync('migrations').filter(f => f.endsWith('.sql')).sort()) {
    const file = 'migrations/' + name;
    const lines = sources[file] = read(file);
    lines.forEach((s, i) => {
      const match = /^create table (\w+)\s*\(/i.exec(s);
      if (match) {
        const end = lines.findIndex((l, j) => j >= i && l.includes(';')) + 1;
        add({ id: match[1], kind: 'table', file, line: i + 1, end: end || i + 1 });
      }
    });
  }
  // SQL is evidence in literal text only. Never infer a table from a variable name.
  function sql(owner: string, file: string, node: ts.Node) {
    const text = node.getText();
    for (const m of text.matchAll(/\b(insert\s+into|update|delete\s+from|from|join)\s+(\w+)\b/gi)) {
      const table = m[2].toLowerCase();
      if (!nodes.some(n => n.kind === 'table' && n.id === table)) continue;
      const label = m[1].toUpperCase().split(/\s/)[0];
      const line = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart() + m.index).line + 1;
      edges.push({ from: owner, to: table, kind: /FROM|JOIN/.test(label) ? 'read' : 'write', label, file, line });
    }
  }

  const api = new API();
  try {
    const snapshot = api.createSnapshot({ openProjects: [resolve('tsconfig.json')] });
    const project = snapshot.getConfiguredProject(resolve('tsconfig.json'))!;
    const { checker, program } = project;
    for (const name of readdirSync('src').filter(f => f.endsWith('.ts')).sort()) {
      const file = 'src/' + name;
      const sf = program.getSourceFile(resolve(file))!;
      sources[file] = read(file);
      const lineAt = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
      function visit(n: ts.Node, owner?: string) {
        function declare(id: string, kind: Kind = 'code') {
          add({ id, kind, file, line: lineAt(n.getStart()), end: lineAt(n.end) });
          declarations.set(file + ':' + n.pos, id);
          owner = id;
        }
        // Local helpers (e.g. run and drain) can share names in different services.
        const scoped = (name: string) => owner ? owner + '.' + name : name;
        if (ts.isFunctionDeclaration(n) && n.name) declare(scoped(n.name.getText()));
        if ((ts.isMethodDeclaration(n) || ts.isMethodSignatureDeclaration(n)) &&
          (ts.isClassDeclaration(n.parent) || ts.isInterfaceDeclaration(n.parent))) {
          declare(n.parent.name!.getText() + '.' + n.name.getText());
        }
        if (ts.isVariableDeclaration(n) && n.initializer && ts.isArrowFunction(n.initializer) &&
          (ts.isSourceFile(n.parent.parent.parent) || owner === 'createApp' || owner === 'createMcp')) declare(scoped(n.name.getText()));
        if (name === 'app.ts' && ts.isPropertyAssignment(n) && ts.isStringLiteral(n.name) &&
          /^[A-Z]+ \//.test(n.name.text)) declare(n.name.text, 'http');
        if (ts.isCallExpression(n)) {
          const expr = n.expression;
          const first = n.arguments[0];
          // MCP and MOST share handlers. Anchor each tool at its definition so
          // calls in its callback belong to that tool, not the entire catalog.
          if (file === 'src/project-tools.ts' && owner === 'projectTools' && expr.getText() === 'define') {
            const property = first && ts.isObjectLiteralExpression(first) &&
              first.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText() === 'name');
            if (!property || !ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.initializer))
              throw new Error(`Нет имени инструмента в ${file}:${lineAt(n.getStart())}`);
            const id = 'MCP ' + property.initializer.text;
            edges.push({ from: owner, to: id, kind: 'call', label: 'define', file, line: lineAt(n.getStart()) });
            declare(id, 'mcp');
          } else if (expr.getText() === 'server.registerTool' && first && ts.isStringLiteral(first)) {
            declare('MCP ' + first.text, 'mcp');
          } else if (owner) {
            calls.push({ owner, expr, at: { file, line: lineAt(expr.getStart()) } });
          }
        }
        if (owner && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateLiteralLikeNode(n))) sql(owner, file, n);
        n.forEachChild(child => visit(child, owner));
      }
      visit(sf);
    }
    // Resolve imports, private methods and same-named methods by declaration, in one batch.
    const symbols = checker.getSymbolAtLocation(calls.map(c => c.expr));
    symbols.forEach((symbol, i) => {
      if (!symbol) return;
      const target = symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const decl = target.valueDeclaration ?? target.declarations[0];
      if (!decl) return;
      // На дисках без учёта регистра TypeScript отдаёт путь строчными буквами: /users/… вместо /Users/….
      const file = relative(process.cwd().toLowerCase(), decl.path.toLowerCase()).replaceAll('\\', '/');
      if (!file.startsWith('src/')) return;
      const to = declarations.get(file + ':' + decl.resolve()?.pos);
      const { owner, at, expr } = calls[i];
      if (to) edges.push({ from: owner, to, kind: 'call', label: expr.getText(), ...at });
    });
    snapshot.dispose();
  } finally { api.close(); }

  const schema = 'src/preset.ts';
  const types = preset('osp').types;
  for (const [type, def] of Object.entries(types)) {
    const at = anchor(schema, `  ${type}: { label:`);
    const end = sources[schema].findIndex((s, i) => i >= at.line && /^(  \w+: \{|};)/.test(s));
    add({ id: type, kind: 'entity', ...at, end, description: def.description });
    for (const [relation, rule] of Object.entries(def.relations)) {
      const site = anchor(schema, `${relation}: { label:`);
      for (const to of rule.to) {
        // '*' means any permitted type, including another instance of this type.
        edges.push({ from: type, to, kind: 'relation', label: relation, ...site });
      }
    }
  }
  const any = anchor(schema, "to: ['*']");
  add({ id: '*', kind: 'entity', ...any, end: any.line, description: 'Любой тип в проекте. Ссылка объекта на самого себя запрещена.' });

  function reference(id: string, file: string, match: string, kind: 'web' | 'test') {
    const at = anchor(file, match);
    add({ id, kind, ...at, end: at.line });
    return at;
  }
  const web = reference('linkContext', 'public/app.js', "op: 'link', objectId: id", 'web');
  edges.push({ from: 'linkContext', to: 'web.mutate', kind: 'call', label: 'mutate', ...web });
  const post = reference('web.mutate', 'public/app.js', '/mutations`, { operations:', 'web');
  edges.push({ from: 'web.mutate', to: 'POST /projects/{projectId}/mutations', kind: 'request', label: 'POST', ...post });
  reference('Очередь нод', 'tests/nodes.test.ts', 'ноды, контекст, маршрутизация', 'test');
  reference('UI · about', 'tests/ui.e2e.ts', 'Связать с контекстом', 'test');
  reference('Связи и права', 'tests/core.test.ts', "relation: 'advised_by', toId: p.objectId", 'test');
  reference('Чтение связей', 'tests/core.test.ts', 'связь с удалённым скрыта', 'test');
  reference('A05 · Поиск', 'tests/search.test.ts', 'A05: русские вопросы', 'test');
  reference('A08 · Конфликт', 'tests/core.test.ts', 'A08: правки', 'test');
  reference('A10 · Дельта', 'tests/core.test.ts', 'A10: смена', 'test');
  reference('Индексация', 'tests/search.test.ts', 'завершение старой задачи', 'test');
  for (const e of edges) if (!names.has(e.from) || !names.has(e.to)) throw new Error(JSON.stringify(e));
  return { nodes, edges, sources, types };
}
