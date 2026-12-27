import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENGAGEMENT_SWEEP_RPCS, runPushSweeps } from "../../supabase/functions/send-push-notifications/workerCore.ts";
import { CATCHUP_REMINDER_ID_OFFSET, buildCatchupReminderCandidates, catchupReminderIdForDate, planDailyReminders, reminderIdForDate } from "./notificationSchedule.js";

const migration=readFileSync(new URL("../../supabase/migrations/202608301200_circle_challenge_lifecycle_notifications.sql",import.meta.url),"utf8");
const handler=readFileSync(new URL("../../supabase/functions/send-push-notifications/handler.ts",import.meta.url),"utf8");
const nativeNotifications=readFileSync(new URL("./nativeNotifications.js",import.meta.url),"utf8");
const drift=readFileSync(new URL("../../scripts/check-schema-migration-drift.cjs",import.meta.url),"utf8");
const profile=readFileSync(new URL("../ProfileSetup.jsx",import.meta.url),"utf8");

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

test("finalization is available to the scheduled worker without a signed-in member",()=>{
  const service=[...migration.matchAll(/create or replace function public\.finalize_circle_challenges_for_service\(\)[\s\S]*?end \$\$;/g)].map((match)=>match[0]).join("\n");
  assert.ok(service.length,"service sweep function is missing from the migration");
  assert.doesNotMatch(service,/auth\.uid\(\)/);
  assert.doesNotMatch(service,/is_approved_user/);
  assert.match(service,/circle_challenges_due_for_finalization\(null\)/);
  assert.match(migration,/grant execute on function public\.finalize_circle_challenges_for_service\(\) to service_role/);
  assert.match(migration,/revoke all on function public\.finalize_circle_challenges_for_service\(\) from public,anon,authenticated/);
});

test("the member path keeps its approval gate and my-Circles scope",()=>{
  assert.match(migration,/if not public\.is_approved_user\(auth\.uid\(\)\) then return 0; end if;/);
  assert.match(migration,/select public\.circle_challenges_due_for_finalization\(auth\.uid\(\)\) as challenge_id/);
});

test("one weekly result push per member, deduped by occurrence and recipient",()=>{
  assert.match(migration,/'circle_result:'\|\|challenge\.id\|\|':'\|\|member\.user_id/);
  assert.match(migration,/'🏆 You won'/);
  assert.match(migration,/coalesce\(winner_name,'A circlemate'\)\|\|' won '\|\|challenge\.title/);
  assert.match(migration,/coalesce\(preference\.circle_challenges_enabled,true\) as enabled/);
  assert.match(migration,/from public\.circle_challenge_reward_awards award/);
});

test("the result push fires only on the open to closed transition of a finalized week",()=>{
  const wrapper=[...migration.matchAll(/create or replace function public\.finalize_circle_challenge\(target_challenge_id bigint\)[\s\S]*?end \$\$;/g)].map((match)=>match[0]).join("\n");
  assert.match(wrapper,/select \(challenge\.closed_at is not null\)/);
  assert.match(wrapper,/if coalesce\(was_closed,false\)=false and winner is not null/);
  assert.match(wrapper,/perform public\.notify_circle_challenge_result\(target_challenge_id\)/);
});

test("leader changes notify the rest of the Circle at most once per leader per day",()=>{
  assert.match(migration,/create table if not exists public\.circle_challenge_leader_watch/);
  assert.match(migration,/create trigger game_stats_notify_circle_leader_change after insert on public\.game_stats/);
  assert.match(migration,/'circle_leader:'\|\|challenge\.id\|\|':'\|\|new_leader\|\|':'\|\|public\.circle_today\(challenge\.circle_id\)\|\|':'\|\|member\.user_id/);
  assert.match(migration,/and membership\.user_id<>new_leader/);
  assert.match(migration,/and membership\.user_id<>new\.user_id/);
  assert.match(migration,/coalesce\(preference\.competition_updates_enabled,true\) as enabled/);
  assert.match(migration,/from public\.circle_challenge_member_totals\(challenge\.id\) totals/);
});

test("the scheduled occurrence trigger gives circle_challenges_enabled a producer",()=>{
  assert.match(migration,/create trigger circle_weekly_challenges_notify_scheduled after insert on public\.circle_weekly_challenges/);
  assert.match(migration,/'circle_scheduled:'\|\|new\.id\|\|':'\|\|member\.user_id/);
  assert.match(migration,/or new\.week_start>public\.circle_week_start\(new\.circle_id\)\+7 then/);
  assert.match(migration,/coalesce\(preference\.circle_challenges_enabled,true\) as enabled/);
});

test("every announcement keeps the player write safe",()=>{
  assert.match(migration,/raise warning 'circle leader notification skipped: %'/);
  assert.match(migration,/raise warning 'circle result notification skipped: %'/);
  assert.match(migration,/raise warning 'circle schedule notification skipped: %'/);
});

test("the backfill is bounded to the last week of history",()=>{
  assert.match(migration,/and round_item\.challenge_date>=current_date-7/);
  assert.match(migration,/perform public\.finalize_circle_challenge\(item\.id\)/);
});

