// Opt-in integration test transport. Only the provider request runs in the DSH environment.
import {globSync,readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';

async function run(){
  const home=process.argv[2];
  let secret=process.env.DEEPSEEK_API_KEY;
  if(home){
    const files=globSync('runtime/node_modules/.pnpm/@deepseek-ai+dsh-credentials-local@*/node_modules/@deepseek-ai/dsh-credentials-local/lib/index.js',{cwd:home});
    if(files.length!==1)throw Error('DSH provider unavailable');
    const {parseCredentialsDocument}=await import(pathToFileURL(join(home,files[0])));
    const path=join(home,'.credentials.yaml');
    secret=parseCredentialsDocument(readFileSync(path,'utf8'),path).refs.get('DEEPSEEK_API_KEY');
  }
  if(!secret)throw Error('Provider not configured');
  const response=await fetch('https://api.deepseek.com/anthropic/v1/messages',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),
    headers:{'content-type':'application/json','anthropic-version':'2023-06-01','x-api-key':secret},
    body:readFileSync(0)
  });
  if(!response.ok){
    const error=await response.json().catch(()=>({}));
    console.error('DeepSeek HTTP',response.status,String(error.error?.type??'').replace(/[^a-z_]/gi,'').slice(0,50));
    process.exitCode=1;
    return;
  }
  const {content,model,stop_reason,usage}=await response.json();
  process.stdout.write(JSON.stringify({content,model,stop_reason,usage}));
}
run().catch(e=>{console.error('Live provider unavailable',e.name,e.cause?.code??'');process.exitCode=1;});
