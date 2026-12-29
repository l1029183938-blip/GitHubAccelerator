import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import optimize as opt


def fixture(n, ms=500):
    c = opt.candidate(dict(type='ss',server=f'8.8.4.{n}',port=443,cipher='aes-256-gcm',password='fixture'))
    return opt.score(c, [ms-10, ms, ms+10])


class History(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.cache = Path(d.name)/'optimized.json'
        m = patch.object(opt,'CACHE',self.cache)
        m.start()
        self.addCleanup(m.stop)

    def test_migration_and_empty_round(self):
        self.cache.write_text(json.dumps({'items':[fixture(1)]}),encoding='utf8')
        original = self.cache.read_bytes()
        past = opt.load_history()
        self.assertEqual(opt.build_batch([],past)[0]['id'],fixture(1)['id'])
        self.assertFalse(opt.save([],past))
        self.assertEqual(original,self.cache.read_bytes())
        opt.save([fixture(1,600)],past)
        self.assertEqual(opt.load_history()[0][1]['wins'],2)

    def test_history_stays_eligible_not_visible_after_failure(self):
        opt.save([fixture(1)])
        for missed in range(1,4):
            opt.save([fixture(2)],opt.load_history())
            self.assertEqual(len(json.loads(self.cache.read_text('utf8'))['items']),1)
            self.assertEqual(len(opt.load_history()),2 if missed<3 else 1)

    def test_limits_rotation_and_no_duplicates(self):
        opt.save([fixture(i) for i in range(1,15)])
        saved=opt.load_history()
        self.assertEqual(len(saved),10)
        self.assertEqual(len(json.loads(self.cache.read_text('utf8'))['items']),2)
        fresh=[dict(type='ss',server=f'8.8.4.{i}',port=443,cipher='aes-256-gcm',password='rotated') for i in range(1,51)]
        batch=opt.build_batch(fresh,saved)
        self.assertEqual(len(batch),24)
        self.assertEqual(len({c['proxy']['server'] for c in batch}),24)
        self.assertTrue(all(c['proxy']['password']=='rotated' for c in batch))
        self.assertEqual([c['id'] for c in batch[:10]],[c['id'] for c,_ in saved])

    def test_each_region_has_two_independent_slots(self):
        rows=[dict(fixture(n, n*100),verified=True,region='US' if n<4 else 'JP') for n in range(1,7)]
        opt.save(rows)
        items=json.loads(self.cache.read_text('utf8'))['items']
        self.assertEqual([r['median'] for r in items],[100,200,400,500])
        past=opt.load_history()
        batch=opt.build_batch([],past,'JP')
        self.assertTrue(batch and all(c['region']=='JP' for c in batch))
        opt.save([dict(fixture(5,90),region='JP',verified=True)],past,[c['id'] for c in batch])
        items=json.loads(self.cache.read_text('utf8'))['items']
        self.assertEqual(sorted(r['median'] for r in items),[90,100,200])

    def test_single_region_budget_and_fast_failure(self):
        from unittest.mock import Mock
        fresh=[dict(name='JP',type='ss',server=f'8.8.4.{i}',port=443,cipher='aes-256-gcm',password='fixture') for i in range(1,20)]
        batch=opt.build_batch(fresh,[],'JP')
        self.assertEqual(len(batch),6)
        proc=Mock();proc.poll.return_value=None
        with patch.object(opt,'github',side_effect=[None,None,480,520]) as call, patch.object(opt.time,'sleep'):
            self.assertIsNone(opt.sample_route(batch[0],1111,proc))
            self.assertEqual(call.call_count,1)
            winner=opt.sample_route(dict(batch[0],historical=True),1111,proc)
            self.assertEqual(winner['successes'],2)
