#!/usr/bin/env python3
"""Sync Unbreak and GitHub rule lists with per-source failure isolation.

Each source is validated (HTML check, minimum count, key domains, format,
count-change guard, dedupe) before writing; a failed source keeps its
previous file and does not block the other. Exit code is nonzero if any
source failed, after the successful ones have been written.
"""
import os, re, sys, urllib.request, time

def fetch(url):
    for i in range(5):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            text = urllib.request.urlopen(req, timeout=30).read().decode()
            if '<html' in text[:500].lower():
                raise ValueError(f'upstream returned HTML: {url}')
            return text
        except Exception:
            if i == 4: raise
            time.sleep(10)

def validate(name, rules, minimum, required):
    if len(rules) < minimum:
        raise ValueError(f'{name} 规则数量异常: {len(rules)}')
    missing = required - set(rules)
    if missing:
        raise ValueError(f'{name} 关键规则缺失: {missing}')
    bad = [r for r in rules if not re.match(
        r'^(DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD|DOMAIN-WILDCARD|IP-CIDR|IP-CIDR6|IP-ASN),[^\s,]+(,no-resolve)?$', r)]
    if bad:
        raise ValueError(f'{name} 规则格式异常: {bad[:5]}')
    path = f'Rules/{name}.list'
    if os.path.exists(path):
        old = [l for l in open(path).read().splitlines() if l and not l.startswith('#')]
        if old and abs(len(rules) - len(old)) > max(50, len(old) * 0.5):
            raise ValueError(f'{name} 规则数量突变: {len(old)} -> {len(rules)}')
        return len(old)
    return 0

def dedupe_covered(rules):
    suffixes = {r.split(',',1)[1].lower() for r in rules if r.startswith('DOMAIN-SUFFIX,')}
    out = []
    for r in rules:
        kind, _, val = r.partition(',')
        val = val.split(',')[0].lower()
        if kind == 'DOMAIN' and any(val == s or val.endswith('.'+s) for s in suffixes): continue
        if kind == 'DOMAIN-SUFFIX' and any(val != s and val.endswith('.'+s) for s in suffixes): continue
        out.append(r)
    return out

def sync_unbreak():
    rules = [l.strip() for l in fetch(
        'https://raw.githubusercontent.com/ddgksf2013/Filter/master/Unbreak.list').splitlines()
        if l.strip() and not l.strip().startswith('#')]
    rules = dedupe_covered(list(dict.fromkeys(rules)))
    old = validate('Unbreak', rules, 20, {'DOMAIN-SUFFIX,bilivideo.com'})
    open('Rules/Unbreak.list', 'w').write(
        "# Unbreak (ddgksf2013, ad-block false-positive fixes)\n" + "\n".join(rules) + "\n")
    return old, len(rules)

def sync_github():
    out = []
    for line in fetch('https://ddgksf2013.top/filter/Github.list').splitlines():
        m = re.match(r'\s*(HOST|HOST-SUFFIX|HOST-KEYWORD),([^,]+)', line)
        if m:
            out.append({'HOST': 'DOMAIN', 'HOST-SUFFIX': 'DOMAIN-SUFFIX',
                        'HOST-KEYWORD': 'DOMAIN-KEYWORD'}[m.group(1)]
                       + ',' + m.group(2).strip().lower())
    out = dedupe_covered(sorted(set(out) - {'DOMAIN-KEYWORD,github'}))
    old = validate('GitHub', out, 20, {'DOMAIN-SUFFIX,github.com'})
    open('Rules/GitHub.list', 'w').write(
        "# GitHub (ddgksf2013, converted from QX format)\n" + "\n".join(out) + "\n")
    return old, len(out)

failures = []
for name, fn in [('Unbreak', sync_unbreak), ('GitHub', sync_github)]:
    try:
        old, new = fn()
        print(f'{name}: {old} -> {new}')
    except Exception as e:
        failures.append(f'{name}: {e}')
        print(f'{name} FAILED (kept previous): {e}', file=sys.stderr)
if failures:
    print('partial failure: ' + '; '.join(failures), file=sys.stderr)
    sys.exit(1)
