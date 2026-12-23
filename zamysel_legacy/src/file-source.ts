// Shared by the Node app and Edge transport. Download URLs are untrusted input.
export const FILE_LIMIT=26214400;
export function validateFileSource(value:string):URL {
 let url:URL;try{url=new URL(value);}catch{throw new Error('INVALID_FILE_URL');}
 const host=url.hostname.toLowerCase();
 const allowed=host==='files.openai.com'||host==='files.oaiusercontent.com'||host.endsWith('.oaiusercontent.com')||host.endsWith('.blob.core.windows.net');
 if(!allowed||url.protocol!=='https:'||url.username||url.password||url.hash||(url.port&&url.port!=='443'))throw new Error('INVALID_FILE_URL');
 return url;
}
export async function downloadFileSource(value:string,fetcher:typeof fetch=fetch){
 validateFileSource(value);
 const response=await fetcher(value,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(45000)});
 if(!response.ok||!response.body)throw new Error('FILE_SOURCE_UNAVAILABLE');
 const declared=response.headers.get('content-length');
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>FILE_LIMIT||Number(declared)<1)){await response.body.cancel();throw new Error('FILE_SIZE_LIMIT');}
 let size=0;
 const body=response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
  transform(chunk,controller){size+=chunk.byteLength;if(size>FILE_LIMIT)throw new Error('FILE_SIZE_LIMIT');controller.enqueue(chunk);},
  flush(){if(!size||(declared!==null&&Number(declared)!==size))throw new Error('FILE_SIZE_MISMATCH');},
 }));
 const type=response.headers.get('content-type')?.split(';')[0].trim()??'application/octet-stream';
 const mime=/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(type)?type:'application/octet-stream';
 return {body,mime,get size(){return size;}};
}
