import {api,path,create,mutate,nodeId,link} from './project.mjs'
import {execFile} from 'node:child_process'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'

const dir='/var/lib/zamysel-nano'
const root='/opt/deepseek-harness/alpine'
function ssh(input){
  return new Promise((resolve,reject)=>{
    const child=execFile('ssh',['-T','-oBatchMode=yes','nano',
      'chroot '+root+' /usr/bin/node --no-warnings -e "process.chdir(\''+dir+'\');require(\'/var/lib/zamysel-nano/worker.cjs\')"'],
      {timeout:15000},(err,out)=>{if(err)return reject(err)
        try{resolve(JSON.parse(out))}catch(e){reject(e)}
      })
    child.stdin.on('error',reject)
    child.stdin.end(JSON.stringify(input))
  })
}
async function run(question){
  if(!/^.{0,150}\b[1-9]\d{0,3} +лекц[а-яё]*.{0,40}$/iu.test(question)) throw Error('Напишите количество, например «Сколько места нужно для 12 лекций?»')
  const job=await create('task',question,{description:'Рассчитать объём архива с резервом по правилам проекта.'})
  const target={objectId:job.objectId,nodeId}
  const routed=await mutate({...target,op:'dispatch',baseVersion:job.version})
  const work=await mutate({...target,op:'work',baseVersion:routed.version,status:'doing'})
  try{
    const packet=await api(path+'/nodes/'+nodeId+'/context?taskId='+job.objectId+'&limit=100')
    const items=await Promise.all(packet.items.filter(i=>i.type==='note'||i.type==='shared_context').map(async i=>({
      ...i,fields:(await api(path+'/objects/'+i.id)).fields
    })))
    const result=await ssh({id:job.objectId,question,items})
    const refs=result.sources.filter(s=>s.matches.length)
    const report=result.answer+'\n\n'+refs.map(s=>s.title+' · v'+s.version+'\n'+s.body).join('\n\n')
    await mutate({...target,op:'work',baseVersion:work.version,status:'done',result:report})
  }catch(e){
    await mutate({...target,op:'work',baseVersion:work.version,status:'blocked',result:'Проверьте SSH и материалы архива.'})
    throw e
  }
}
const local='http://127.0.0.1:4140'
createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Frame-Options','DENY')
  try{
    if(req.headers.host!=='127.0.0.1:4140') throw Error('Host')
    if(req.url==='/'&&req.method==='GET'){
      res.setHeader('Content-Type','text/html; charset=utf-8')
      return res.end(readFileSync('tools/nano/index.html'))
    }
    if(req.url!=='/runs')throw Error('URL')
    if(req.method==='POST'&&req.headers.origin===local){
      let body=''
      for await(const part of req){body+=part;if(body.length>1024)throw Error('Размер запроса')}
      await run(JSON.parse(body).question)
    }else if(req.method!=='GET') throw Error('Origin')
    const runs=await ssh({list:true})
    for(const r of runs) r.status=(await api(path+'/objects/'+r.id)).fields.status
    res.end(JSON.stringify({link,runs}))
  }catch(e){console.error(e.message);res.writeHead(400);res.end(JSON.stringify({error:e.message}))}
}).listen(4140,'127.0.0.1',()=>console.log(local))
