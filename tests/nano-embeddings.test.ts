import assert from 'node:assert/strict';
import test from 'node:test';
import { nanoEmbedder } from '../src/embeddings.ts';

test('Поиск Nano сохраняет конец длинного текста и проверяет каждую часть ответа E5', async t=>{
  const parts:string[]=[];
  let invalid=false;
  t.mock.method(globalThis,'fetch',async (url:string,options:RequestInit)=>{
    assert.equal(url,'http://127.0.0.1:18312/v1/embeddings');
    assert.equal(options.redirect,'error');
    const {input}=JSON.parse(String(options.body));
    assert.ok(Buffer.byteLength(input)<1024);
    if(input.startsWith('passage: '))parts.push(input.slice(9));
    const vector=Array(384).fill(0);
    vector[input.endsWith('финал')?1:0]=1;
    return Response.json({data:[{embedding:invalid?[0]:vector}]});
  });
  const provider=await nanoEmbedder();
  const text='Заметка 🖋️ '.repeat(130)+'финал';
  const [v]=await provider.embed([text],'passage');
  assert.equal(parts.join(''),text);
  assert.ok(v[1]>0 && v[0]>v[1]);
  assert.ok(Math.abs(1-Math.hypot(...v))<1e-8);
  invalid=true;
  await assert.rejects(provider.embed(['тест'],'query'),/формат вектора/);
});
