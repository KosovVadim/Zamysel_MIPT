import { downloadFileSource, validateFileSource } from './file-source.js';
import { createClient } from '@supabase/supabase-js';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Fault } from './domain.js';

export interface BlobStore {
  info(key: string): Promise<{ size: number; mime: string }>;
  remove(key: string): Promise<void>;
  download?(key: string): ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>;
  importFile?(key:string,url:string,mime?:string,authorization?:{token:string;ticket:string}):Promise<{size:number;mime:string}>;
}
export class LocalBlobs implements BlobStore {
  constructor(private root: string) {}
  private file(key: string) {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new Fault('INVALID_KEY', 'Неверный ключ.');
    return resolve(this.root, key);
  }
  async info(key: string) { const s = await stat(this.file(key)); return { size: s.size, mime: 'application/octet-stream' }; }
  async remove(key: string) { await unlink(this.file(key)).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; }); }
  async upload(key: string, body: ReadableStream<Uint8Array>, size: number) {
    const file = this.file(key);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    let received = 0;
    const source = Readable.from((async function* () {
      for await (const chunk of body as any) {
        received += chunk.byteLength;
        if (received > size) throw new Fault('SIZE_MISMATCH', 'Больше байтов, чем объявлено.');
        yield chunk;
      }
      if (received !== size) throw new Fault('SIZE_MISMATCH', 'Неверный размер файла.');
    })());
    // No overwrite, including reuse of an old upload ticket.
    const output = createWriteStream(file, { flags: 'wx', mode: 0o600 });
    let created = false;
    output.on('open', () => { created = true; });
    try { await pipeline(source, output); }
    catch (e) {
      if (created) await this.remove(key);
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Fault('UPLOAD_EXISTS','Байты уже загружены. Commit или создайте новую загрузку.',{},409);
      throw e;
    }
  }
  async importFile(key:string,url:string,mime?:string){
    const source=await downloadFileSource(url);
    const file=this.file(key);await mkdir(dirname(file),{recursive:true,mode:0o700});
    await pipeline(Readable.fromWeb(source.body as any),createWriteStream(file,{flags:'wx',mode:0o600}));
    return {size:source.size,mime:mime??source.mime};
  }
  download(key: string) { return Readable.toWeb(createReadStream(this.file(key))) as ReadableStream<Uint8Array>; }
}
export class SupabaseBlobs implements BlobStore {
  private client;
  constructor(private url: string, private key: string) {
    this.client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  async importFile(key:string,url:string,mime?:string,authorization?:{token:string;ticket:string}){
    validateFileSource(url);if(!authorization)throw new Fault('FILE_IMPORT_FAILED','Нужен авторизованный ticket.');
    const response=await fetch(`${this.url}/functions/v1/zamysel-files?action=import&ticket=${authorization.ticket}`,{
      method:'POST',headers:{Authorization:`Bearer ${authorization.token}`,'Content-Type':'application/json'},
      body:JSON.stringify({sourceUrl:url,mime}),redirect:'error',signal:AbortSignal.timeout(55000),
    });
    if(!response.ok){const result=await response.json().catch(()=>({}));const reasons=['UNAUTHORIZED','FORBIDDEN','FILE_SOURCE_UNAVAILABLE','FILE_SIZE_LIMIT','FILE_SIZE_MISMATCH','INVALID_FILE_URL','IMPORT_FAILED','TRANSFER_FAILED'];const reason=reasons.includes(result.error)?result.error:'IMPORT_FAILED';throw new Fault('FILE_IMPORT_FAILED','Импорт файла не завершён.',{reason,status:response.status});}
    return await response.json() as {size:number;mime:string};
  }
  async download(key: string) {
    const response = await fetch(`${this.url}/storage/v1/object/authenticated/zamysel-private/${key}`, {
      headers: { apikey: this.key, Authorization: `Bearer ${this.key}` },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Fault('FILE_UNAVAILABLE', 'Файл не удалось прочитать. Повторите попытку.', {}, 503);
    }
    return response.body;
  }
  async info(key: string) {
    const { data, error } = await this.client.storage.from('zamysel-private').info(key);
    if (error || !data) throw new Fault('UPLOAD_NOT_FOUND', 'Байты ещё не загружены; передайте файл по upload URL, затем повторите commit.');
    return { size: Number(data.size), mime: data.contentType ?? '' };
  }
  async remove(key: string) {
    const { error } = await this.client.storage.from('zamysel-private').remove([key]);
    if (error) throw new Error('Storage cleanup failed');
  }
}

