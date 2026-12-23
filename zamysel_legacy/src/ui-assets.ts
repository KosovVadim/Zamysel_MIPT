import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
export async function serveUi(request:Request):Promise<Response|null>{
 const path=new URL(request.url).pathname;
 const assets:Record<string,[string,string]>={'/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/ui.css':['ui.css','text/css; charset=utf-8']};
 assets['/mulish-1.woff2']=['mulish-1.woff2','font/woff2'];assets['/mulish-2.woff2']=['mulish-2.woff2','font/woff2'];assets['/boot.js']=['boot.js','text/javascript; charset=utf-8'];
 if(!assets[path])return null;
 if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405});
 const [file,type]=assets[path];
 const data=await readFile(resolve('public',file));
 return new Response(request.method==='HEAD'?null:data,{headers:{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' blob:; frame-src blob:; connect-src 'self' https://*.supabase.co; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer'}});
}
