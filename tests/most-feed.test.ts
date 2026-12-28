import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feed } from '../src/most-feed.ts';

test('MOST: independent projects share a listener and reconnect after disconnection',async()=>{
  let count=0, notify!:(id:string)=>void, lost!:()=>void;
  const subscribe=feed(async(send,disconnect)=>{ count++; notify=send; lost=disconnect; });
  const events:string[]=[];
  const watch=(name:string)=>subscribe(name,closed=>events.push(closed?'closed':name));
  const [first,second,other]=await Promise.all([watch('x'),watch('x'),watch('y')]);
  assert.equal(count,1);
  notify('x');
  first();
  notify('x');
  lost();
  assert.deepEqual(events,['x','x','x','closed','closed']);
  second();
  other();
  const final=await watch('y');
  assert.equal(count,2);
  notify('y');
  assert.equal(events.at(-1),'y');
  final();
});
