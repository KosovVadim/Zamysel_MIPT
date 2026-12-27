// Zamysel Flat v2. SVG geometry from the original five scenes.
const group = (x, y, s, content, r = 0, o = 1) =>
  '<g transform="translate(' +
  x +
  ' ' +
  y +
  ') rotate(' +
  r +
  ') scale(' +
  s +
  ')" opacity="' +
  o +
  '">' +
  content +
  '</g>';
const clamp = (x) => Math.max(0, Math.min(1, x)),
  smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x)),
  out = (x) => 1 - (1 - clamp(x)) ** 3;
function draw(n, t, logo, c) {
  const g = group,
    A = '#dfe0e3',
    B = '#b9bdc5',
    D = '#949aa5',
    W = '#f6f7f8',
    P = (d, f) => '<path d="' + d + '" fill="' + f + '"/>',
    L = (d, f, w) =>
      '<path d="' + d + '" fill="none" stroke="' + f + '" stroke-width="' + w + '" stroke-linecap="round"/>',
    R = (x, y, w, h, r, f) =>
      '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + r + '" fill="' + f + '"/>',
    u = (a, b) => smooth((t - a) / b),
    pop = (a, b) => {
      let v = clamp((t - a) / b);
      return 1 - (1 - v) ** 3 * Math.cos(v * 6);
    },
    rays = (x, y, a, f) => g(x, y, 1, [-35, 0, 35].map((z) => g(0, 0, 1, L('M0 -9V-19', f, 5), z)).join(''), 0, a),
    pulse = (a) => u(a, 0.12) - u(a + 0.23, 0.28);
  if (!n) {
    let a = pop(0.25, 1.1),
      b = u(0.08, 0.4);
    return g(
      160,
      139,
      1,
      P('M-87 30V-48Q-87 -66 -69 -66H-38C-21 -66 -24 -50 -6 -50H67Q87 -50 87 -30V30H-87Z', B) +
        g(0, 1 - 53 * a, 1, R(-59, -51, 118, 88, 17, W) + g(0, -8, 1, logo), 7 - 12 * a) +
        g(
          0,
          54,
          1,
          '<g transform="scale(1 ' +
            (1 - 0.27 * b) +
            ')">' +
            P('M-84 -1Q-94 -2 -96 -20L-103 -87Q-104 -105 -85 -105H85Q104 -105 103 -87L96 -20Q94 0 74 0H-74Z', A) +
            '</g>',
        ),
      -3 + 3 * b,
    );
  }
  if (n === 1) {
    let a = u(0.22, 0.62),
      b = pop(0.84, 0.72),
      d = 56 + 7 * u(0, 0.22) - 35 * a + 13 * b;
    let m =
      P('M0 -48H-41A48 48 0 0 0 -41 48H0V18H-41A18 18 0 0 1 -41 -18H0Z', A) +
      [-48, 18].map((y) => R(-17, y, 20, 30, 4, B)).join('');
    return g(
      160,
      120,
      0.94,
      g(-d, 0, 1, m, 10 * (1 - a)) +
        g(d, 0, 1, m, 180 + 10 * (1 - a)) +
        g(0, 0, b, P('M5 -26L-17 4Q-19 8 -14 8H-3L-7 25Q-7 30 -3 26L18 -4Q20 -8 16 -8H4L9 -25Q9 -31 5 -26', c)),
      -12,
    );
  }
  if (n === 2) {
    let v = 36 * Math.cos(t * 4.74) * Math.exp(-1.3 * t),
      s = '';
    for (let k of [-1, 1]) {
      let h = 111 + k * v,
        w = 6 * Math.sin(t * 7) * Math.exp(-t);
      s += g(
        160 + 59 * k,
        0,
        1,
        P('M-38 57H38V159A38 38 0 0 1 -38 159Z', A) +
          R(-44, 47, 88, 17, 8, B) +
          P('M-26 ' + h + 'q13 ' + w + ' 26 0t26 0V159A26 26 0 0 1 -26 159Z', c),
      );
    }
    return L('M101 154H219', A, 36) + L('M101 154H219', c, 15) + s + L('M122 154H198', c, 15);
  }
  if (n === 3) {
    let a = u(0.24, 0.62),
      d = 32 * (1 - a),
      b = pulse(0.85);
    return g(
      160,
      125,
      1 + 0.04 * b,
      g(
        -d,
        0,
        1,
        P(
          'M-2 -60H-26C-38 -60 -26 -68 -26 -77A16 16 0 1 0 -58 -77C-58 -68 -46 -60 -58 -60H-57Q-90 -60 -90 -27V27Q-90 60 -57 60H-2V18C-2 7 6 13 14 15A19 19 0 1 0 14 -15C6 -13 -2 -7 -2 -18Z',
          B,
        ),
        -10 * (1 - a),
      ) +
        g(
          d,
          0,
          1,
          P(
            'M3 -60H57Q90 -60 90 -27V27Q90 60 57 60H3V17C3 15 7 18 13 20A24 24 0 1 0 13 -20C7 -18 3 -15 3 -17Z',
            A,
          ),
          10 * (1 - a),
        ) +
        rays(0, -69, b, c),
      -7,
    );
  }
  let a = u(0.17, 0.55) - 0.58 * pop(0.72, 0.86),
    x = 54 + 69 * a,
    y = 107 + 38 * u(0.45, 0.32) + 21 * pop(0.75, 0.95);
  return (
    L('M26 160Q26 113 ' + x + ' ' + y, B, 13) +
    g(
      x,
      y,
      1,
      R(43, -17, 32, 9, 4, D) +
        R(43, 8, 32, 9, 4, D) +
        P('M0 0Q0 -32 34 -32H45V32H34Q0 32 0 0', A) +
        R(39, -38, 13, 76, 6, B),
      22 * pop(0.73, 0.88),
    ) +
    g(232, 106, 1, R(-35, -52, 70, 104, 30, A) + R(-35, -20, 11, 12, 5, D) + R(-35, 8, 11, 12, 5, D)) +
    rays(183, 124, pulse(0.66), '#ed846c')
  );
}

// Both the SVG and its color are supplied by the app's fixed emblem palette.
export function animateScene(scene, emblem, color) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 320 240');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('welcomeArt');
  const logo = emblem.cloneNode(true);
  logo.removeAttribute('style');
  logo.setAttribute('color', color);
  for (const [k, v] of Object.entries({ x: -28, y: -28, width: 56, height: 56 })) logo.setAttribute(k, v);
  const mark = logo.outerHTML;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const start = performance.now();
  function frame(now) {
    const t = reduced ? 3 : Math.max(0, now - start) / 1000;
    svg.innerHTML = draw(scene, t, mark, color);
    if (t < 2.7)
      requestAnimationFrame((next) => {
        if (svg.isConnected) frame(next);
      });
  }
  frame(start);
  return svg;
}
