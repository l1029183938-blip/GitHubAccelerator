import base64
import tempfile
import unittest
from unittest.mock import patch, Mock
from pathlib import Path
import yaml
import subscriptions as sub
import optimize

SAMPLE=b'''mixed-port: 9999
rules: [DIRECT]
proxies:
  - {name: Japan, type: ss, server: route.example.org, port: 443, cipher: aes-256-gcm, password: fixture}
  - {name: Unsupported, type: unknown}
'''

class SubscriptionTests(unittest.TestCase):
    def test_import_update_failure_and_delete(self):
        with tempfile.TemporaryDirectory() as d, patch.object(sub,'STORE',Path(d)/'test.json'):
            args=dict(action='import',group='Demo',file=base64.b64encode(SAMPLE))
            self.assertEqual(sub.manage(args),dict(ok=True,count=1,skipped=1))
            before=sub.STORE.read_bytes()
            with self.assertRaises(ValueError):sub.manage(dict(args,file=base64.b64encode(b'proxies: []')))
            self.assertEqual(sub.STORE.read_bytes(),before)
            sub.manage(dict(action='remove',group='Demo'))
            self.assertNotIn('Demo',sub.STORE.read_text())

    def test_link_refresh_and_config_isolation(self):
        with tempfile.TemporaryDirectory() as d, patch.object(sub,'STORE',Path(d)/'test.json'),patch.object(sub,'download',return_value=SAMPLE) as download:
            sub.manage(dict(action='import',group='Demo',url='https://example.org/fixture'))
            sub.manage(dict(action='refresh',group='Demo'))
            self.assertEqual(download.call_count,2)
            node=sub.parse(SAMPLE,'Demo')[0][0]
            cfg=yaml.safe_load(node['config'])
            self.assertEqual(cfg['mixed-port'],7890)
            self.assertEqual(cfg['rules'],['MATCH,Best'])
            self.assertTrue(node['id'].startswith('u'))
            self.assertNotEqual(node['id'],sub.parse(SAMPLE,'Other')[0][0]['id'])

    def test_exit_uses_local_route_and_ignores_missing_country(self):
        with patch.object(optimize.http.client,'HTTPSConnection') as client:
            conn=client.return_value
            conn.getresponse.return_value.status=200
            conn.getresponse.return_value.read.side_effect=[b'loc=TH\n',b'none']
            self.assertEqual(optimize.exit_country(8765),'TH')
            client.assert_called_with('127.0.0.1',8765,timeout=2.5)
            self.assertEqual(optimize.exit_country(8765),'—')

    def test_slow_direct_download_retries_via_local_proxy(self):
        with patch.object(sub, '_fetch', side_effect=[TimeoutError(),SAMPLE]) as fetch:
            self.assertEqual(sub.download('https://example.org/demo'),SAMPLE)
            self.assertEqual([call.args[1] for call in fetch.call_args_list],
                             [{},{'https':'http://127.0.0.1:7890'}])

    def test_partial_download_not_imported(self):
        with patch.object(sub.urllib.request, 'build_opener') as build:
            response=build.return_value.open.return_value.__enter__.return_value
            response.read.return_value=SAMPLE
            response.headers={'Content-Length':str(len(SAMPLE)+10)}
            with self.assertRaisesRegex(ValueError,'network'):
                sub.download('https://example.org/demo')

    def test_no_retry_for_redirect_auth_or_invalid_cert(self):
        for exc,code in [(sub.urllib.error.HTTPError('https://example.org',302,'redirect',{},None),'redirect'),
                         (sub.urllib.error.HTTPError('https://example.org',403,'forbidden',{},None),'denied'),
                         (sub.urllib.error.URLError(sub.ssl.SSLCertVerificationError()),'certificate')]:
            with patch.object(sub, '_fetch', side_effect=exc) as fetch:
                with self.assertRaisesRegex(ValueError,code):
                    sub.download('https://example.org/demo')
                self.assertEqual(fetch.call_count,1)

    def test_download_deadline_and_direct_success(self):
        with patch.object(sub.urllib.request,'build_opener') as build:
            response=build.return_value.open.return_value.__enter__.return_value
            response.headers={}
            response.read.return_value=SAMPLE
            self.assertEqual(sub.download('https://example.org/demo'),SAMPLE)
            self.assertEqual(build.call_count,1)
            import time
            response.read.side_effect=lambda n: time.sleep(.2)
            with self.assertRaises(TimeoutError):
                sub._fetch('https://example.org/demo',{},.02)

    def test_name_region_only(self):
        rows, _ = sub.parse(SAMPLE, 'Demo')
        self.assertEqual(rows[0]['region'], 'JP')
