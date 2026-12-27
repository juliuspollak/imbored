import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENGAGEMENT_SWEEP_RPCS, runPushSweeps } from "../../supabase/functions/send-push-notifications/workerCore.ts";

const migration=readFileSync(new URL("../../supabase/migrations/202608301200_circle_challenge_lifecycle_notifications.sql",import.meta.url),"utf8");
const handler=readFileSync(new URL("../../supabase/functions/send-push-notifications/handler.ts",import.meta.url),"utf8");
const nativeNotifications=readFileSync(new URL("./nativeNotifications.js",import.meta.url),"utf8");
const drift=readFileSync(new URL("../../scripts/check-schema-migration-drift.cjs",import.meta.url),"utf8");
const profile=readFileSync(new URL("../ProfileSetup.jsx",import.meta.url),"utf8");
const saveStats=readFileSync(new URL("./saveStats.js",import.meta.url),"utf8");

function block(source,startPattern,endPattern="end \\$\\$;") {
  return [...source.matchAll(new RegExp(startPattern+"[\\s\\S]*?"+endPattern,"g"))].map((match)=>match[0]).join("\n");
}

const serviceSweep=block(migration,"create or replace function public\\.finalize_circle_challenges_for_service\\(\\)");
const memberSweep=block(migration,"create or replace function public\\.finalize_due_circle_challenges\\(\\)");
const resultPush=block(migration,"create or replace function public\\.notify_circle_challenge_result\\(target_challenge_id bigint\\)");
const leaderTrigger=block(migration,"create or replace function public\\.notify_circle_challenge_leader_change\\(\\)");
const finalizeWrapper=block(migration,"create or replace function public\\.finalize_circle_challenge\\(target_challenge_id bigint\\)");
const backfill=migration.slice(migration.indexOf("do $$\ndeclare\n  item record;\nbegin\n  for item in\n    select distinct challenge.id")) ?? "";

test("the push worker runs the finalization sweep before claiming deliveries",()=>{
  assert.deepEqual([...ENGAGEMENT_SWEEP_RPCS],["finalize_circle_challenges_for_service"]);
  assert.match(handler,/const sweeps=wakeMode\?/);
  assert.match(handler,/await runPushSweeps\(\(name\)=>supabase\.rpc\(name\)\)/);
  assert.ok(handler.indexOf("await runPushSweeps")<handler.indexOf('supabase.rpc("get_push_worker_health")'),"the sweep must finish before the health snapshot");
  assert.match(handler,/sweeps:sweeps\.results,sweep_errors:sweeps\.errors\.length/);
});

test("an immediate wake never mutates Circle state",()=>{
  assert.match(handler,/wakeMode\?\{ results:\{\} as Record<string,number>,errors:\[\] as string\[\] \}:await runPushSweeps/);
});

test("the sweep isolates failures and reads scalar, row and array results",async()=>{
  const calls=[];
  const partial=await runPushSweeps(async (name)=>{
    calls.push(name);
    if(name==="explodes") throw new Error("boom");
    return { data:3,error:null };
  },["explodes","finalize_circle_challenges_for_service"]);
  assert.deepEqual(calls,["explodes","finalize_circle_challenges_for_service"]);
  assert.deepEqual(partial.errors,["explodes"]);
  assert.equal(partial.results.explodes,undefined);
  assert.equal(partial.results.finalize_circle_challenges_for_service,3);

  const shapes=await runPushSweeps(async (name)=>{
    if(name==="row") return { data:{ row:5 },error:null };
    if(name==="rows") return { data:[{ rows:7 }],error:null };
    return { data:null,error:{ code:"42883" } };
  },["row","rows","nothing"]);
  assert.deepEqual(shapes.results,{ row:5,rows:7 });
  assert.deepEqual(shapes.errors,["nothing"]);
});

test("a missing or failing sweep RPC never aborts push delivery",async()=>{
  const original=console.error;
  const logged=[];
  console.error=(...args)=>logged.push(args.join(" "));
  try {
    const result=await runPushSweeps(async ()=>({ data:null,error:{ code:"PGRST202" } }));
    assert.deepEqual(result.errors,["finalize_circle_challenges_for_service"]);
    assert.match(logged.join("\n"),/push_sweep_error/);
  } finally {
    console.error=original;
  }
});

test("finalization is available to the scheduled worker without a signed-in member",()=>{
  assert.ok(serviceSweep.length,"service sweep function is missing from the migration");
  assert.doesNotMatch(serviceSweep,/auth\.uid\(\)/);
  assert.doesNotMatch(serviceSweep,/is_approved_user/);
  assert.match(serviceSweep,/circle_challenges_due_for_finalization\(null\)/);
  assert.match(migration,/grant execute on function public\.finalize_circle_challenges_for_service\(\) to service_role/);
  assert.match(migration,/revoke all on function public\.finalize_circle_challenges_for_service\(\) from public,anon,authenticated/);
});

