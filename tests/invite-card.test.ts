import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { inviteImage } from '../src/invite-card.ts';

async function title(name:string) {
  const image = await inviteImage(name, '02');
  const crop = await sharp(image).extract({left:0,top:330,width:1200,height:150}).greyscale().threshold(120).png().toBuffer();
  return sharp(crop).trim().raw().toBuffer({resolveWithObject:true});
}

test('В приглашении различимы русские буквы, название из макета помещается в строку', async () => {
  const a = await title('Кейс чемпионат физтех решение');
  assert.ok(a.info.width > 870 && a.info.width < 1080);
  assert.ok(a.info.height > 40 && a.info.height < 65);
  assert.ok(!(await title('ЁЖ')).data.equals((await title('ЯЮ')).data));
});

test('Длинное название помещается в две строки с полями', async () => {
  const {info} = await title('Ш'.repeat(100));
  assert.ok(info.height > 75 && info.height < 120);
  assert.ok(info.width <= 1080);
});
