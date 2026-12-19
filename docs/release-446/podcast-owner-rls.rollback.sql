-- Requires approval: restores PREVIOUS visibility, including users' own historic podcast rows.
-- Old permissive policies, grants, all rows, objects and financial triggers are left intact.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DROP POLICY podcast_episodes_platform_owner_only ON public.podcast_episodes;
DROP POLICY podcast_studio_episodes_platform_owner_only ON public.podcast_studio_episodes;
DROP POLICY podcast_studio_operations_platform_owner_only ON public.podcast_studio_operations;
DROP POLICY podcast_assets_platform_owner_only ON storage.objects;
COMMIT;
