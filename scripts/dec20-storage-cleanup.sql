-- Dec 20 finishing pass: remove the now-empty cutover-tmp bucket and its
-- anon-read policy (object already deleted via the dashboard Storage UI;
-- direct object deletion from SQL is blocked by storage.protect_delete).
delete from storage.buckets where id = 'cutover-tmp';
drop policy if exists "cutover-tmp anon read" on storage.objects;

select 'BUCKET', id, public from storage.buckets order by id;
select 'POLICY', policyname, cmd from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
   and policyname like 'cutover%';
select 'COUNT', bucket_id, count(*) from storage.objects
 group by bucket_id order by bucket_id;