test("one unclosable occurrence cannot abort either sweep",()=>{
  for (const sweep of [serviceSweep,memberSweep]) {
    assert.match(sweep,/exception when others then/);
    assert.match(sweep,/raise warning 'circle finalization (sweep )?skipped challenge %: %'/);
    assert.ok(sweep.indexOf("begin\n      perform public.finalize_circle_challenge")<sweep.indexOf("exception when others then"),"each occurrence runs inside its own exception block");
  }
});

test("the member path keeps its approval gate and my-Circles scope",()=>{
  assert.match(memberSweep,/if not public\.is_approved_user\(auth\.uid\(\)\) then return 0; end if;/);
  assert.match(memberSweep,/select public\.circle_challenges_due_for_finalization\(auth\.uid\(\)\) as challenge_id/);
});

test("one weekly result push per member, deduped by occurrence and recipient",()=>{
  assert.match(resultPush,/'circle_result:'\|\|challenge\.id\|\|':'/);
  assert.match(resultPush,/'🏆 You won'/);
  assert.match(resultPush,/coalesce\(winner_name,'A circlemate'\)\|\|' won '\|\|challenge\.title/);
  assert.match(resultPush,/coalesce\(preference\.circle_challenges_enabled,true\) as enabled/);
  assert.match(resultPush,/from public\.circle_challenge_reward_awards award/);
});

test("the result push fires only on the open to closed transition of a finalized week",()=>{
  assert.match(finalizeWrapper,/select \(challenge\.closed_at is not null\)/);
  assert.match(finalizeWrapper,/if coalesce\(was_closed,false\)=false and winner is not null/);
  assert.match(finalizeWrapper,/perform public\.notify_circle_challenge_result\(target_challenge_id\)/);
});

test("closing a week never depends on the push outbox",()=>{
  const notifyAt=finalizeWrapper.indexOf("perform public.notify_circle_challenge_result");
  const guardAt=finalizeWrapper.indexOf("begin\n      perform public.notify_circle_challenge_result");
  assert.ok(guardAt>0 && guardAt<notifyAt,"the announcement runs inside its own exception block");
  assert.match(finalizeWrapper.slice(notifyAt),/exception when others then\s+raise warning 'circle result notification skipped: %'/);
  // The prize is awarded before the announcement, so a warning cannot undo it.
  assert.ok(finalizeWrapper.indexOf("winner:=public.finalize_circle_challenge_after_grace")<notifyAt);
});

test("a re-run or a racing member call announces a week exactly once",()=>{
  // The mature finalizer returns early for an already closed occurrence and the
  // outbox is keyed per occurrence and recipient, so both paths converge.
  assert.ok(finalizeWrapper.length>0);
  const outbox=readFileSync(new URL("../../supabase/migrations/202608271200_server_push_notification_outbox.sql",import.meta.url),"utf8");
  assert.match(resultPush,/if challenge\.id is null or challenge\.closed_at is null then return 0; end if;/);
  assert.match(outbox,/event_key text not null unique/);
  assert.match(outbox,/on conflict\(event_key\) do nothing returning id into inserted_id/);
});

