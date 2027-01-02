// SurgeNex 状态面板：版本/规则同步/六地区选点倍率
const LOCAL_VERSION = '1.2.1';
const GROUPS = ['香港节点','美国节点','日本节点','台湾节点','韩国节点','狮城节点'];
function weight(name){
  const m = name.match(/(?<![.\d])(\d+(?:\.\d+)?)\s*[xX×]/);
  if(!m) return '无倍率';
  const v = parseFloat(m[1]);
  const w = v<1?0.7 : v<2?1.3 : v<3?2 : 3;
  return m[1]+'x · 权重'+w;
}
function ago(iso){
  const h = Math.floor((Date.now()-new Date(iso).getTime())/36e5);
  if(h<1) return '刚刚';
  if(h<24) return h+' 小时前';
  return Math.floor(h/24)+' 天前';
}
let lines = [], pending = 3;
function finish(){
  if(--pending) return;
  $done({title:'SurgeNex', content:lines.join('\n'), icon:'waveform.path.ecg', 'icon-color':'#0A84FF'});
}
$httpClient.get('https://raw.githubusercontent.com/Nexhk/SurgeNex/main/SurgeNex.conf', (e,r,data)=>{
  let ver = '未知';
  if(!e && data){ const m = data.match(/配置 v([\d.]+)/); if(m) ver = m[1]; }
  lines[0] = '当前 v'+LOCAL_VERSION+' · 最新 v'+ver + (ver===LOCAL_VERSION ? ' · 已是最新' : ' · 有更新');
  finish();
});
$httpClient.get({url:'https://api.github.com/repos/Nexhk/SurgeNex/commits?path=Rules/AIGC.list&per_page=1', headers:{'User-Agent':'SurgeNex-Panel'}}, (e,r,data)=>{
  let t = '未知';
  try{ t = ago(JSON.parse(data)[0].commit.author.date); }catch(_){}
  lines[1] = '规则同步：'+t;
  finish();
});
$httpAPI('GET','/v1/policy_groups',null,(result)=>{
  try{
    const groups = result.groups || result; lines[8]='DBG '+JSON.stringify(result).slice(0,300);
    GROUPS.forEach((g,i)=>{
      const info = groups[g] || {};
      const sel = info.selected || info.decision || '—';
      lines[2+i] = g.replace('节点','')+' '+sel+'（'+weight(sel)+'）';
    });
  }catch(_){ lines[2]='选点读取失败'; }
  finish();
});
