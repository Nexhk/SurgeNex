// SurgeNex 状态面板 v7：版本/规则同步/资源健康/六地区选点倍率/倍率档
// 本脚本会通过 Surge 本机 API 读取 [Proxy Group] 段以识别倍率档；该内容不会外发。
// 单项失败降级显示，不影响其他项目。
const LOCAL_VERSION = '1.2.1';
const GROUPS = ['香港节点','美国节点','日本节点','台湾节点','韩国节点','狮城节点'];
const MODE_PRIORITIES = {
  '省流': "'0(\\.\\d{1,3})[xX×]:0.45';'[xX×]0(\\.\\d{1,3}):0.45';'\\| 0(\\.\\d{1,3}):0.45';'(?<![A-Za-z.\\d])1(\\.\\d{1,2})?[xX×]:1.6';'[xX×]1(?![.\\d]):1.6';'(?<![A-Za-z.\\d])2(\\.\\d{1,2})?[xX×]:2.8';'(?<![A-Za-z.\\d])[3-5](\\.\\d{1,2})?[xX×]:4';'(?<![.\\d])([1-9]\\d+)[xX×]:6'",
  '均衡': "'0(\\.\\d{1,3})[xX×]:0.7';'[xX×]0(\\.\\d{1,3}):0.7';'\\| 0(\\.\\d{1,3}):0.7';'(?<![A-Za-z.\\d])1(\\.\\d{1,2})?[xX×]:1.3';'[xX×]1(?![.\\d]):1.3';'(?<![A-Za-z.\\d])2(\\.\\d{1,2})?[xX×]:2';'(?<![A-Za-z.\\d])[3-5](\\.\\d{1,2})?[xX×]:3';'(?<![.\\d])([1-9]\\d+)[xX×]:5'",
  '冲刺': "'0(\\.\\d{1,3})[xX×]:1';'[xX×]0(\\.\\d{1,3}):1';'\\| 0(\\.\\d{1,3}):1';'(?<![A-Za-z.\\d])1(\\.\\d{1,2})?[xX×]:1';'[xX×]1(?![.\\d]):1';'(?<![A-Za-z.\\d])2(\\.\\d{1,2})?[xX×]:1';'(?<![A-Za-z.\\d])[3-5](\\.\\d{1,2})?[xX×]:1';'(?<![.\\d])([1-9]\\d+)[xX×]:1'"
};
const MODE_WEIGHTS = {'省流':[0.45,1.6,2.8,4],'均衡':[0.7,1.3,2,3],'冲刺':[1,1,1,1]};
let currentMode = null;
const selections = {};
function weight(name){
  const m = name.match(/(?<![A-Za-z.\d])(\d+(?:\.\d+)?)\s*[xX×]/) || name.match(/[xX×](\d+(?:\.\d+)?)(?![\d.])/) || name.match(/\|\s*(0\.\d+)$/);
  if(!m) return '无倍率';
  if(!currentMode) return m[1]+'x';
  const v = parseFloat(m[1]);
  const t = MODE_WEIGHTS[currentMode];
  const w = v<1?t[0] : v<2?t[1] : v<3?t[2] : t[3];
  return m[1]+'x · 权重'+w;
}
function ago(iso){
  const date = new Date(iso);
  if(Number.isNaN(date.getTime())) return null;
  const h = Math.floor((Date.now()-date.getTime())/36e5);
  if(h<1) return '刚刚';
  if(h<24) return h+' 小时前';
  return Math.floor(h/24)+' 天前';
}
let lines = [], pending = 4 + GROUPS.length, finished = false, alert = false;
function finish(){
  if(finished || --pending > 0) return;
  finished = true;
  GROUPS.forEach((g,i)=>{ const sel = selections[g];
    lines[3+i] = sel ? g.replace('节点','')+' '+sel+'（'+weight(sel)+'）' : lines[3+i]; });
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
    if(sel) selections[g] = sel;
    lines[3+i] = sel ? g.replace('节点','')+' '+sel : g.replace('节点','')+' 选点读取失败';
    if(!sel) alert = true;
    finish();
  });
});
$httpAPI('GET','/v1/profiles/section?name='+encodeURIComponent('Proxy Group'),null,(data)=>{
  if(!data || typeof data.content !== 'string' || data.error){
    lines[9] = '倍率档：配置不可读';
    alert = true;
    finish();
    return;
  }
  const found = {};
  for(const line of data.content.split(/\r?\n/)){
    const m = line.match(/^\s*([^#=]+?)\s*=\s*smart\s*,/i);
    if(!m || GROUPS.indexOf(m[1].trim()) < 0) continue;
    const p = line.match(/policy-priority="([^"]+)"/);
    if(p) found[m[1].trim()] = p[1];
  }
  const values = GROUPS.map(name => found[name]);
  if(values.some(v => !v)) lines[9] = '倍率档：部分地区组无权重';
  else {
    const mode = Object.keys(MODE_PRIORITIES).find(name => values.every(v => v === MODE_PRIORITIES[name]));
    currentMode = mode || null;
    lines[9] = '倍率档：'+(mode || '自定义');
  }
  finish();
});
