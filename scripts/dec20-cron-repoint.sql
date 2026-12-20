-- Dec 20 cutover finishing pass: repoint the 3 pg_cron jobs from the
-- workers.dev origin to https://app.roofermasterscrm.com.
-- Uses cron.alter_job with literal command strings: the bodies are the
-- bootstrap template (scripts/bootstrap-staging-db.mjs) verbatim, with
-- only the origin swapped. No replace()-built strings.
select cron.alter_job(job_id := 1, command := $$
  SELECT net.http_post(
    url := 'https://app.roofermasterscrm.com/api/roof-finisher',
    headers := jsonb_build_object('x-finisher-secret',
      (SELECT secret::text FROM public.roof_finisher_settings
       WHERE id = 'default')),
    timeout_milliseconds := 120000
  )
  WHERE public.roof_finisher_work_pending();
$$);

select cron.alter_job(job_id := 2, command := $$
  SELECT net.http_post(
    url := 'https://app.roofermasterscrm.com/api/invoice-email',
    headers := jsonb_build_object('x-finisher-secret',
      (SELECT secret::text FROM public.roof_finisher_settings
       WHERE id = 'default')),
    timeout_milliseconds := 120000
  )
  WHERE public.invoice_email_work_pending();
$$);

select cron.alter_job(job_id := 3, command := $$
  SELECT net.http_post(
    url := 'https://app.roofermasterscrm.com/api/data-export',
    headers := jsonb_build_object('x-export-secret',
      (SELECT secret::text FROM public.crm_export_settings
       WHERE id = 'default')),
    timeout_milliseconds := 120000
  )
  WHERE public.crm_data_export_work_pending();
$$);
