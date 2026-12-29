"""Build a local shortlist without changing the running proxy or browser settings."""
import concurrent.futures as futures
import contextlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import random
import argparse
from collections import defaultdict
import re
import shutil
import socket
import statistics
import subprocess
import tempfile
import time
import uuid

import yaml

ROOT = Path(__file__).resolve().parent / 'clash'
CORE = ROOT / 'clash.meta-windows-386.exe'
CACHE = ROOT / 'optimized.json'
SOURCES = ('haiwanai/free-nodes/main/sub.yaml', 'zhuhaiuk/free-nodes/main/clash_config.yaml')
REGIONS = {
    'HK': '香港|Hong Kong|🇭🇰', 'JP': '日本|东京|Japan|🇯🇵', 'TW': '台湾|Taiwan|🇹🇼',
    'KR': '韩国|Korea|🇰🇷', 'SG': '新加坡|Singapore|🇸🇬', 'US': '美国|United States|🇺🇸',
    'GB': '英国|United Kingdom|🇬🇧', 'DE': '德国|Germany|🇩🇪', 'FR': '法国|France|🇫🇷',
    'CA': '加拿大|Canada|🇨🇦', 'AU': '澳大利亚|Australia|🇦🇺', 'NL': '荷兰|Netherlands|🇳🇱',
    'IN': '印度(?!尼西亚)|India|🇮🇳', 'VN': '越南|Vietnam|🇻🇳', 'RU': '俄罗斯|Russia|🇷🇺'
}


def download(source):
    raw = 'https://raw.githubusercontent.com/' + source
    cdn = 'https://cdn.jsdelivr.net/gh/' + source.replace('/main/', '@main/')
    for url, proxy in ((raw, 'http://127.0.0.1:7890'), (cdn, ''), (raw, '')):
        try:
            result = subprocess.run(['curl.exe', '-q', '-fsS', '--max-time', '5', '--max-filesize', '1048576',
                                     '--proxy', proxy, url], capture_output=True, timeout=7, check=True,
                                    creationflags=subprocess.CREATE_NO_WINDOW)
            entries = yaml.safe_load(result.stdout)['proxies']
            if isinstance(entries, list) and entries:
                return entries[:1000]
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, yaml.YAMLError, RecursionError):
            continue
    return []


