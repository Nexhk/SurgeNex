#!/usr/bin/env python3
"""Merge personal customizations onto Rabbit-Spec Surge-EN base -> SurgeNex.conf.
Exits nonzero if upstream structure changed and merge anchors are missing."""
import re, sys
GROUPS = """Proxy = select, 香港节点, 美国节点, 日本节点, 韩国节点, 台湾节点, 狮城节点, 我的节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Surge.png, category=Groups
Apple = select, DIRECT, Proxy, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Apple_Arcade.png, category=Groups
AIGC = select, 美国节点, Proxy, 香港节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/ChatGPT.png, category=Groups
Google = select, Proxy, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Google.png, category=Groups
Telegram = select, Proxy, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Telegram.png, category=Groups
Netflix = select, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Netflix.png, category=Groups
Disney+ = select, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Disney.png, category=Groups
YouTube = select, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/YouTube.png, category=Groups
Spotify = select, Proxy, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Spotify.png, category=Groups
TikTok = select, Proxy, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/TikTok.png, category=Groups
Bilibili = select, DIRECT, 香港节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Bilibili.png, category=Groups
Media = select, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/GlobalMedia.png, category=Groups
Microsoft = select, DIRECT, Proxy, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Windows.png, category=Groups
PayPal = select, DIRECT, Proxy, 香港节点, 美国节点, 日本节点, 韩国节点, 狮城节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/PayPal.png, category=Groups
Games = select, DIRECT, Proxy, 香港节点, 美国节点, 狮城节点, 日本节点, 台湾节点, icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Game.png, category=Groups"""
REFS = """# > 规则修正/微信直连（防误杀，优先直连）
RULE-SET,https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Rules/Unbreak.list,DIRECT
RULE-SET,https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Surge/WeChat/WeChat.list,DIRECT
# > 自定义分流（远程规则集，改 Rules/ 下 .list 即可，Surge 自动拉取）
# > GitHub（固定美国出口）
RULE-SET,https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Rules/GitHub.list,美国节点
# > Google Voice（固定美国出口）
RULE-SET,https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Rules/GoogleVoice.list,美国节点"""

MCP_TEMPLATE = """# --- 可选: MCP / HTTP API（默认注释不起用；取消 # 并填自己的密钥，勿公开）---
# http-api = 你的HTTP_API密钥@0.0.0.0:6171
# http-api-tls = false
# http-api-mcp = true
"""
TS_TEMPLATE = """# --- 可选: Tailscale 组网（默认注释不起用；取消 # 并填自己的 auth-key）---
# [Proxy]
# My Tailnet = tailscale, section-name=my-tailnet
#
# [Tailscale my-tailnet]
# auth-key = tskey-auth-你的auth-key
# hostname = surge-iphone
# allow-peer-access = true

"""

def must_replace(text, old, new, label):
    assert old in text, f"anchor missing: {label}"
    return text.replace(old, new, 1)

def self_check(text):
    import re
    assert '“' not in text and '”' not in text, "curly quotes found"
    secs = re.findall(r'^\[([^\]]+)\]', text, re.M)
    assert len(secs) == len(set(secs)), f"duplicate sections: {secs}"
    for need in ['General','Proxy Group','Rule','Host','URL Rewrite','MITM']:
        assert need in secs, f"missing section {need}"
    assert 'policy-path=你的订阅地址' in text, "subscription placeholder missing"
    assert 'http://' not in ''.join(l for l in text.splitlines() if 'policy-path' in l), "real subscription leaked"
    assert 'skip-server-cert-verify = false' in text, "MITM cert verify must stay false"
    assert 'skip-server-cert-verify = true' not in text, "MITM cert verify true leaked"
    assert 'dns-server = 223.5.5.5, 119.29.29.29' in text, "dns-server custom missing"
    assert 'encrypted-dns-server = https://223.5.5.5/dns-query, https://doh.pub/dns-query' in text, "DoH custom missing"
    # every rule target group must exist; every policy-regex-filter must compile
    pg = re.search(r'\[Proxy Group\](.*?)(?=\n\[)', text, re.S).group(1)
    groups = set(re.findall(r'^([^#\n=]+?) =', pg, re.M))
    for pat in re.findall(r'policy-regex-filter=([^,\n]+)', pg):
        re.compile(pat)
    rule = re.search(r'\[Rule\](.*?)(?=\n\[)', text, re.S).group(1)
    builtin = {'DIRECT','REJECT','REJECT-NO-DROP','REJECT-DROP'}
    for line in rule.splitlines():
        line=line.strip()
        if not line or line.startswith('#'): continue
        parts=[p.strip() for p in line.split(',')]
        target=parts[-1]
        if target in ('extended-matching','pre-matching','dns-failed','no-resolve'):
            target=parts[-2]
        assert target in groups or target in builtin, f"rule target group missing: {target} in {line}"

