-- Dec 20 finishing pass: storage inventory of Fredy's Supabase.
-- 1) buckets
select 'BUCKET', id, name, public from storage.buckets order by name;
-- 2) object counts per bucket
select 'COUNT', bucket_id, count(*) from storage.objects group by bucket_id order by bucket_id;
-- 3) full object path list (the expected inventory for the binary move)
select 'OBJECT', bucket_id, name from storage.objects order by bucket_id, name;
-- 4) policies on storage.objects (for the cutover-tmp cleanup)
select 'POLICY', policyname, cmd, roles from pg_policies where schemaname = 'storage' and tablename = 'objects' order by policyname;

-- re-run marker 2026-12-20 finalize check