test("the one-time backfill closes overdue weeks without replaying their pushes",()=>{
  assert.ok(backfill.length,"the backfill block is missing from the migration");
  assert.match(backfill,/and round_item\.challenge_date>=current_date-7/);
  assert.match(backfill,/perform public\.finalize_circle_challenge_after_grace\(item\.id\)/);
  assert.doesNotMatch(backfill,/perform public\.finalize_circle_challenge\(/,"the notifying wrapper must not run for history");
});

test("leader changes lock the occurrence before ranking, so simultaneous results serialise",()=>{
  assert.match(migration,/create table if not exists public\.circle_challenge_leader_watch/);
  assert.match(migration,/create trigger game_stats_notify_circle_leader_change after insert on public\.game_stats/);
  const lockAt=leaderTrigger.indexOf("insert into public.circle_challenge_leader_watch(challenge_id)\n  values(challenge.id)\n  on conflict(challenge_id) do nothing;");
  const forUpdateAt=leaderTrigger.indexOf("for update;");
  const firstTotalsAt=leaderTrigger.indexOf("from public.circle_challenge_member_totals(challenge.id) totals");
  assert.ok(lockAt>0,"the watch row is created up front so the lock always exists");
  assert.ok(lockAt<forUpdateAt && forUpdateAt<firstTotalsAt,"the row lock is taken before any total is read");
  assert.doesNotMatch(leaderTrigger,/if not found then/,"a missing row can no longer skip the lock");
});

test("leader changes never roll back the finished game",()=>{
  const guardAt=leaderTrigger.indexOf("-- Everything from here on is best-effort");
  assert.ok(guardAt>0);
  // The lock acquisition is inside the guard too: a failure there once aborted
  // the player's own game_stats insert.
  assert.ok(guardAt<leaderTrigger.indexOf("insert into public.circle_challenge_leader_watch(challenge_id)"));
  assert.ok(guardAt<leaderTrigger.indexOf("from public.circle_challenge_member_totals(challenge.id) totals"));
  assert.match(leaderTrigger.slice(guardAt),/exception when others then\s+-- Never let a ranking or outbox failure roll back the player's finished game\.\s+raise warning 'circle leader change skipped: %'/);
});

test("leader changes notify the rest of the Circle at most once per leader per day",()=>{
  assert.match(leaderTrigger,/'circle_leader:'\|\|challenge\.id\|\|':'/);
  assert.match(leaderTrigger,/and membership\.user_id<>new_leader/);
  assert.match(leaderTrigger,/and membership\.user_id<>new\.user_id/);
  assert.match(leaderTrigger,/coalesce\(preference\.competition_updates_enabled,true\) as enabled/);
  assert.match(leaderTrigger,/public\.circle_today\(challenge\.circle_id\)/);
  assert.match(leaderTrigger,/if not member\.enabled then continue; end if;/);
});

test("the scheduled occurrence trigger gives circle_challenges_enabled a producer",()=>{
  assert.match(migration,/create trigger circle_weekly_challenges_notify_scheduled after insert on public\.circle_weekly_challenges/);
  assert.match(migration,/'circle_scheduled:'\|\|new\.id\|\|':'/);
  assert.match(migration,/or new\.week_start>public\.circle_week_start\(new\.circle_id\)\+7 then/);
  assert.match(migration,/coalesce\(preference\.circle_challenges_enabled,true\) as enabled/);
});

test("every announcement keeps the player write safe",()=>{
  assert.match(migration,/raise warning 'circle leader notification skipped: %'/);
  assert.match(migration,/raise warning 'circle result notification skipped: %'/);
  assert.match(migration,/raise warning 'circle schedule notification skipped: %'/);
  assert.match(migration,/raise warning 'circle leader change skipped: %'/);
});

test("new lifecycle functions stay covered by the schema/migration drift check",()=>{
  for(const name of ["circle_challenges_due_for_finalization","finalize_circle_challenges_for_service","finalize_due_circle_challenges","notify_circle_challenge_result","finalize_circle_challenge","notify_circle_challenge_leader_change","notify_circle_challenge_scheduled"]) {
    assert.ok(drift.includes(`"${name}"`),`${name} is missing from the drift check list`);
  }
});

test("the native scheduler reads playability from the backend, never from the device clock",()=>{
  assert.match(nativeNotifications,/get_my_circle_challenge_round_states/);
  assert.match(nativeNotifications,/get_my_grace_circle_challenges/);
  assert.match(nativeNotifications,/select\("timezone"\)\.eq\("id", userId\)/);
  assert.match(nativeNotifications,/from\("game_config"\)\.select\("game_id,available,challenge_enabled,sort_order"\)/);
  assert.ok(nativeNotifications.indexOf("get_my_circle_challenge_round_states")<nativeNotifications.indexOf("planDailyReminders({"),"round states load before planning");
  assert.match(nativeNotifications,/return error \? \[\] : \(rounds \|\| \[\]\)\.map/,"a round whose state cannot be read is never guessed at");
  assert.doesNotMatch(nativeNotifications,/still ranked until midnight/);
  assert.doesNotMatch(nativeNotifications,/Ranked play closes at midnight/);
  assert.match(nativeNotifications,/extra:\{ kind:LOCAL_REMINDER_KIND, \.\.\.item\.extra \}/);
});

test("a completed personal game suppresses its reminder too",()=>{
  assert.match(saveStats,/if \(data\.challenge_date\) \{/);
  assert.match(saveStats,/void cancelDailyReminderForDate\(data\.challenge_date\)/);
  assert.match(saveStats,/window\.dispatchEvent\(new CustomEvent\("imbored:challenge-completed"\)\)/);
  assert.match(nativeNotifications,/item\.extra\?\.kind === LOCAL_REMINDER_KIND && String\(item\.extra\?\.challengeDate\) === String\(dateString\)/);
});

test("reminders keep using the existing preference and stay silent until the player opts in",()=>{
  assert.match(nativeNotifications,/daily_reminder_period:"off"/);
  assert.match(nativeNotifications,/preferences\?\.daily_reminder_period === "off"/);
  // The only write to notification_preferences is the explicit save action; a
  // refresh or a sync never creates one or flips a default on.
  const writes=nativeNotifications.match(/from\("notification_preferences"\)\.upsert/g)||[];
  assert.equal(writes.length,1);
  assert.ok(nativeNotifications.indexOf('from("notification_preferences").upsert')>nativeNotifications.indexOf("async function saveNotificationPreferences"));
  assert.match(nativeNotifications,/if \(permission\.display !== "granted"\) return;/);
});

test("preference copy matches the producers that now exist",()=>{
  assert.match(profile,/label="Circle challenges" description="New challenges, weekly results and reminders"/);
  assert.match(profile,/label="Score & competition updates" description="When someone takes the lead in your Circle challenge"/);
  assert.match(profile,/circle_challenges_enabled:value/);
  assert.match(profile,/competition_updates_enabled:value/);
});


