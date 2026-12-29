"""Parse private Clash subscriptions locally. The import payload arrives over stdin."""
import base64
import json
import os
import sys
import uuid
import re
import urllib.request
import urllib.error
import http.client
import queue
import ssl
import threading
from pathlib import Path
from urllib.parse import urlsplit

import yaml
from optimize import candidate, config, REGIONS

STORE = Path(os.environ['LOCALAPPDATA']) / 'GitHubAccelerator' / 'subscriptions.json'
LIMIT = 1024 * 1024


class StrictLoader(yaml.SafeLoader):
    def compose_node(self, parent, index):
        if self.check_event(yaml.AliasEvent):
            raise ValueError('aliases')
        return super().compose_node(parent, index)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def _fetch(url, proxy, seconds):
    # Socket timeouts alone do not bound slow, continuously streaming responses.
    # Only the main thread parses and commits; a late worker can never change a group.
    result = queue.Queue(maxsize=1)

    def read():
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler(proxy), NoRedirect())
            request = urllib.request.Request(url, headers={'User-Agent': 'Clash.Meta'})
            with opener.open(request, timeout=seconds) as response:
                raw = response.read(LIMIT + 1)
                expected = response.headers.get('Content-Length')
                if expected and expected.isdigit() and len(raw) < min(int(expected), LIMIT + 1):
                    raise http.client.IncompleteRead(raw)
            result.put(raw)
        except Exception as exc:
            result.put(exc)

    threading.Thread(target=read, daemon=True).start()
    try:
        value = result.get(timeout=seconds)
    except queue.Empty:
        raise TimeoutError from None
    if isinstance(value, Exception):
        raise value
    return value


def download(url):
    parsed = urlsplit(url)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('url')
    # Leave time for YAML parsing inside the Helper's 20 second task budget.
    reason = 'network'
    for proxy, seconds in (({}, 4), ({'https': 'http://127.0.0.1:7890'}, 11)):
        try:
            return _fetch(url, proxy, seconds)
        except urllib.error.HTTPError as exc:
            exc.close()
            if 300 <= exc.code < 400:
                raise ValueError('redirect') from None
            if exc.code in (401, 403, 404, 410):
                raise ValueError('denied') from None
            if exc.code < 500:
                raise ValueError('http') from None
            reason = 'http'
        except (OSError, http.client.HTTPException) as exc:
            cause = getattr(exc, 'reason', exc)
            if isinstance(cause, ssl.SSLCertVerificationError):
                raise ValueError('certificate') from None
            if isinstance(cause, TimeoutError):
                reason = 'download_timeout'
    raise ValueError(reason)


def name_region(name):
    text = str(name)
    for code, pattern in REGIONS.items():
        if re.search(pattern + r'|(?<![a-z])' + code + r'(?![a-z])', text, re.I):
            return code
    return 'ZZ'


def parse(raw, group):
    if len(raw)>LIMIT:
        raise ValueError('size')
    try:
        doc=yaml.load(raw, Loader=StrictLoader)
    except (yaml.YAMLError, ValueError, RecursionError):
        raise ValueError('format') from None
    if not isinstance(doc,dict) or not isinstance(doc.get('proxies'),list):
        raise ValueError('format')
    rows={}
    for item in doc['proxies'][:1000]:
        route=candidate(item,personal=True)
        if not route:
            continue
        name=' '.join(str(item.get('name','')).split())[:60] or '节点'
        proxy=route['proxy']
        key=uuid.uuid5(uuid.NAMESPACE_URL, json.dumps([group,name,proxy['type'],proxy['server'],proxy['port']],ensure_ascii=False)).hex
        rid='u'+key[:16]
        rows[rid]=dict(id=rid,group=group,name=name,region=name_region(name),server=proxy['server'],config=config(proxy,7890))
        if len(rows)>=100:
            break
    if not rows:
        raise ValueError('unsupported')
    return list(rows.values()),len(doc['proxies'])-len(rows)


def manage(data):
    group=' '.join(str(data.get('group','')).split())
    if not group or len(group)>32:
        raise ValueError('group')
    groups=json.loads(STORE.read_text('utf8'))['groups'] if STORE.exists() else {}
    action=data.get('action')
    count=skipped=0
    active=sys.argv[1] if len(sys.argv)==2 and sys.argv[1].startswith('u') else None
    if active and any(n['id']==active for n in groups.get(group,{}).get('nodes',[])):
        raise ValueError('active')
    if action=='remove':
        groups.pop(group,None)
    else:
        if action=='refresh':
            url=groups[group].get('url')
            if not url:
                raise ValueError('file')
        elif action=='import':
            url=data.get('url','').strip()
        else:
            raise ValueError('action')
        raw=download(url) if url else base64.b64decode(data['file'],validate=True)
        nodes,skipped=parse(raw,group)
        count=len(nodes)
        groups[group]=dict(url=url,nodes=nodes)
    if len(groups)>10 or sum(len(g['nodes']) for g in groups.values())>300:
        raise ValueError('limit')
    STORE.parent.mkdir(parents=True,exist_ok=True)
    tmp=STORE.with_suffix('.'+uuid.uuid4().hex+'.tmp')
    try:
        tmp.write_text(json.dumps({'groups':groups},ensure_ascii=False),encoding='utf8')
        os.replace(tmp,STORE)
    finally:
        tmp.unlink(missing_ok=True)
    return dict(ok=True,count=count,skipped=skipped)


if __name__=='__main__':
    try:
        result=manage(json.loads(base64.b64decode(sys.stdin.buffer.read(),validate=True)))
    except Exception as exc:
        code=str(exc) if type(exc) is ValueError and str(exc) in ('limit','format','unsupported','size','url','active','network','download_timeout','http','denied','certificate','redirect') else 'import_failed'
        result=dict(ok=False,error=code)
    print(json.dumps(result))
