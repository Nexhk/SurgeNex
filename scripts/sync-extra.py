#!/usr/bin/env python3
"""Sync Unbreak (ddgksf2013) and GitHub (ddgksf2013 QX format) rule lists."""
import re, urllib.request, time
def fetch(url):
    for i in range(5):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            return urllib.request.urlopen(req, timeout=30).read().decode()
        except Exception:
            if i == 4: raise
            time.sleep(10)
# Unbreak: already Surge format
rules = [l.strip() for l in fetch('https://raw.githubusercontent.com/ddgksf2013/Filter/master/Unbreak.list').splitlines()
         if l.strip() and not l.strip().startswith('#')]
assert len(rules) > 20, len(rules)
open('Rules/Unbreak.list','w').write("# Unbreak (ddgksf2013, ad-block false-positive fixes)\n" + "\n".join(rules) + "\n")
print('unbreak', len(rules))
# GitHub: QX HOST/HOST-SUFFIX/HOST-KEYWORD,policy -> Surge DOMAIN*
out = []
for line in fetch('https://ddgksf2013.top/filter/Github.list').splitlines():
    m = re.match(r'\s*(HOST|HOST-SUFFIX|HOST-KEYWORD),([^,]+)', line)
    if m: out.append({'HOST':'DOMAIN','HOST-SUFFIX':'DOMAIN-SUFFIX','HOST-KEYWORD':'DOMAIN-KEYWORD'}[m.group(1)] + ',' + m.group(2).strip().lower())
out = sorted(set(out) - {'DOMAIN-KEYWORD,github'})
assert len(out) > 20, len(out)
open('Rules/GitHub.list','w').write("# GitHub (ddgksf2013, converted from QX format)\n" + "\n".join(out) + "\n")
print('github', len(out))
