// Build a static date index for homepage cards from tracked app source history.
// Never use filesystem mtimes: deployments reset them.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, statSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const publicDir=join(root,'public'), output=join(publicDir,'app-dates.json');
const html=readFileSync(join(publicDir,'index.html'),'utf8');
const links=[...new Set([...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*\bclass="[^"]*\bapp-card\b[^"]*"/g)].map(m=>m[1]))].filter(p=>p.startsWith('/')&&!p.startsWith('//'));
let previous={};
try{previous=JSON.parse(readFileSync(output,'utf8')).apps||{}}catch{}
let repo=root,temp=null,revision='HEAD';
function git(args, cwd=repo, timeout=15000){
  return execFileSync('git',['-C',cwd,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout,maxBuffer:16*1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}}).trim();
}
function isRepo(){try{return realpathSync(git(['rev-parse','--show-toplevel'],root))===realpathSync(root)}catch{return false}}
function allHistory(){
  try{
    if(!isRepo()){
      temp=mkdtempSync(join(tmpdir(),'internalapps-history-'));
      git(['clone','--no-checkout','--single-branch','--branch','main','https://github.com/sportomax1/internalapps.git',temp],root,40000);
      repo=temp;revision=process.env.VERCEL_GIT_COMMIT_SHA||'HEAD';
      git(['cat-file','-e',revision+'^{commit}']);
    }
    if(git(['rev-parse','--is-shallow-repository'])==='true'){
      try{git(['fetch','--unshallow','origin'],repo,35000)}catch(e){console.warn('Using available history plus saved dates; full history could not be fetched.')}
    }
    return true;
  }catch(e){console.warn('Git history unavailable; using saved dates.',e.message.split('\n')[0]);return false}
}
function sourcePaths(url){
  const slug=url.split(/[?#]/)[0].replace(/^\/+|\/+$/g,'');
  if(!slug||slug.split('/').includes('..'))return [];
  const paths=new Set(), add=p=>{const absolute=join(root,p);if(existsSync(absolute))paths.add(p)};
  const base='public/'+slug;
  add(base);add(base+'.html');
  // A rewrite serves the root SunShadow entry and its own scripts.
  if(slug==='sunshadow'){add('public/sunshadow.html');add('public/sunshadow-v2.js');add('sunshadow.html');add('sunshadow-v2.js')}
  // Preserve pre-public moves and historical files, where still present.
  if(slug.endsWith('.html'))add(slug);
  return [...paths];
}
const hasHistory=allHistory(), shallow=hasHistory&&git(['rev-parse','--is-shallow-repository'])==='true';
let boundary=[];
if(shallow){try{boundary=readFileSync(resolve(repo,git(['rev-parse','--git-path','shallow'])),'utf8').trim().split(/\s+/).filter(Boolean)}catch{}}
const toISO=s=>{let n=Date.parse(s);return Number.isFinite(n)?new Date(n).toISOString():null};
const earliest=values=>values.filter(Boolean).sort()[0]||null;
const latest=values=>values.filter(Boolean).sort().at(-1)||null;
function history(p){
  try{
    const pathIsFile=statSync(join(root,p)).isFile();
    const dates=git(['log',...(pathIsFile?['--follow']:[]),'--format=%H|%cI',revision,'--',p]).split('\n').map(s=>s.split('|')).filter(([sha,date])=>date&&!boundary.includes(sha)).map(([,date])=>toISO(date)).filter(Boolean);
    // Also follow the entry point across directory renames or a former root layout.
    if(!pathIsFile&&existsSync(join(root,p,'index.html'))){const index=history(p+'/index.html');dates.push(index.created,index.updated)}
    return {created:earliest(dates),updated:latest(dates)};
  }catch{return {}}
}
const apps={};
try{
  for(const url of links){
    const prior=previous[url]||{};
    const histories=hasHistory?sourcePaths(url).map(history):[];
    const created=earliest([prior.created,...histories.map(x=>x.created)]);
    const updated=latest([prior.updated,...histories.map(x=>x.updated)]);
    apps[url]={created,updated};
  }
  writeFileSync(output,JSON.stringify({apps},null,2)+'\n');
  console.log('App dates: '+Object.values(apps).filter(x=>x.created&&x.updated).length+'/'+links.length+' dated');
}finally{if(temp)rmSync(temp,{recursive:true,force:true})}