test("new lifecycle functions stay covered by the schema/migration drift check",()=>{
  for(const name of ["circle_challenges_due_for_finalization","finalize_circle_challenges_for_service","finalize_due_circle_challenges","notify_circle_challenge_result","finalize_circle_challenge","notify_circle_challenge_leader_change","notify_circle_challenge_scheduled"]) {
    assert.ok(drift.includes(`"${name}"`),`${name} is missing from the drift check list`);
  }
});

    const result=await runPushSweeps(async ()=>({ data:null,error:{ code:"PGRST202" } }));
    assert.deepEqual(result.errors,["finalize_circle_challenges_for_service"]);
    assert.match(logged.join("\n"),/push_sweep_error/);
  } finally {
    console.error=original;
  }
});


test("a missed round from yesterday is caught up in today's wall-clock slot",()=>{
  const now=new Date(2026,7,23,8);
  const catchups=buildCatchupReminderCandidates({
    period:"morning",
    now,
    rounds:[
      { challenge_id:2, challenge_date:"2026-08-22", game:"hive" },
      { challenge_id:1, challenge_date:"2026-08-22", game:"zoom" },
      { challenge_id:3, challenge_date:"2026-08-24", game:"gridly" },
    ],
  });
  assert.equal(catchups.length,1);
  assert.equal(catchups[0].date,"2026-08-22");
  assert.equal(catchups[0].round.challenge_id,1);
  assert.equal(catchups[0].missedCount,2);
  assert.deepEqual([catchups[0].at.getDate(),catchups[0].at.getHours()],[23,9]);
  assert.equal(catchups[0].id,catchupReminderIdForDate("2026-08-22"));
  assert.equal(catchups[0].id,reminderIdForDate("2026-08-22")+CATCHUP_REMINDER_ID_OFFSET);
  assert.notEqual(catchups[0].id,reminderIdForDate("2026-08-22"));
});

test("a catch-up is dropped once played, when the slot has passed, and when reminders are off",()=>{
  const rounds=[{ challenge_id:7, challenge_date:"2026-08-22", game:"hive" }];
  const base={ rounds, now:new Date(2026,7,23,8), period:"morning" };
  assert.equal(buildCatchupReminderCandidates({ ...base, completed:[{ circle_challenge_id:7, challenge_date:"2026-08-22" }] }).length,0);
  assert.equal(buildCatchupReminderCandidates({ ...base, now:new Date(2026,7,23,10) }).length,0);
  assert.equal(buildCatchupReminderCandidates({ ...base, period:"off" }).length,0);
  assert.equal(buildCatchupReminderCandidates({ ...base, rounds:[{ challenge_id:7, challenge_date:"2026-08-19", game:"hive" }] }).length,0);
});

test("a catch-up never duplicates today's routine reminder at the same moment",()=>{
  const rounds=[
    { challenge_id:1, challenge_date:"2026-08-22", game:"hive" },
    { challenge_id:1, challenge_date:"2026-08-23", game:"zoom" },
  ];
  const plan=planDailyReminders({ period:"morning", rounds, completed:[], now:new Date(2026,7,23,8) });
  assert.equal(plan.catchups.length,0,"the missed round folds into today's reminder");
  assert.equal(plan.reminders.length,1);
  assert.equal(plan.reminders[0].date,"2026-08-23");
  assert.equal(plan.reminders[0].missedCount,1);
});

test("a catch-up stands alone when there is no round scheduled today",()=>{
  const rounds=[{ challenge_id:1, challenge_date:"2026-08-22", game:"hive" }];
  const plan=planDailyReminders({ period:"morning", rounds, completed:[], now:new Date(2026,7,23,8) });
  assert.equal(plan.reminders.length,0);
  assert.equal(plan.catchups.length,1);
  assert.equal(plan.catchups[0].date,"2026-08-22");
});

test("the native scheduler cancels both reminder identifiers of a completed date",()=>{
  assert.match(nativeNotifications,/const ids = new Set\(\[reminderIdForDate\(dateString\), catchupReminderIdForDate\(dateString\)\]\)/);
  assert.match(nativeNotifications,/\.gte\("challenge_date", since\)/);
  assert.match(nativeNotifications,/const since = localCalendarDate\(new Date\(now\.getFullYear\(\), now\.getMonth\(\), now\.getDate\(\) - 1\)\)/);
  assert.match(nativeNotifications,/const \{ reminders, catchups \} = planDailyReminders\(/);
  assert.match(nativeNotifications,/Yesterday’s round is still ranked until midnight\./);
  assert.match(nativeNotifications,/if \(!reminders\.length && !catchups\.length\)/);
});

test("preference copy matches the producers that now exist",()=>{
  assert.match(profile,/label="Circle challenges" description="New challenges, weekly results and reminders"/);
  assert.match(profile,/label="Score & competition updates" description="When someone takes the lead in your Circle challenge"/);
  assert.match(profile,/circle_challenges_enabled:value/);
  assert.match(profile,/competition_updates_enabled:value/);
});