def candidate(item, personal=False):
    # Whitelist fields for standalone routes. Never import rules, controllers, or commands.
    if not isinstance(item, dict) or item.get('plugin') or item.get('skip-cert-verify'):
        return None
    try:
        server = str(item['server']).strip().lower()
        port = int(item['port'])
        if not 1 <= port <= 65535:
            return None
        try:
            ip = ipaddress.ip_address(server)
            if not ip.is_global or ip.is_multicast or ip.version != 4:
                return None
        except ValueError:
            if not personal or not re.fullmatch(r'(?=.{1,253}$)(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}',server):
                return None
            ip = server
    except (KeyError, ValueError, TypeError):
        return None
    kind = item.get('type')
    proxy = dict(name='Best', type=kind, server=str(ip), port=port)
    if kind in ('vless','vmess') and item.get('tls') is True:
        try:
            proxy['uuid'] = str(uuid.UUID(str(item.get('uuid'))))
        except ValueError:
            return None
        host = item.get('servername') or item.get('sni')
        if not isinstance(host,str) or not re.fullmatch(r'[A-Za-z0-9.-]{1,253}',host):
            return None
        proxy.update(tls=True,servername=host,network=item.get('network','tcp'))
        if kind=='vmess':
            proxy.update(cipher='auto',alterId=0)
        if proxy['network']=='ws':
            opts=item.get('ws-opts') or {}
            if not isinstance(opts,dict) or not isinstance(opts.get('headers',{}),dict): return None
            path=opts.get('path','/')
            header=opts.get('headers',{}).get('Host',host)
            if not isinstance(path,str) or not path.startswith('/') or not isinstance(header,str) or not re.fullmatch(r'[A-Za-z0-9.-]+',header): return None
            proxy['ws-opts']={'path':path,'headers':{'Host':header}}
        elif proxy['network']!='tcp':
            return None
        if item.get('reality-opts'):
            opts=item['reality-opts']
            if not isinstance(opts,dict) or not isinstance(opts.get('public-key'),str): return None
            proxy['reality-opts']={'public-key':opts['public-key'],'short-id':str(opts.get('short-id',''))}
            proxy['client-fingerprint']='chrome'
            if item.get('flow')=='xtls-rprx-vision':proxy['flow']=item['flow']
        fields=()
    elif kind == 'ss' and item.get('cipher') in ('aes-128-gcm','aes-256-gcm','chacha20-ietf-poly1305','chacha20-poly1305'):
        fields = ('cipher', 'password')
    elif kind in ('trojan','hysteria2') and not item.get('obfs'):
        fields = ('password', 'sni', 'alpn')
    else:
        return None
    if fields and (not isinstance(item.get('password'), (str, int)) or not item.get('password')):
        return None
    for key in fields:
        value = item.get(key)
        if isinstance(value, (str, int)):
            proxy[key] = str(value)
        elif key == 'alpn' and isinstance(value, list) and all(isinstance(x,str) for x in value):
            proxy[key] = value
    name = str(item.get('name',''))
    region = next((k for k,v in REGIONS.items() if re.search(v + r'|(?<![a-z])' + k + r'(?![a-z])',name,re.I)), '—')
    return dict(id='p' + uuid.uuid5(uuid.NAMESPACE_URL, f'{kind}://{ip}:{port}').hex[:16], region=region, proxy=proxy)


def balanced(routes, limit):
    groups = defaultdict(list)
    for route in routes:
        groups[route['region']].append(route)
    selected = []
    while len(selected) < limit and groups:
        for region in list(groups):
            selected.append(groups[region].pop(0))
            if not groups[region]:
                del groups[region]
            if len(selected) == limit:
                break
    return selected


def config(proxy, port):
    return yaml.safe_dump({'mixed-port': port, 'allow-lan': False, 'mode': 'rule', 'log-level': 'error',
                           'proxies':[proxy], 'rules':['MATCH,Best']}, sort_keys=False, width=4096)


def github(port, timeout=4):
    conn = http.client.HTTPSConnection('127.0.0.1', port, timeout=timeout)
    conn.set_tunnel('github.com',443)
    try:
        start = time.monotonic()
        conn.request('HEAD', '/', headers={'Host':'github.com','User-Agent':'GitHubAccelerator/3.2.0','Connection':'close'})
        response = conn.getresponse()
        if 200 <= response.status < 400:
            return max(1,round(1000*(time.monotonic()-start)))
    except (OSError,http.client.HTTPException):
        pass
    finally:
        conn.close()
    return None


def score(c, times):
    good = [x for x in times if x is not None]
    if len(good) < 2:
        return None
    return dict(id=c['id'], region=c['region'], server=c['proxy']['server'], successes=len(good), attempts=len(times),
                median=round(statistics.median(good)), spread=max(good)-min(good), samples=times,
                checkedAt=round(time.time()*1000), config=config(c['proxy'],7890))


def exit_country(port):
    # Use the same isolated proxy as the successful GitHub request.
    conn = http.client.HTTPSConnection('127.0.0.1',port,timeout=2.5)
    conn.set_tunnel('www.cloudflare.com',443)
    try:
        conn.request('GET','/cdn-cgi/trace',headers={'Host':'www.cloudflare.com','Connection':'close','Cache-Control':'no-cache'})
        response=conn.getresponse()
        if response.status == 200:
            country=re.search(rb'(?m)^loc=([A-Z]{2})\r?$',response.read(4096))
            if country and country[1] not in (b'XX',b'ZZ'):
                return country[1].decode('ascii')
    except (OSError,http.client.HTTPException):
        pass
    finally:
        conn.close()
    return '—'


