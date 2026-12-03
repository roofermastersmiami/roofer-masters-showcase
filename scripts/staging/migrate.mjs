import {spawnSync} from "node:child_process";
import postgres from "postgres";
import {assertStagingApiKeys,validateStagingTarget} from "./guard.mjs";
const {projectRef,databaseUrl}=validateStagingTarget();
assertStagingApiKeys();
const sql=postgres(databaseUrl,{max:1,prepare:false,connect_timeout:10});
try {
 await sql.begin(async tx=>{
  await tx`select pg_advisory_xact_lock(hashtext('roofer-masters-staging-migrations'))`;
  await tx`create schema if not exists staging_guard`;
  await tx`create table if not exists staging_guard.environment_marker(singleton boolean primary key default true check(singleton),project_ref text not null,environment_name text not null check(environment_name='staging'),created_at timestamptz not null default now())`;
  const rows=await tx`select project_ref,environment_name from staging_guard.environment_marker`;
  if(rows.length&&(rows.length!==1||rows[0].project_ref!==projectRef||rows[0].environment_name!=="staging")) throw new Error("Staging marker mismatch; refusing to migrate this database.");
  if(!rows.length) await tx`insert into staging_guard.environment_marker(singleton,project_ref,environment_name) values(true,${projectRef},'staging')`;
 });
} finally {await sql.end({timeout:5})}
const command=process.platform==="win32"?"npx.cmd":"npx";
const result=spawnSync(command,["drizzle-kit","migrate","--config=drizzle.staging.config.ts"],{stdio:"inherit",env:{...process.env,LOVABLE_DB_MIGRATION_URL:databaseUrl}});
if(result.error) throw result.error;
if(result.status!==0) process.exit(result.status??1);