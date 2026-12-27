import { join } from 'node:path';
import sharp from 'sharp';
import art from './invite-art.json' with { type: 'json' };

const escapeText = (value:string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function inviteMeta(origin:string, id:string, name:string) {
  const title = escapeText(name);
  return `<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="Тебя пригласили в проект в Замысле">
<meta property="og:image" content="${origin}/invite.png?card=${id}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Тебя пригласили в проект «${title}»">
<meta name="twitter:card" content="summary_large_image">`;
}

const colors = ['#FFCC00','#FF4D4D','#3586FF','#2BAE56','#D876FF'];
const fonts = [1,2].map(i => join(import.meta.dirname,'..','public',`mulish-${i}.woff2`));
let ready: Promise<unknown> | undefined;
export async function inviteImage(name:string, icon:string) {
  const [shape,tone] = /^\d[0-4]$/.test(icon) ? icon : '00';
  const color = colors[Number(tone)];
  const avatar = art.icons[Number(shape)].replaceAll('currentColor',color);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" fill="none">
    <defs><radialGradient id="light" cx="45%" cy="-28%" r="117%">
    <stop stop-color="${color}" stop-opacity=".27"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </radialGradient></defs>
    <rect width="1200" height="630" fill="white"/><rect width="1200" height="630" fill="url(#light)"/>
    ${art.labels}${avatar}</svg>`;
  ready ??= sharp({text:{text:'A',fontfile:fonts[1],font:'Mulish 12'}}).png().toBuffer();
  await ready;
  const text = escapeText(name.replace(/[\u0000-\u001f]/g,' ').trim() || 'Замысел');
  const title = (size:number) => sharp({text:{text:'<span foreground="#1c1c1c">'+text+'</span>',
    fontfile:fonts[0],font:'Mulish Bold '+size,rgba:true,width:1080,align:'centre',wrap:'word-char'}}).png().toBuffer({resolveWithObject:true});
  let label = await title(45);
  if (label.info.height > 110) label = await title(32);
  if (label.info.height > 150) label = await sharp(label.data).resize({height:150}).png().toBuffer({resolveWithObject:true});
  return sharp(Buffer.from(svg)).composite([{input:label.data,top:336,left:Math.round((1200-label.info.width)/2)}]).png().toBuffer();
}
