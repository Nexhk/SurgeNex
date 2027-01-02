// SurgeNex 状态面板 v6：版本/规则同步/资源健康/六地区选点倍率
// 选点走 /v1/policy_groups/select（smart 组实测可读）；单项失败降级不拖垮整面板
const LOCAL_VERSION = '1.2.1';
const GROUPS = ['香港节点','美国节点','日本节点','台湾节点','韩国节点','狮城节点'];
function weight(name){
  const m = name.match(/(?<![A-Za-z.\d])(\d+(?:\.\d+)?)\s*[xX×]/) || name.match(/[xX×](\d+(?:\.\d+)?)(?![\d.])/) || name.match(/\|\s*(0\.\d+)$/);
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
let lines = [], pending = 3 + GROUPS.length, finished = false, alert = false;
function finish(){
  if(finished || --pending > 0) return;
  finished = true;
  $done({title:'SurgeNex', content:lines.filter(Boolean).join('\n'),
    style: alert ? 'alert' : 'info',
    icon:'waveform.path.ecg', 'icon-color': alert ? '#FF9500' : '#0A84FF'});
}
setTimeout(()=>{ if(!finished){ pending = 0; finish(); } }, 12000);
$httpClient.get('https://raw.githubusercontent.com/Nexhk/SurgeNex/main/SurgeNex.conf', (e,r,data)=>{
  let ver = null;
  if(!e && data){ const m = data.match(/配置 v([\d.]+)/); if(m) ver = m[1]; }
  if(ver) lines[0] = '当前 v'+LOCAL_VERSION+' · 最新 v'+ver + (ver===LOCAL_VERSION ? ' · 已是最新' : ' · 有更新');
  else { lines[0] = '当前 v'+LOCAL_VERSION+' · 最新版本读取失败'; alert = true; }
  finish();
});
$httpClient.get('https://github.com/Nexhk/SurgeNex/commits/main/Rules/AIGC.list.atom', (e,r,data)=>{
  let t = null;
  if(!e && data){ const m = data.match(/<updated>([^<]+)<\/updated>/g); if(m && m[1]) t = ago(m[1].replace(/<\/?updated>/g,'')); }
  lines[1] = '规则同步：'+(t || '读取失败');
  if(!t) alert = true;
  finish();
});
$httpAPI('GET','/v1/external_resources',null,(data)=>{
  const defs = data && Array.isArray(data.defines) ? data.defines : null;
  if(!defs){ lines[2] = '规则资源：状态不可读'; alert = true; }
  else{
    const remote = defs.filter(x=>x && x.local !== true);
    const broken = remote.filter(x=>x.ready === false || x.error);
    const now = Date.now()/1000;
    const stale = remote.filter(x=>Number(x.updatedAt)>0 && now-Number(x.updatedAt) > 72*3600);
    if(broken.length){ lines[2] = '规则资源：异常 '+broken.length+'/'+remote.length; alert = true; }
    else if(stale.length) lines[2] = '规则资源：较久未更新 '+stale.length+'/'+remote.length;
    else lines[2] = '规则资源：正常 '+remote.length+' 项';
  }
  finish();
});
GROUPS.forEach((g,i)=>{
  $httpAPI('GET','/v1/policy_groups/select?group_name='+encodeURIComponent(g),null,(result)=>{
    const sel = (result && (result.policy || result.selected || result.decision)) || null;
    lines[3+i] = sel ? g.replace('节点','')+' '+sel+'（'+weight(sel)+'）' : g.replace('节点','')+' 选点读取失败';
    if(!sel) alert = true;
    finish();
  });
});