def sample_route(c, port, proc):
    times = []
    for i in range(3):
        if proc.poll() is not None:
            return 'not_ready'
        # Use real HTTPS for the fast pass too. Give a known route one more chance.
        quick = i == 0 and not c.get('historical')
        times.append(github(port, timeout=2.5 if quick else 4))
        if not any(times) and (quick or i == 1):
            return None
        if i < 2:
            time.sleep(.1)
    return score(c,times)


def probe(c):
    with tempfile.TemporaryDirectory(prefix='gha-probe-') as tmp:
        folder = Path(tmp)
        for filename in ('Country.mmdb','GeoSite.dat'):
            shutil.copyfile(ROOT/filename,folder/filename)
        with socket.socket() as s:
            s.bind(('127.0.0.1',0))
            port = s.getsockname()[1]
        (folder/'config.yaml').write_text(config(c['proxy'],port),encoding='utf-8')
        with subprocess.Popen([str(CORE),'-d',tmp], cwd=tmp, stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                              creationflags=subprocess.CREATE_NO_WINDOW) as proc:
            try:
                deadline = time.monotonic()+5
                while proc.poll() is None and time.monotonic() < deadline:
                    try:
                        with socket.create_connection(('127.0.0.1',port),timeout=.15):
                            break
                    except OSError:
                        time.sleep(.1)
                else:
                    return 'not_ready'
                row = sample_route(c, port, proc)
                if isinstance(row,dict) and proc.poll() is None:
                    row['region'] = exit_country(port)
                    row['verified'] = row['region'] != '—'
                return row
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=4)


PER_REGION = 2
REGION_BATCH = 6
WORKERS = 5
HISTORY = 10
BATCH = 24


def merit(row):
    # Success first; temper a single unusually fast round with the previous ones.
    measured = row['median'] + .25 * row['spread']
    return (-row['successes'] / row.get('attempts', 3),
            .75 * measured + .25 * row.get('averageCost', measured), row['median'])


def rank(rows):
    groups = defaultdict(list)
    seen = set()
    for row in sorted(rows, key=merit):
        group = groups[row['region']]
        if len(group) < PER_REGION and row['server'] not in seen:
            group.append(row)
            seen.add(row['server'])
    return [r for group in groups.values() for r in group]


def load_history():
    try:
        data = json.loads(CACHE.read_text(encoding='utf-8-sig'))
        if not isinstance(data, dict):
            return []
        records = data.get('history', data.get('items', []))
    except (OSError, ValueError):
        return []
    if not isinstance(records, list):
        return []
    saved = []
    seen = set()
    for row in records[:HISTORY * (len(REGIONS) + 1)]:
        try:
            # Parse only a supported proxy, never replay a full YAML document.
            route = candidate(yaml.safe_load(row['config'])['proxies'][0])
            if not route or route['id'] != row['id'] or route['proxy']['server'] != row['server'] or row['server'] in seen:
                continue
            if not all(isinstance(row.get(k), int) and row[k] >= 0 for k in ('median', 'successes', 'spread', 'checkedAt')):
                continue
            if not 2 <= row['successes'] <= int(row.get('attempts', 3)):
                continue
            row['attempts'] = int(row.get('attempts', 3))
            row['misses'] = max(0, int(row.get('misses', 0)))
            row['wins'] = max(1, int(row.get('wins', 1)))
            row['averageCost'] = float(row.get('averageCost', row['median'] + .25 * row['spread']))
            route['region'] = row['region'] if row.get('verified') and re.fullmatch('[A-Z]{2}', str(row.get('region',''))) else '—'
            row['region'] = route['region']
            seen.add(row['server'])
            saved.append((route, row))
        except (KeyError, IndexError, ValueError, TypeError, AttributeError, yaml.YAMLError, RecursionError):
            continue
    return saved


