import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const {values}=parseArgs({options:{plan:{type:'boolean',default:false}}});
type Target={repository:string;team:string;teamId:string;project:string;vercelCliVersion:string};
class CommandError extends Error {
  constructor(public output:string) { super(output); }
}
async function run(executable:string,args:string[],show=false):Promise<string> {
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,args,{env:{...process.env,CI:'1',VERCEL_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.on('data',data=>{stdout+=data;if(show)process.stdout.write(data);});
    child.stderr.on('data',data=>{stderr+=data;if(show)process.stderr.write(data);});
    child.on('error',reject);
    child.on('close',code=>code===0?resolve(stdout):reject(new CommandError(stderr || stdout || `Command exited ${code}`)));
  });
}
async function main() {
  const target:Target=JSON.parse(await readFile('deploy.config.json','utf8'));
  const repoUrl=`https://github.com/${target.repository}`;
  if(values.plan) {
    console.log(JSON.stringify({repository:repoUrl,visibility:'private',team:target.team,teamId:target.teamId,
      project:target.project,target:'production',supabase:'deferred; operations remain disabled until configured',
      steps:['verify clean commit and run all tests','create private GitHub repository if needed; push without force',
        'create or validate the scoped Vercel project','link the Git repository','deploy production','check health and setup state']},null,2));
    return;
  }
  const npmCli=process.env.npm_execpath;
  if(!npmCli)throw new Error('Run with npm run publish:cloud.');
  if((await run('git',['status','--porcelain'])).trim())throw new Error('Commit reviewed source changes before publishing.');
  const branch=(await run('git',['branch','--show-current'])).trim();
  if(branch!=='main')throw new Error('Publish from the reviewed main branch.');
  const login=(await run('gh',['api','user','--jq','.login'])).trim();
  if(login!==target.repository.split('/')[0])throw new Error('GitHub account does not match deploy.config.json.');
  const vercel=(args:string[],show=false)=>run(process.execPath,[npmCli,'exec','--yes',`--package=vercel@${target.vercelCliVersion}`,'--','vercel',...args,'--scope',target.team],show);
  // Verify Vercel CLI login before changing any remote resources. Never request
  // or read an account token; the CLI uses its own configured credentials.
  await vercel(['whoami']);
  await run(process.execPath,[npmCli,'run','check'],true);
  let existingRemote='';
  try {existingRemote=(await run('git',['remote','get-url','origin'])).trim();}catch{/* No remote yet. */}
  if(existingRemote && ![repoUrl,`${repoUrl}.git`,`git@github.com:${target.repository}.git`].includes(existingRemote)) {
    throw new Error('Existing origin differs from deploy.config.json; it was not changed.');
  }
  try {await run('gh',['api',`repos/${target.repository}`,'--jq','.full_name']);}
  catch(e) {
    if(!(e instanceof CommandError) || !/404|not found/i.test(e.output))throw e;
    await run('gh',['repo','create',target.repository,'--private','--description','Shared project memory for personal AI agents over MCP'],true);
  }
  if(!existingRemote)await run('git',['remote','add','origin',`${repoUrl}.git`]);
  await run('git',['-c','credential.helper=','-c','credential.helper=!gh auth git-credential','push','-u','origin','main'],true);
  const temp=await mkdtemp(join(tmpdir(),'zamysel-publish-'));
  try {
    const createBody=join(temp,'project.json');
    await writeFile(createBody,JSON.stringify({name:target.project,framework:null,buildCommand:'npm run build',
      installCommand:'npm ci',outputDirectory:'public',publicSource:false,ssoProtection:null,
      gitRepository:{type:'github',repo:target.repository}}),{mode:0o600});
    const parse=(output:string)=>{const data=JSON.parse(output);return data.result ?? data;};
    let project;
    try {project=parse(await vercel(['api',`/v9/projects/${target.project}?teamId=${target.teamId}`,'--method','GET']));}
    catch(e) {
      if(!(e instanceof CommandError) || !/404|not found/i.test(e.output))throw e;
      project=parse(await vercel(['api',`/v11/projects?teamId=${target.teamId}`,'--method','POST','--input',createBody]));
    }
    if(project.accountId!==target.teamId)throw new Error('Vercel project belongs to a different team.');
    if(project.link && `${project.link.org}/${project.link.repo}`!==target.repository)throw new Error('Vercel project is linked to another repository.');
    await mkdir('.vercel',{recursive:true});
    await writeFile('.vercel/project.json',JSON.stringify({projectId:project.id,orgId:target.teamId,projectName:target.project},null,2)+'\n',{mode:0o600});
    if(!project.link)await vercel(['git','connect',`${repoUrl}.git`,'--yes'],true);
    const settings=join(temp,'settings.json');
    await writeFile(settings,JSON.stringify({nodeVersion:'24.x',framework:null,buildCommand:'npm run build',
      installCommand:'npm ci',outputDirectory:'public',publicSource:false,ssoProtection:null}),{mode:0o600});
    await vercel(['api',`/v9/projects/${project.id}?teamId=${target.teamId}`,'--method','PATCH','--input',settings]);
    const output=await vercel(['deploy','--prod','--yes'],true);
    const url=output.trim().split(/\s+/).findLast(line=>/^https:\/\/[-a-z0-9.]+\.vercel\.app\/?$/.test(line));
    if(!url)throw new Error('Deployment completed without a recognized URL; inspect Vercel dashboard.');
    await mkdir('.local',{recursive:true,mode:0o700});
    await writeFile('.local/deployment.json',JSON.stringify({url,projectId:project.id,teamId:target.teamId,repository:repoUrl,commit:(await run('git',['rev-parse','HEAD'])).trim()},null,2)+'\n',{mode:0o600});
    await run(process.execPath,['--use-env-proxy','--import','tsx','scripts/check-cloud.ts',url],true);
    console.log(`GitHub: ${repoUrl}\nVercel: ${url}\nSupabase remains for a separate setup step.`);
  } finally {await rm(temp,{recursive:true,force:true});}
}
main().catch(e=>{
  const message=e instanceof Error?e.message:'Publishing failed';
  console.error(message.replace(/zam_[A-Za-z0-9_-]{43}/g,'[REDACTED]').replace(/Bearer\s+[A-Za-z0-9_.-]+/gi,'Bearer [REDACTED]'));
  console.error('No Supabase resources were created. Check provider permissions for the exact target in deploy.config.json.');
  process.exitCode=1;
});
