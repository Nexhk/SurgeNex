#!/usr/bin/env python3
"""Merge Rabbit AIGC.list + Moyu Ai.yaml into deduplicated Rules/AIGC.list."""
import re, urllib.request
def fetch(url):
    import time
    for i in range(5):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            return urllib.request.urlopen(req, timeout=30).read().decode()
        except Exception:
            if i == 4: raise
            time.sleep(10)
def fetch_rules(url, parse):
    text = fetch(url)
    if '<html' in text[:500].lower():
        raise ValueError(f'upstream returned HTML: {url}')
    return parse(text)
rabbit_rules = fetch_rules('https://raw.githubusercontent.com/Rabbit-Spec/Surge/master/Rules/AIGC.list',
    lambda text: [l.strip() for l in text.splitlines() if l.strip() and not l.strip().startswith('#')])
moyu_rules = fetch_rules('https://ddgksf2013.top/filter/Ai.yaml',
    lambda text: [m.group(1) for line in text.splitlines()
                  if (m := re.match(r'\s*-\s*(DOMAIN(?:-SUFFIX|-KEYWORD)?,[^,\s]+)\s*$', line))])
if len(rabbit_rules) < 300: raise ValueError(f'Rabbit AIGC 规则数量异常: {len(rabbit_rules)}')
if len(moyu_rules) < 10: raise ValueError(f'墨鱼 AI 规则数量异常: {len(moyu_rules)}')
rules = rabbit_rules + moyu_rules
# drop shared-platform suffixes (would hijack generic services into AIGC);
# exact DOMAIN entries under them are kept
SHARED_SUFFIXES = {'googleapis.com','googleusercontent.com','amazonaws.com',
 'cloudflare.com','facebook.com','fbcdn.net','meta.com','wp.com',
 'azureedge.net','imgix.net'}
rules = [r for r in rules if not (r.startswith('DOMAIN-SUFFIX,')
         and r.split(',',1)[1].lower().lstrip('.') in SHARED_SUFFIXES)]
# normalize + dedupe; drop DOMAIN covered by a DOMAIN-SUFFIX
suffixes = {r.split(',',1)[1].lower().lstrip('.') for r in rules if r.startswith('DOMAIN-SUFFIX,')}
seen, out = set(), []
for r in rules:
    parts = r.split(',')
    if len(parts) >= 2: parts[1] = parts[1].lower().lstrip('.') if parts[0].startswith('DOMAIN') else parts[1]
    r = ','.join(parts)
    if r in seen: continue
    if parts[0] == 'DOMAIN' and any(parts[1] == s or parts[1].endswith('.'+s) for s in suffixes): continue
    if parts[0] == 'DOMAIN-SUFFIX' and any(parts[1] != s and parts[1].endswith('.'+s) for s in suffixes): continue
    seen.add(r); out.append(r)
if len(out) < 400: raise ValueError(f'合并后规则数量异常: {len(out)}')
required = {'DOMAIN-SUFFIX,openai.com','DOMAIN-SUFFIX,chatgpt.com',
            'DOMAIN-SUFFIX,claude.ai','DOMAIN-SUFFIX,gemini.google.com'}
missing = required - set(out)
if missing: raise ValueError(f'关键规则缺失: {missing}')
leaked = [r for r in out if r.startswith('DOMAIN-SUFFIX,')
          and r.split(',',1)[1] in SHARED_SUFFIXES]
if leaked: raise ValueError(f'共享后缀重新出现: {leaked}')
bad = [r for r in out if not re.match(r'^(DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD|DOMAIN-WILDCARD|IP-CIDR|IP-CIDR6|IP-ASN),[^,\s]+(,no-resolve)?$', r)]
if bad: raise ValueError(f'规则格式异常: {bad[:5]}')
try:
    old = [l for l in open('Rules/AIGC.list').read().splitlines() if l and not l.startswith('#')]
    if old and abs(len(out)-len(old)) > max(100, len(old)*0.3):
        raise ValueError(f'规则数量突变: {len(old)} -> {len(out)}')
except FileNotFoundError:
    pass
hdr = "# AIGC Rules (Rabbit-Spec AIGC.list + ddgksf2013 Ai.yaml, merged & deduplicated)\n"
open('Rules/AIGC.list','w').write(hdr + "\n".join(out) + "\n")
print(len(rules), '->', len(out))
