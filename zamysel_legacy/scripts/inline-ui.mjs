// Keep the critical stylesheet in the first HTML response: no blocking CSS request.
import {readFile,writeFile} from 'node:fs/promises';
const path=new URL('../public/index.html',import.meta.url),css=await readFile(new URL('../public/ui.css',import.meta.url),'utf8');
const html=await readFile(path,'utf8');
if(!html.includes('/* UI:START */')||!html.includes('/* UI:END */'))throw new Error('Inline stylesheet markers missing');
await writeFile(path,html.replace(/\/\* UI:START \*\/[\s\S]*?\/\* UI:END \*\//,()=> '/* UI:START */\n'+css+'/* UI:END */'));
