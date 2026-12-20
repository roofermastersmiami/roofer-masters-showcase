-- Dec 20 finishing pass: prepare target storage for the binary upload.
-- 1) Create the three buckets that exist in the source but not the target
--    (roofing-proposals was UI-created in the source; no migration makes it).
insert into storage.buckets (id, name, public)
values ('roofing-proposals', 'roofing-proposals', false),
       ('database_export_28_11_26', 'database_export_28_11_26', false),
       ('database_export_29_11_26', 'database_export_29_11_26', false)
on conflict (id) do nothing;

-- 2) Temporary anon INSERT policy so the one-off upload (publishable key,
--    anon role) can write the 105 cutover objects. Dropped by the finalize
--    step immediately after the upload verifies. Insert-only: no reads.
drop policy if exists "cutover-upload anon insert" on storage.objects;
create policy "cutover-upload anon insert" on storage.objects
  for insert to anon
  with check (bucket_id in ('roof-job-photos', 'roofing-proposals',
                            'crm-company-branding',
                            'database_export_28_11_26',
                            'database_export_29_11_26'));

select 'BUCKET', id, public from storage.buckets order by id;
select 'POLICY', policyname, cmd from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
   and policyname like 'cutover%';
