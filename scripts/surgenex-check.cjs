#!/usr/bin/env node
// SurgeNex 域名分流和节点筛选回归检查，Node.js 20+，无需依赖。
// 在项目根目录执行 node scripts/surgenex-check.cjs，或把项目路径作为第一个参数传入。
// 仅读取公开模板和 Rules 目录，不读取订阅、不上传配置、不执行仓库内脚本。
// 外部规则只从下方列出的公开上游读取。模拟普通域名的首次匹配，不模拟 IP、URL、UA、SNI、模块或 Smart 实际选点。
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2).filter(a=>!a.startsWith('--'));
const explainHost = (process.argv.find(a=>a.startsWith('--explain='))||'').split('=')[1];
const nodesFile = (process.argv.find(a=>a.startsWith('--nodes='))||'').split('=')[1];
const root = path.resolve(args[0] || '.');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const lines = text => text.split(/\r?\n/).map(x => x.trim()).filter(x => x && !/^(?:#|;|\/\/)/.test(x));
const profile = read('SurgeNex.conf');
const cases = {
  '美国节点': ['github.com','api.github.com','raw.githubusercontent.com','api.githubcopilot.com','registry.npmjs.org','voice.google.com'],
  REJECT: ['collector.github.com','analytics.githubassets.com','copilot-telemetry.githubusercontent.com','collector-cdn.github.com','collector.githubapp.com','telemetry.individual.githubcopilot.com'],
  YouTube: ['www.youtube.com','youtu.be','youtubei.googleapis.com','i.ytimg.com','yt3.ggpht.com','rr1---sn-a5mekn7z.googlevideo.com'],
  Telegram: ['t.me','api.telegram.org','web.telegram.org','telegram.me','telegra.ph','telegram-cdn.org'],
  AIGC: ['chatgpt.com','api.openai.com','claude.ai','gemini.google.com','generativelanguage.googleapis.com','antigravity-pa.googleapis.com'],
  Google: ['www.google.com','maps.googleapis.com','fonts.googleapis.com','drive.googleapis.com'],
  Proxy: ['www.cloudflare.com','s3.amazonaws.com','www.facebook.com'],
  DIRECT: ['upos-sz-mirrorcos.bilivideo.com','mtalk.google.com'],
  Bilibili: ['www.bilibili.com'], Netflix: ['www.netflix.com'], 'Disney+': ['www.disneyplus.com']
};
const nodeCases = [
  ['🇰🇷 BUSAN','韩国节点'],['KR BUSAN 2倍','韩国节点'],['US01 0.5x','美国节点'],['USA 01','美国节点'],['AUS 01',''],['RUSSIA 01',''],['美国 10 ×',''],['US 4.000x',''],['US 4倍',''],['5x US',''],['🇨🇳 烟台 01',''],['🇹🇼 01','台湾节点'],['台北 01','台湾节点'],['新加坡 0.1x','狮城节点'],['JP01','日本节点'],['香港 1x','香港节点']
];
let passed=0, failed=0;
function check(label, got, expected, note='') {
  if (got===expected) {passed++;return;}
  failed++;
  console.error(`未通过 ${label}，预期 ${expected||'排除'}，得到 ${got||'未匹配'} ${note}`);
}
const weightCases = [
  ['US 0.5x',0.7],['US 1x',1.3],['US 2x',2],['US 3.5x',3],['US 普通节点',1]
];
function nodeChecks(){
  const groups=[...profile.matchAll(/^(\S+)\s*=\s*smart,.*?policy-regex-filter="([^"]+)"/gm)].map(([,name,exp])=>[name,new RegExp(exp)]);
  for (const [name,expected] of nodeCases) check(name,groups.filter(([,re])=>re.test(name)).map(([k])=>k).join('、'),expected);
  const priorities=[...profile.matchAll(/^\S+\s*=\s*smart,.*?policy-priority="([^"]+)"/gm)].map(m=>m[1]);
  check('六地区权重配置一致', String(new Set(priorities).size===1 && priorities.length===6), 'true');
  const rules=(priorities[0]||'').split(';').map(s=>{
    const m=s.match(/^'(.+):([0-9.]+)'$/); return m?[new RegExp(m[1]),Number(m[2])]:null;
  }).filter(Boolean);
  for (const [name,expected] of weightCases) {
    const hit=rules.find(([re])=>re.test(name));
    check('权重 '+name, String(hit?hit[1]:1), String(expected));
  }
}
async function source(url, n){
  const local=url.match(/^https:\/\/raw\.githubusercontent\.com\/Nexhk\/SurgeNex\/main\/(Rules\/[A-Za-z0-9_-]+\.list)$/);
  if(local)return read(local[1]);
  if (!/^https:\/\/(?:raw\.githubusercontent\.com\/(?:Rabbit-Spec\/Surge\/Master\/Rules|blackmatrix7\/ios_rule_script\/master\/rule\/Surge\/WeChat)|ruleset\.skk\.moe\/List\/(?:domainset|non_ip))\/[a-zA-Z0-9_-]+\.(?:conf|list)$/.test(url)) throw Error(`第 ${n} 行含未列入许可清单的来源，请先审核`);
  for(let attempt=0;attempt<3;attempt++){
    try {
      const r=await fetch(url,{signal:AbortSignal.timeout(20000),redirect:'error'});
      if(!r.ok)throw Error(`HTTP ${r.status}`);
      const text=await r.text();
      if(!text.trim()||/<(?:html|!doctype html)/i.test(text.slice(0,500)))throw Error('上游返回空内容或 HTML');
      return text;
    }catch(e){if(attempt===2)throw Error(`第 ${n} 行下载失败，${e.message}`);}
  }
}
function matcher(rows,plain){
  const exact=new Set(), suffix=new Set(), keyword=[], wild=[];
  for(const row of rows){
    let [type,v]=row.split(',');
    if(plain)[type,v]=row.startsWith('.')?['DOMAIN-SUFFIX',row.slice(1)]:['DOMAIN',row];
    v=v?.trim().toLowerCase();
    if(!v)throw Error('规则缺少值');
    if(type==='DOMAIN')exact.add(v);
    else if(type==='DOMAIN-SUFFIX')suffix.add(v);
    else if(type==='DOMAIN-KEYWORD')keyword.push(v);
    else if(type==='DOMAIN-WILDCARD')wild.push(new RegExp('^'+v.replace(/[.+^${}()|[\]\\]/g,'\\$&').replaceAll('*','.*').replaceAll('?','.')+'$'));
    else if(!/^(?:IP-CIDR6?|IP-ASN|GEOIP|USER-AGENT|URL-REGEX)$/.test(type))throw Error(`尚未支持 ${type}，请复核规则`);
  }
  return h=>{
    if(exact.has(h))return true;
    for(let s=h;s;s=s.includes('.')?s.slice(s.indexOf('.')+1):'')if(suffix.has(s))return true;
    return keyword.some(k=>h.includes(k))||wild.some(w=>w.test(h));
  };
}
async function routes(){
  const rules=[];let inside=false;
  for(const [i,raw] of profile.split(/\r?\n/).entries()){
    const l=raw.trim();if(l.startsWith('[')){inside=l==='[Rule]';continue;}
    if(!inside||!l||/^(?:#|;|\/\/)/.test(l))continue;
    const [type,v,target]=l.split(',').map(x=>x.trim());
    if(type==='FINAL'){rules.push({n:i+1,target:v,test:()=>true});break;}
    if(type==='RULE-SET'&&/^Nex-/.test(v)){rules.push({n:i+1,target,test:()=>false});continue;}
    if(type==='RULE-SET'&&v==='LAN'){rules.push({n:i+1,target,test:matcher(['DOMAIN-SUFFIX,local'],false)});continue;}
    if(type==='RULE-SET'||type==='DOMAIN-SET')rules.push({n:i+1,target,url:v,plain:type==='DOMAIN-SET'});
    else if(/^DOMAIN(?:-SUFFIX|-KEYWORD|-WILDCARD)?$/.test(type))rules.push({n:i+1,target,test:matcher([l],false)});
    else throw Error(`第 ${i+1} 行规则类型尚未支持`);
  }
  const work=rules.filter(r=>r.url);console.log(`读取 ${work.length} 个规则集，项目自己的规则使用本地待检版本。`);
  async function worker(){while(work.length){const r=work.shift();const list=lines(await source(r.url,r.n));if(!list.length)throw Error(`第 ${r.n} 行规则集为空`);r.test=matcher(list,r.plain);}}
  await Promise.all(Array.from({length:4},worker));
  if(explainHost){const host=explainHost.toLowerCase();const r=rules.find(x=>x.test(host));
    console.log(`${host} -> ${r?.target||'未匹配'}（主配置第 ${r?.n} 行${r?.url?'，规则集 '+r.url:''}）`);
    console.log('静态判断：不含模块规则、IP/URL/UA 规则与 Smart 实际选点。');return;}
  for(const [expected,hosts] of Object.entries(cases))for(const host of hosts){const r=rules.find(x=>x.test(host));check(host,r?.target,expected,`主配置第 ${r?.n} 行`);}
}
function nodeReport(){
  const groups=[...profile.matchAll(/^(\S+)\s*=\s*smart,.*?policy-regex-filter="([^"]+)"/gm)].map(([,name,exp])=>[name,new RegExp(exp)]);
  const names=lines(fs.readFileSync(nodesFile,'utf8')).map(l=>l.split('=')[0].trim());
  const counts={};const unmatched=[];
  for(const name of names){const hit=groups.filter(([,re])=>re.test(name)).map(([k])=>k);
    if(!hit.length)unmatched.push(name);for(const k of hit)counts[k]=(counts[k]||0)+1;}
  console.log(`节点共 ${names.length} 个`);
  for(const [k] of groups)console.log(`${k}: ${counts[k]||0}${counts[k]?'':'（空组！）'}`);
  if(unmatched.length)console.log(`未识别 ${unmatched.length} 个：${unmatched.slice(0,20).join('、')}`);
}
(async()=>{if(nodesFile){nodeReport();return;}nodeChecks();await routes();console.log(`共 ${passed+failed} 项，通过 ${passed}，未通过 ${failed}。`);if(failed)process.exitCode=1;})().catch(e=>{console.error('检查未完成，'+e.message);process.exitCode=2;});