def build_batch(entries, saved, region=None):
    limit = REGION_BATCH if region else BATCH
    eligible = [dict(c,historical=True) for c, _ in saved if not region or c['region'] == region]
    # Keep capacity for discoveries even when a region has a long history.
    prior = balanced(eligible, min(4 if region else 12, limit))
    fresh = {}
    for entry in entries:
        c = candidate(entry)
        if c and (not region or c['region'] == region):
            fresh.setdefault(c['id'], c)
    known = {c['proxy']['server'] for c, _ in saved}
    new = list(fresh.values())
    random.shuffle(new)
    new.sort(key=lambda c: c['proxy']['type']=='ss')
    unique = []
    for c in new:
        server = c['proxy']['server']
        if server not in known:
            known.add(server)
            unique.append(c)
    for c in prior:
        if c['id'] in fresh:
            c['proxy'] = fresh[c['id']]['proxy']
    batch = prior + balanced(unique, limit-len(prior))
    used = {c['id'] for c in batch}
    return batch + balanced([c for c in eligible if c['id'] not in used], limit-len(batch))


def save(rows, saved=(), tested=None):
    # A scoped test must not invalidate other regions or penalize untested routes.
    if not rows:
        return False
    previous = {row['id']: row for _, row in saved}
    tested = set(previous) if tested is None else set(tested)
    passed = []
    for row in rows:
        old = previous.pop(row['id'], None)
        cost = row['median'] + .25 * row['spread']
        passed.append(dict(row, misses=0, wins=(old['wins'] if old else 0)+1,
                           averageCost=round((old['averageCost'] + cost)/2 if old else cost, 2)))
    reserves = []
    for old in previous.values():
        if old['id'] not in tested:
            reserves.append(old)
        elif old['misses'] < 2:
            reserves.append(dict(old, misses=old['misses']+1))
    top = rank(passed)
    refreshed = {r['region'] for r in passed}
    # Keep the prior winners in untouched regions, never promote an untested reserve.
    old_top = set()
    if CACHE.exists():
        try:
            old_top = {r['id'] for r in json.loads(CACHE.read_text('utf-8-sig'))['items']}
        except (OSError, ValueError, TypeError, KeyError):
            pass
    for old in reserves:
        if old['id'] in old_top and old['region'] not in refreshed and old['id'] not in tested:
            top.append(old)
    top = rank(top)
    history = list(top)
    ids = {r['id'] for r in top}
    counts = defaultdict(int)
    for r in top:
        counts[r['region']] += 1
    for r in sorted(passed+reserves, key=lambda x:(x['misses'], -min(3,x['wins']), merit(x))):
        if r['id'] not in ids and counts[r['region']] < HISTORY:
            history.append(r)
            counts[r['region']] += 1
            ids.add(r['id'])
    tmp = CACHE.with_suffix('.'+uuid.uuid4().hex+'.tmp')
    try:
        tmp.write_text(json.dumps({'items':top, 'history':history}, ensure_ascii=False), encoding='utf-8')
        os.replace(tmp, CACHE)
    finally:
        with contextlib.suppress(FileNotFoundError):
            tmp.unlink()
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--region', default='ALL')
    scope = parser.parse_args().region
    if not re.fullmatch('ALL|[A-Z]{2}',scope):
        return 4
    region = None if scope == 'ALL' else '—' if scope == 'ZZ' else scope
    saved = load_history()
    with futures.ThreadPoolExecutor(max_workers=WORKERS) as pool:
        feeds = list(pool.map(download, SOURCES))
        batch = build_batch([x for feed in feeds for x in feed], saved, region)
        if not batch:
            return 4 if any(feeds) else 2
        results = []
        for job in futures.as_completed([pool.submit(probe,c) for c in batch]):
            try:
                result = job.result()
            except (OSError, subprocess.SubprocessError):
                continue
            if isinstance(result, dict):
                results.append(result)
    return 0 if save(results, saved, (c['id'] for c in batch)) else 3


if __name__=='__main__':
    raise SystemExit(main())
