// Run as the web service user after switching releases. Ignore pre-restart heartbeats.
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'

const [directory, started] = process.argv.slice(2)
const { id, login, password, node } = JSON.parse(readFileSync(directory+'/account.json', 'utf8'))
const { WORKER_NODE } = parseEnv(readFileSync(directory+'/editor.env', 'utf8'))
const targets = [[node, 'nano'], [WORKER_NODE, 'worker']]
const origin = 'http://127.0.0.1:18320'
let cookie = ''
async function api(path, body) {
  const res = await fetch(origin+'/api/v1'+path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { origin, cookie, 'content-type': 'application/json' },
    body: body && JSON.stringify(body)
  })
  if (!res.ok) throw Error('Readiness check failed · HTTP '+res.status)
  if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
  return res.json()
}
await api('/auth/login', {login,password})
try {
  const deadline = Date.now()+60000
  while (true) {
    const ready = await Promise.all(targets.map(async ([nodeId,kind]) => {
      const { connection: signal } = await api('/projects/'+id+'/nodes/'+nodeId+'/status')
      return signal?.kind===kind && signal.online && signal.state!=='error' && Date.parse(signal.seenAt)>=Number(started)*1000
    }))
    if (ready.every(Boolean)) break
    if (Date.now()>=deadline) throw Error('No fresh signal from '+targets.filter((_,i)=>!ready[i]).map(t=>t[1]).join(', '))
    await sleep(2000)
  }
  console.log('Nano · оба исполнителя подключены')
} finally {
  await api('/auth/logout', {}).catch(()=>{})
}
