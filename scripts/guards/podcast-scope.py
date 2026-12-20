"""Fail closed: frozen Podcast/Premium/SQL, except exact reviewed owner-only blobs."""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

PROTECTED = ('src/lib/podcast/', 'src/app/dashboard/podcast/', 'src/app/api/podcast/', 'src/components/podcast/', 'supabase/')
AUDIO_SQL = {'supabase/migrations/20261127050646_audio_supply_authorization_contract.sql', 'supabase/proposals/20261127050646_audio_supply_authorization_contract.rollback.sql'}

def validate_change(path, before, after, manifest):
    if not path.startswith(PROTECTED) or path in AUDIO_SQL:
        return True
    entry = manifest['files'].get(path)
    return bool(entry and before is not None and after is not None
                and hashlib.sha256(before).hexdigest() == entry['before']
                and hashlib.sha256(after).hexdigest() == entry['after'])

def main():
    base = sys.argv[1]
    manifest = json.loads(Path('scripts/guards/podcast-owner-scope.json').read_text())
    ancestor = subprocess.check_output(['git', 'merge-base', base, 'HEAD'], text=True).strip()
    paths = subprocess.check_output(['git', 'diff', '--name-only', '-z', ancestor, 'HEAD']).split(b'\0')
    rejected = []
    for raw in filter(None, paths):
        path = raw.decode()
        def blob(ref):
            p = subprocess.run(['git', 'show', ref + ':' + path], capture_output=True)
            return p.stdout if p.returncode == 0 else None
        if not validate_change(path, blob(ancestor), blob('HEAD'), manifest):
            rejected.append(path)
    for path in rejected:
        print('::error::Cambio Podcast/Premium/SQL fuera del contrato exacto: ' + path)
    if rejected:
        return 1
    print('PASS: scope exacto propietario; finanzas/Premium/SQL congelados fuera de excepciones revisadas')
    return 0

if __name__ == '__main__':
    sys.exit(main())
