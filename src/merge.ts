export type State = { title: string; fields: Record<string, unknown> };
export type Conflict = { path: string; base: unknown; current: unknown; proposed: unknown };
export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const read = (s: Partial<State>, path: string) => (path === 'title' ? s.title : s.fields?.[path.slice(7)]) ?? null;

/** Трёхстороннее слияние по полям. Массив и длинный текст считаются одним полем. */
export function merge(base: Partial<State>, current: State, proposed: Partial<State>) {
  const next: State = { title: current.title, fields: { ...current.fields } };
  const conflicts: Conflict[] = [];
  const paths = [...(proposed.title === undefined ? [] : ['title']), ...Object.keys(proposed.fields ?? {}).map(k => `fields.${k}`)];
  for (const path of paths) {
    const [b, c, p] = [read(base, path), read(current, path), read(proposed, path)];
    if (same(c, p)) continue; // уже так
    if (!same(b, c)) { conflicts.push({ path, base: b, current: c, proposed: p }); continue; }
    if (path === 'title') next.title = p as string;
    else if (p === null) delete next.fields[path.slice(7)];
    else next.fields[path.slice(7)] = p;
  }
  return { next, conflicts };
}
