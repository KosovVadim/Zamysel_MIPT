import {test} from 'node:test';
import assert from 'node:assert/strict';
import {metrics} from '../scripts/most-metrics.ts';

test('MOST metrics ignore failures, status polling and transport traffic',async()=>{
  const lines = ['most.pair','most.pair','most.approve','most.status','most','most.agent',
    'mcp.query','POST /query'].map(op=>JSON.stringify({op,status:200,code:'ok'}));
  lines.push('server started','{"op":"most.activated","ttvMs":3700}','{"op":"most.agent","status":401}');
  assert.deepEqual(await metrics(lines),{issued:2,approved:1,activated:1,activationRatio:.5,
    ttvMs:{p50:3700,p95:3700},agentCalls:2,webCalls:1,noTouch:2});
  assert.equal((await metrics([])).noTouch,null);
});
