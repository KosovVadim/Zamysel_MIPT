// Runs before styles load, including the first paint of the standalone chat.
(() => {
  const name = 'zamysel:appearance';
  const root = document.documentElement;
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const modes = ['auto', 'light', 'dark', 'sage'];
  function apply(mode) {
    if (!modes.includes(mode)) mode = 'auto';
    const theme = mode === 'auto' ? (dark.matches ? 'dark' : 'light') : mode;
    root.dataset.appearance = mode;
    root.dataset.theme = theme;
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = {light:'#f6f7fa',dark:'#13161e',sage:'#eff3ed'}[theme];
    for (const select of document.querySelectorAll('select[data-appearance]')) select.value = mode;
  }
  let mode;
  try { mode = localStorage.getItem(name); } catch {}
  apply(mode);
  dark.addEventListener('change', () => apply(root.dataset.appearance));
  window.addEventListener('storage', e => { if (!e.key || e.key === name) apply(e.newValue); });
  document.addEventListener('change', e => {
    if (!e.target.matches('select[data-appearance]')) return;
    apply(e.target.value);
    try { localStorage.setItem(name, root.dataset.appearance); } catch {}
  });
})();