def main(src, dst):
    en = open(src).read()
    out, n = re.subn(r'Proxy = select.*?Game = select[^\n]*\n', GROUPS + '\n', en, count=1, flags=re.S)
    assert n == 1, "proxy group anchor missing"
    assert 'policy-path=' in out, "policy-path anchor missing"
    out = re.sub(r'policy-path=[^,\n]*', 'policy-path=你的订阅地址, update-interval=86400', out, count=1)
    assert '[Rule]\n' in out, "rule anchor missing"
    out = out.replace('[Rule]\n', '[Rule]\n' + REFS + '\n', 1)
    anchor = 'RULE-SET,https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Rules/AIGC.list,AIGC'
    assert anchor in out, "AIGC rule anchor missing"
    out = out.replace(anchor, 'RULE-SET,https://raw.githubusercontent.com/Nexhk/SurgeNex/main/Rules/AIGC.list,AIGC,extended-matching', 1)
    # drop duplicate AIGC comment if base already had one right before
    out = out.replace('# > AIGC', '# > AIGC（Rabbit + 墨鱼 Ai 合并去重，仓库每日自动同步）')
    ver = re.search(r'版本：([\d.]+)', en)
    header = ""
    info = ("# > SurgeNex - 基于 Rabbit-Spec Surge-EN v%s 底版 + 个人自定义\n"
            "# > 底版: https://github.com/Rabbit-Spec/Surge/blob/Master/Conf/Spec/Surge-EN.conf\n"
            "# > 使用: 把 policy-path=你的订阅地址 换成自己的订阅地址; MITM 证书在 Surge 内生成\n") % (ver.group(1) if ver else '?')
    anchor = '# > 适用版本：iOS / macOS 的 Surge 6\n'
    assert anchor in out, "applicable-version anchor missing"
    out = out.replace(anchor, anchor + info, 1)
    out = must_replace(out, 'Rules/GlobalMedia.list,GlobalMedia', 'Rules/GlobalMedia.list,Media', 'media rename')
    out = out.replace('# > Telegram\nRULE-SET,https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Rules/Telegram.list,Telegram',
        '# > Google\nRULE-SET,https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Rules/Google.list,Google\n# > Telegram\nRULE-SET,https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Rules/Telegram.list,Telegram', 1)
    out = must_replace(out, '[Host]\n', '[Host]\n# > 本地内网自定义 Host 可直接写在此处\n', 'host hint')
    import re as _re; out = _re.sub(r'\n{3,}', '\n\n', out)
    out = must_replace(out, 'always-real-ip = ', 'always-real-ip = *.10099.com.cn, *.cmpassport.com, *.jegotrip.com.cn, *.icitymobile.mobi, id6.me, *.pingan.com.cn, ', 'always-real-ip')
    out = must_replace(out, '# > 深巷有喵的「Surge_EN」配置', '# > 𝑀𝑎𝑡𝑐ℎ的「Surge_Nex」配置', 'title')
    import datetime as _dt
    _today = _dt.datetime.now(_dt.timezone(_dt.timedelta(hours=8))).strftime('%Y-%m-%d')
    out = re.sub(r'# > 日期：[\d-]+', '# > 日期：' + _today, out, count=1)
    out = re.sub(r'# > 版本：([\d.]+)', r'# > 底版版本：\1', out, count=1)
    out = must_replace(out, '# > 配置作者：https://github.com/Rabbit-Spec/Surge', '# > 配置作者：https://github.com/Nexhk/SurgeNex（底版 Rabbit-Spec Surge-EN）', 'author')
    out = out.replace('# > HTTP API & Web 面板（默认关闭）',
        '# > HTTP API & Web 面板（默认关闭；开启 MCP 见下方 [General] 末尾可选模板，http-api 与 http-api-mcp 取消注释后此处可改 true 开面板）', 1)
    assert '\n[Proxy Group]' in out, "proxy group section anchor missing"
    out = out.replace('\n[Proxy Group]', '\n' + MCP_TEMPLATE + '\n' + TS_TEMPLATE + '[Proxy Group]', 1)
    out = out.replace('新加坡节点','狮城节点').replace('category=SERVER','category=Regions').replace('category=SPEC','category=Nodes')
    out = out.replace('Rules/BiliBili.list,BiliBili','Rules/BiliBili.list,Bilibili')
    out = out.replace('Rules/Game.list,Game','Rules/Game.list,Games')
    out = must_replace(out, 'icon-url=https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Conf/icon/Netflix.png', 'icon-url=https://raw.githubusercontent.com/Nexhk/SurgeNex/main/icons/Netflix3.png', 'icon Netflix')
    out = must_replace(out, 'skip-server-cert-verify = true', 'skip-server-cert-verify = false', 'mitm cert verify')
    out = must_replace(out, 'dns-server = system, 223.5.5.5, 119.29.29.29', 'dns-server = 223.5.5.5, 119.29.29.29', 'dns-server')
    out = must_replace(out, '# encrypted-dns-server = "机场的 DoH"', 'encrypted-dns-server = https://223.5.5.5/dns-query, https://doh.pub/dns-query', 'encrypted-dns-server')
    out = must_replace(out, 'encrypted-dns-server = https://223.5.5.5/dns-query, https://doh.pub/dns-query',
        'encrypted-dns-server = https://223.5.5.5/dns-query, https://doh.pub/dns-query\n'
        '# > 可选：DoH 查询跟随出站规则（默认不启用）。启用后需同时取消 [Rule] 首行两条 DoH 规则的注释，\n'
        '# > DoH 将走代理，DNS 泄漏检测全绿；代价是国内域名解析走代理出口、CDN 调度可能变差，节点不可用时 DNS 一并受影响。\n'
        '# encrypted-dns-follow-outbound-mode = true', 'doh follow outbound comment')
    out = must_replace(out, 'Rules/ChinaCIDR.list,DIRECT', 'Rules/ChinaCIDR.list,DIRECT,no-resolve', 'chinacidr no-resolve')
    out = must_replace(out, '[Rule]\n', '[Rule]\n'
        '# > 可选：配合 [General] 的 encrypted-dns-follow-outbound-mode 使用，取消注释后 DoH 走代理（见 General 说明）\n'
        '# DOMAIN,doh.pub,Proxy\n'
        '# IP-CIDR,223.5.5.5/32,Proxy,no-resolve\n', 'doh proxy rules comment')
    self_check(header + out)
    open(dst, 'w').write(header + out)
if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
