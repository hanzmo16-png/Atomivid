"""Offline pg_dump snapshot/restore gate. Synthetic DB only; never accepts a DSN."""
import argparse, hashlib, json, os, pathlib, shlex, subprocess, tempfile

def main():
    p=argparse.ArgumentParser(); p.add_argument('--pg-bin', required=True); p.add_argument('--pg-share', required=True); p.add_argument('--workspace', required=True); p.add_argument('--output', required=True); a=p.parse_args()
    binaries=pathlib.Path(a.pg_bin).resolve(); checks={}
    def run(name,*args,**kw):
        return subprocess.run([str(binaries/name),*args],check=True,text=True,capture_output=True,**kw).stdout.strip()
    # An isolated directory created here is the only allowed server and restore target.
    with tempfile.TemporaryDirectory(prefix='atomivid-db-fixture-',dir=a.workspace) as temp:
        root=pathlib.Path(temp); data=root/'data'; sock=root/'socket'; sock.mkdir()
        run('initdb','-D',str(data),'-L',a.pg_share,'--auth-local=trust','--auth-host=reject','--no-locale','-E','UTF8')
        run('pg_ctl','-D',str(data),'-l',str(root/'server.log'),'-o',shlex.join(["-k",str(sock),"-h","","-p","55483"]),'-w','start')
        env={k:v for k,v in os.environ.items() if not k.startswith('PG')}; env.update(PGHOST=str(sock),PGPORT='55483',PGUSER=os.environ.get('USER','agent'))
        def sql(db,q): return run('psql','-XAtq','-d',db,'-v','ON_ERROR_STOP=1','-c',q,env=env)
        try:
            run('createdb','synthetic_source',env=env); run('createdb','synthetic_restore',env=env)
            sql('synthetic_source',"CREATE ROLE fixture_reader; CREATE TABLE journal(id integer primary key, amount numeric not null); INSERT INTO journal VALUES(1,10),(2,-3); ALTER TABLE journal ENABLE ROW LEVEL SECURITY; CREATE POLICY owner_read ON journal FOR SELECT TO fixture_reader USING (id=1); GRANT SELECT ON journal TO fixture_reader; CREATE FUNCTION fixture_sum() RETURNS numeric LANGUAGE sql AS 'SELECT sum(amount) FROM journal';")
            session=subprocess.Popen([str(binaries/'psql'),'-XAtq','-d','synthetic_source','-v','ON_ERROR_STOP=1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env)
            try:
                session.stdin.write('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();\n'); session.stdin.flush(); snapshot=session.stdout.readline().strip()
                if not snapshot: raise RuntimeError('NO_SNAPSHOT')
                # Concurrency after snapshot: this row must not enter this backup.
                sql('synthetic_source','INSERT INTO journal VALUES(3,999);')
                archive=root/'fixture.dump'
                run('pg_dump','--format=custom','--snapshot='+snapshot,'--file='+str(archive),'--dbname=synthetic_source',env=env)
                session.stdin.write('COMMIT;\n');session.stdin.close();session.wait(timeout=15)
                if session.returncode: raise RuntimeError('SNAPSHOT_SESSION_FAILED')
            finally:
                if session.poll() is None: session.kill();session.wait()
            run('pg_restore','--exit-on-error','--dbname=synthetic_restore',str(archive),env=env)
            checks['consistent_snapshot_excludes_later_commit']=sql('synthetic_restore','SELECT count(*)||\':\'||sum(amount) FROM journal')=='2:7'
            checks['source_concurrency_preserved']=sql('synthetic_source','SELECT count(*) FROM journal')=='3'
            checks['function_restored']=sql('synthetic_restore','SELECT fixture_sum()')=='7'
            checks['rls_enabled']=sql('synthetic_restore',"SELECT relrowsecurity FROM pg_class WHERE oid='journal'::regclass")=='t'
            checks['policy_and_grant_enforced']=sql('synthetic_restore','SET ROLE fixture_reader; SELECT count(*) FROM journal')=='1'
            checks['policy_definition_restored']=sql('synthetic_restore',"SELECT count(*) FROM pg_policies WHERE tablename='journal' AND policyname='owner_read'")=='1'
            checks['archive_catalog_readable']=bool(run('pg_restore','--list',str(archive),env=env))
            result={'scope':'SYNTHETIC_OFFLINE_POSTGRESQL_ONLY','production_backup':'BLOCKED_NO_DATABASE_CONNECTION','checks':checks,'archive_sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'pg_dump':run('pg_dump','--version'),'pass':sum(checks.values()),'fail':sum(not v for v in checks.values())}
            pathlib.Path(a.output).write_text(json.dumps(result,indent=2)+'\n')
            if not all(checks.values()): raise RuntimeError('RESTORE_VALIDATION_FAILED')
        finally:
            run('pg_ctl','-D',str(data),'-m','fast','-w','stop')
    print(json.dumps(result))
if __name__=='__main__':main()
