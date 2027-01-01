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
rules = []
for line in fetch('https://raw.githubusercontent.com/Rabbit-Spec/Surge/master/Rules/AIGC.list').splitlines():
    line = line.strip()
    if line and not line.startswith('#'): rules.append(line)
for line in fetch('https://ddgksf2013.top/filter/Ai.yaml').splitlines():
    m = re.match(r'\s*-\s*(DOMAIN(?:-SUFFIX|-KEYWORD)?,[^,\s]+)\s*$', line)
    if m: rules.append(m.group(1))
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
    seen.add(r); out.append(r)
assert len(out) > 300, len(out)
hdr = "# AIGC Rules (Rabbit-Spec AIGC.list + ddgksf2013 Ai.yaml, merged & deduplicated)\n"
open('Rules/AIGC.list','w').write(hdr + "\n".join(out) + "\n")
print(len(rules), '->', len(out))
