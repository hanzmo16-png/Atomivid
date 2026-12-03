-- Privilegios efectivos por relación (nombres y roles, sin datos). Una ACL nula equivale a acldefault: el propietario
-- con todo y nadie más. Producción puede tener esa misma ACL escrita tras un REVOKE y la copia nula.
select n.nspname||'.'||c.relname||' '||coalesce(array_to_string(array(
         select a.grantee::regrole::text||':'||a.privilege_type
         from aclexplode(coalesce(c.relacl, acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char", c.relowner))) a
         order by 1), ','), '-')
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in (__SCHEMAS__) and c.relkind in ('r','p','v','m','S','f')
order by 1;
