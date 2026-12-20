import importlib.util
import json
import subprocess
import unittest
from pathlib import Path
s = importlib.util.spec_from_file_location('guard', 'scripts/guards/podcast-scope.py')
g = importlib.util.module_from_spec(s)
s.loader.exec_module(g)
m = json.loads(Path('scripts/guards/podcast-owner-scope.json').read_text())
class ScopeTests(unittest.TestCase):
    def test_exact_reviewed_owner_changes(self):
        for path in m['files']:
            before = subprocess.check_output(['git', 'show', m['base'] + ':' + path])
            after = Path(path).read_bytes()
            self.assertTrue(g.validate_change(path, before, after, m), path)
            self.assertFalse(g.validate_change(path, before, after+b'\n// bypass', m), path)
            self.assertFalse(g.validate_change(path, before+b'\n', after, m), path)
            self.assertFalse(g.validate_change(path, before, None, m), path)
    def test_new_premium_and_sql_refused(self):
        for path in ['src/lib/podcast/paid.ts','src/components/podcast/new.tsx','src/app/api/podcast/unsafe/route.ts','supabase/migrations/new.sql']:
            self.assertFalse(g.validate_change(path, None, b'anything', m), path)
    def test_unrelated_and_preexisting_audio_contract(self):
        self.assertTrue(g.validate_change('src/lib/video/x.ts', None, b'x', m))
        for path in g.AUDIO_SQL:
            self.assertTrue(g.validate_change(path,None,b'x',m))
unittest.main()
