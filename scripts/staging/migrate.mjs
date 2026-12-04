import {spawnSync} from "node:child_process";
import {mkdtemp,readFile,writeFile,copyFile,mkdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {resolve,join} from "node:path";
import postgres from "postgres";
import {assertStagingApiKeys,validateStagingTarget} from "./guard.mjs";
import {bootstrapStagingCompany} from "./bootstrap.mjs";

const {projectRef,databaseUrl}=validateStagingTarget();
assertStagingApiKeys();

const sql=postgres(databaseUrl,{max:1,prepare:false,connect_timeout:10});
const lockName="roofer-masters-staging-migrations";
let lockAcquired=false;

function runDrizzle(configPath) {
  const command=process.platform==="win32"?"npx.cmd":"npx";
  const result=spawnSync(command,["drizzle-kit","migrate",`--config=${configPath}`],{
    stdio:"inherit",
    env:{...process.env,LOVABLE_DB_MIGRATION_URL:databaseUrl},
  });
  if(result.error) throw result.error;
  if(result.status!==0) throw new Error(`Drizzle staging migration exited with status ${result.status??"unknown"}.`);
}

async function runPrerequisitePhase() {
  // Migration 0042 intentionally refuses to guess legacy company ownership.
  // Apply through 0041 first, seed one real staging Auth owner/company, then
  // resume the original journal so production migration SQL remains unchanged.
  const repoRoot=process.cwd();
  const sourceDir=resolve(repoRoot,"drizzle/migrations");
  const journal=JSON.parse(await readFile(join(sourceDir,"meta/_journal.json"),"utf8"));
  const entries=journal.entries.filter(entry=>entry.idx<=41);
  if(entries.length!==42||entries.at(-1)?.tag!=="0041_company_permit_qualifier_settings") {
    throw new Error("Staging bootstrap migration boundary is unexpected; refusing partial replay.");
  }

  const tempRoot=await mkdtemp(join(tmpdir(),"roofer-staging-phase-"));
  const phaseDir=join(tempRoot,"migrations");
  await mkdir(join(phaseDir,"meta"),{recursive:true});
  for(const entry of entries) {
    await copyFile(join(sourceDir,`${entry.tag}.sql`),join(phaseDir,`${entry.tag}.sql`));
  }
  await writeFile(join(phaseDir,"meta/_journal.json"),JSON.stringify({...journal,entries},null,2));
  const configFile=join(repoRoot,`.drizzle-staging-phase-${process.pid}.config.ts`);
  const configSource=`import {defineConfig} from "drizzle-kit";
export default defineConfig({
 dialect:"postgresql",
 schema:${JSON.stringify(resolve(repoRoot,"drizzle/schema.ts"))},
 out:${JSON.stringify(phaseDir)},
 migrations:{schema:"drizzle",table:"__drizzle_migrations_staging"},
 dbCredentials:{url:process.env.SUPABASE_STAGING_DATABASE_URL},
});
`;
  try {
    await writeFile(configFile,configSource,{flag:"wx"});
    runDrizzle(configFile);
  } finally {
    await rm(configFile,{force:true});
    await rm(tempRoot,{recursive:true,force:true});
  }
}

try {
  // Hold a session-level advisory lock for the complete phased replay.
  await sql`select pg_advisory_lock(hashtext(${lockName}))`;
  lockAcquired=true;

  await sql.begin(async tx=>{
    await tx`create schema if not exists staging_guard`;
    await tx`create table if not exists staging_guard.environment_marker(
      singleton boolean primary key default true check(singleton),
      project_ref text not null,
      environment_name text not null check(environment_name='staging'),
      created_at timestamptz not null default now()
    )`;
    const rows=await tx`select project_ref,environment_name from staging_guard.environment_marker`;
    if(rows.length&&(rows.length!==1||rows[0].project_ref!==projectRef||rows[0].environment_name!=="staging")) {
      throw new Error("Staging marker mismatch; refusing to migrate this database.");
    }
    if(!rows.length) {
      await tx`insert into staging_guard.environment_marker(singleton,project_ref,environment_name)
        values(true,${projectRef},'staging')`;
    }
  });

  await runPrerequisitePhase();
  await bootstrapStagingCompany({
    sql,
    projectRef,
    serviceRoleKey:process.env.SUPABASE_STAGING_SERVICE_ROLE_KEY,
  });
  // Re-run against the full, unchanged journal. Drizzle's same staging ledger
  // skips completed prerequisite migrations and applies 0042 onward.
  runDrizzle("drizzle.staging.config.ts");
} finally {
  if(lockAcquired) {
    try { await sql`select pg_advisory_unlock(hashtext(${lockName}))`; }
    finally { await sql.end({timeout:5}); }
  } else {
    await sql.end({timeout:5});
  }
}
