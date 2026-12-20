-- Dec 20 finishing pass: finalize storage cutover.
-- 1) Drop the temporary upload policy (upload already verified client-side).
drop policy if exists "cutover-upload anon insert" on storage.objects;

-- 2) Verification: per-bucket object counts on the target.
select 'COUNT', bucket_id, count(*) from storage.objects
 group by bucket_id order by bucket_id;
select 'TOTAL', count(*) from storage.objects;

-- 3) Item 6 cleanup: remove the one-off cutover-tmp bucket, its object
--    metadata row and its anon-read policy.
delete from storage.objects where bucket_id = 'cutover-tmp';
delete from storage.buckets where id = 'cutover-tmp';
drop policy if exists "cutover-tmp anon read" on storage.objects;

-- 4) Final state print.
select 'BUCKET', id, public from storage.buckets order by id;
select 'POLICY', policyname, cmd from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
   and policyname like 'cutover%';
select 'COUNT-AFTER', bucket_id, count(*) from storage.objects
 group by bucket_id order by bucket_id;
