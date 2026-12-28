import { readFileSync } from 'node:fs';
import opentype from 'opentype.js';
import sharp from 'sharp';
import art from './invite-art.json' with { type: 'json' };

const escapeText = (value:string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function inviteMeta(origin:string, id:string, name:string) {
  const title = escapeText(name);
  return `<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="Тебя пригласили в проект в Замысле">
<meta property="og:image" content="${origin}/invite.png?card=${id}&amp;v=3">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Тебя пригласили в проект «${title}»">
<meta name="twitter:card" content="summary_large_image">`;
}

const colors = ['#FFCC00','#FF4D4D','#3586FF','#2BAE56','#D876FF'];
// Draw the bundled Mulish outlines directly, even on hosts without fontconfig.
const font = opentype.parse(readFileSync(new URL('./invite-bold.ttf', import.meta.url)).buffer);
const maxWidth = 1080;

function projectTitle(name:string) {
  const text = Array.from(name.normalize().replace(/\s+/g,' ')).filter(c => font.charToGlyphIndex(c)).join('').trim() || 'Замысел';
  const width = (s:string) => font.getAdvanceWidth(s, 1);
  const size = Math.min(56, maxWidth / width(text));
  const line = (s:string, y:number, px:number) => {
    const path = font.getPath(s, (1200 - width(s)*px)/2, y, px);
    return `<path d="${path.toPathData(2)}" fill="#0B0D10" fill-opacity=".9"/>`;
  };
  if (size >= 46) return line(text, 386, size);

  // Wrap long names before reducing legibility, including names without spaces.
  const chars = Array.from(text);
  const limit = maxWidth / 46;
  const widths = chars.map(width);
  const total = widths.reduce((a,b) => a+b, 0);
  let gap:number|undefined;
  let split = 0, used = 0, best = Infinity;
  while (split < chars.length && used + widths[split] <= limit) {
    used += widths[split++];
    if (chars[split] === ' ' && total - used - widths[split] <= limit && Math.abs(total/2-used) < best) {
      best = Math.abs(total/2-used);
      gap = split;
    }
  }
  const first = chars.splice(0, gap ?? split).join('').trim();
  let last = chars.join('').trim();
  if (width(last) > limit) {
    const tail = Array.from(last);
    let end = 0, used = width('…');
    while (end < tail.length && (used += width(tail[end])) <= limit) end++;
    last = tail.slice(0,end).join('').trimEnd() + '…';
  }
  return line(first, 380, 46) + line(last, 436, 46);
}

export async function inviteImage(name:string, icon:string) {
  const [shape,tone] = /^\d[0-4]$/.test(icon) ? icon : '00';
  const color = colors[Number(tone)];
  const avatar = art.icons[Number(shape)].replaceAll('currentColor',color);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" fill="none">
    <defs><radialGradient id="light" cx="45%" cy="-28%" r="117%">
    <stop stop-color="${color}" stop-opacity=".27"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </radialGradient></defs>
    <rect width="1200" height="630" fill="white"/><rect width="1200" height="630" fill="url(#light)"/>
    ${art.labels}<g transform="translate(600 209) scale(1.188) translate(-600 -220)">${avatar}</g>
    ${projectTitle(name)}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
