-- Dec 20 finishing pass: drop the cutover-tmp anon-read policy.
-- (The empty cutover-tmp bucket row itself can only be removed through
-- the Storage API/dashboard; its object was already deleted via the UI.)
drop policy if exists "cutover-tmp anon read" on storage.objects;

select 'POLICY', policyname, cmd from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
   and policyname like 'cutover%';
select 'BUCKET', id from storage.buckets order by id;
select 'COUNT', bucket_id, count(*) from storage.objects
 group by bucket_id order by bucket_id;
