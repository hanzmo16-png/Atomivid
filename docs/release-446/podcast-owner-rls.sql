-- PROPOSAL ONLY: requires Hans' approval. No grants, writes, ledger changes or policy replacement.
-- The approved operator supplies the canonical INTERNAL_PRODUCTION_OWNER_USER_ID using
-- PGOPTIONS='-c atomicvid.owner_uuid=<verified UUID>'. It is embedded as a SQL literal,
-- never read from a caller-controlled setting when a policy runs.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DO $proposal$
DECLARE
  owner_id uuid;
  tbl text;
  owner_text text := current_setting('atomicvid.owner_uuid', true);
BEGIN
  IF owner_text IS NULL OR owner_text !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Verified canonical owner UUID required';
  END IF;
  owner_id := owner_text::uuid;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = owner_id AND email_confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Canonical owner must exist and be confirmed';
  END IF;
  LOCK TABLE public.podcast_episodes, public.podcast_studio_episodes,
    public.podcast_studio_operations, storage.objects IN SHARE ROW EXCLUSIVE MODE;
  FOREACH tbl IN ARRAY ARRAY['podcast_episodes','podcast_studio_episodes','podcast_studio_operations'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                   WHERE n.nspname='public' AND c.relname=tbl AND c.relrowsecurity) THEN
      RAISE EXCEPTION 'RLS not enabled on %', tbl;
    END IF;
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR SELECT TO public USING (user_id = (select auth.uid()) AND (select auth.uid()) = %L::uuid)',
      tbl || '_platform_owner_only', tbl, owner_id);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                 WHERE n.nspname='storage' AND c.relname='objects' AND c.relrowsecurity) THEN
    RAISE EXCEPTION 'Storage RLS not enabled';
  END IF;
  EXECUTE format($policy$
    CREATE POLICY podcast_assets_platform_owner_only ON storage.objects
    AS RESTRICTIVE FOR SELECT TO public USING (
      NOT (bucket_id = 'podcast-editor' OR
        (bucket_id = 'videos' AND (split_part(name,'/',1) = 'audio-studio'
          OR split_part(name,'/',2) IN ('podcasts','podcast-studio'))))
      OR (select auth.uid()) = %L::uuid
    )$policy$, owner_id);
END
$proposal$;
COMMIT;
