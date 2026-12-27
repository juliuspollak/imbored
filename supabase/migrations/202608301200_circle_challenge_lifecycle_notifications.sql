-- CIRCLE CHALLENGE LIFECYCLE AUTOMATION + ENGAGEMENT PUSH PRODUCERS.
-- Review and apply manually; do not deploy automatically.
--
-- Before this migration the only actor that could finalize an occurrence was a
-- signed-in member opening the app: finalize_due_circle_challenges() is gated by
-- is_approved_user(auth.uid()) and only walks Circles the caller belongs to, so
-- a week that ended while nobody opened imBored stayed 'open' forever and no
-- winner was ever awarded. Nothing in the database ran on a schedule.
--
-- finalize_circle_challenges_for_service() closes every due occurrence without
-- any client. The push worker (the only scheduled job in the project) calls it
-- on each sweep, before claiming deliveries, so a freshly closed occurrence can
-- be pushed in the same run.
--
-- Every notification produced here reuses the Phase 3 kind/route allowlist
-- ('circle_challenge' and 'competition_update' with route 'circle' plus
-- circleId/challengeId), so these events are deliverable by the already
-- deployed worker without a redeploy and without touching the
-- notification_events kind check constraint.

-- One authoritative definition of "this occurrence must be closed now", shared
-- by the member-triggered and the service-triggered sweep so they can never
-- disagree about which weeks are due.
create or replace function public.circle_challenges_due_for_finalization(target_user uuid default null) RETURNS SETOF bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select challenge.id
  from public.circle_weekly_challenges challenge
  left join lateral (
    select max(round_item.challenge_date) as last_round
    from public.circle_challenge_rounds round_item
    where round_item.challenge_id=challenge.id
  ) rounds on true
  where challenge.closed_at is null
    and (
      target_user is null
      or exists(
        select 1
        from public.circle_members member
        where member.circle_id=challenge.circle_id
          and member.user_id=target_user
      )
    )
    and (
      -- The last ranked round has passed its Circle-local grace cutoff.
      (
        rounds.last_round is not null
        and public.circle_challenge_round_state(challenge.id,rounds.last_round)='final'
      )
      -- Rounds were never materialised for this occurrence (created through an
      -- older client), so fall back to the scheduled Circle calendar.
      or (
        rounds.last_round is null
        and public.circle_today(challenge.circle_id)
          > challenge.week_start
            + greatest(coalesce((select max(day_value) from unnest(challenge.active_days) as day_list(day_value)),1)-1,0)
      )
      -- Everyone who can still score has finished; nothing left to wait for.
      or public.circle_challenge_all_eligible_players_complete(challenge.id)
    );
$$;
revoke all on function public.circle_challenges_due_for_finalization(uuid) from public,anon,authenticated;

-- Scheduled sweep entry point. Executed by the push worker with the service
-- role key, so it is not exposed to anon/authenticated at all.
create or replace function public.finalize_circle_challenges_for_service() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  item record;
  finalized integer:=0;
begin
  for item in
    select public.circle_challenges_due_for_finalization(null) as challenge_id
  loop
    if item.challenge_id is null then continue; end if;
    begin
      perform public.finalize_circle_challenge(item.challenge_id);
      if exists(
        select 1
        from public.circle_weekly_challenges challenge
        where challenge.id=item.challenge_id
          and challenge.closed_at is not null
      ) then
        finalized:=finalized+1;
      end if;
    exception when others then
      -- One occurrence that cannot be closed must never stop the rest of the
      -- sweep: the worker claims deliveries after this loop, so an aborted
      -- sweep would also hold back unrelated pushes.
      raise warning 'circle finalization sweep skipped challenge %: %',item.challenge_id,sqlerrm;
    end;
  end loop;
  return finalized;
end $$;
revoke all on function public.finalize_circle_challenges_for_service() from public,anon,authenticated;
grant execute on function public.finalize_circle_challenges_for_service() to service_role;

-- The member-triggered path keeps its approval gate and its "my Circles only"
-- scope, but now selects candidates through the shared predicate above.
create or replace function public.finalize_due_circle_challenges() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  item record;
  finalized integer:=0;
begin
  if not public.is_approved_user(auth.uid()) then return 0; end if;
  for item in
    select public.circle_challenges_due_for_finalization(auth.uid()) as challenge_id
  loop
    if item.challenge_id is null then continue; end if;
    begin
      perform public.finalize_circle_challenge(item.challenge_id);
      if exists(
        select 1
        from public.circle_weekly_challenges challenge
        where challenge.id=item.challenge_id
          and challenge.closed_at is not null
      ) then
        finalized:=finalized+1;
      end if;
    exception when others then
      -- get_my_circle_challenge_lifecycle() and the history RPC run this first;
      -- one broken occurrence must not take those screens down with it.
      raise warning 'circle finalization skipped challenge %: %',item.challenge_id,sqlerrm;
    end;
  end loop;
  return finalized;
end $$;
revoke all on function public.finalize_due_circle_challenges() from public,anon;
grant execute on function public.finalize_due_circle_challenges() to authenticated;

-- Weekly result push. The winner is read back from the award row the mature
-- finalizer wrote, so the push can never disagree with the standings. The
-- event_key is one per member per occurrence, so re-running a sweep (or the
-- in-app call racing the worker) cannot produce a second push.
create or replace function public.notify_circle_challenge_result(target_challenge_id bigint) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  challenge record;
  winner_id uuid;
  winner_name text;
  member record;
  queued integer:=0;
  route jsonb;
begin
  select
    item.id,item.circle_id,item.closed_at,
    coalesce(nullif(btrim(item.title),''),'Weekly challenge') as title
  into challenge
  from public.circle_weekly_challenges item
  where item.id=target_challenge_id;

  if challenge.id is null or challenge.closed_at is null then return 0; end if;

  select award.player_id
  into winner_id
  from public.circle_challenge_reward_awards award
  where award.challenge_id=challenge.id
  order by award.awarded_at,award.id
  limit 1;

  -- Nothing was awarded, so there is no result to announce.
  if winner_id is null then return 0; end if;

  select coalesce(nullif(btrim(profile.name),''),'A circlemate')
  into winner_name
  from public.profiles profile
  where profile.id=winner_id;

  route:=jsonb_build_object(
    'route','circle','circleId',challenge.circle_id,'challengeId',challenge.id
  );

  for member in
    select
      membership.user_id,
      coalesce(preference.circle_challenges_enabled,true) as enabled
    from public.circle_members membership
    left join public.notification_preferences preference
      on preference.user_id=membership.user_id
    where membership.circle_id=challenge.circle_id
  loop
    if not member.enabled then continue; end if;
    if member.user_id=winner_id then
      begin
        if public.enqueue_notification_event(
          'circle_result:'||challenge.id||':'||member.user_id,
          member.user_id,null,'circle_challenge',
          '🏆 You won','You finished top of '||challenge.title||'.',route
        ) is not null then queued:=queued+1; end if;
      exception when others then
        -- The result is already persisted; announcing it must never undo that.
        raise warning 'circle result notification skipped: %',sqlerrm;
      end;
    else
      begin
        if public.enqueue_notification_event(
          'circle_result:'||challenge.id||':'||member.user_id,
          member.user_id,winner_id,'circle_challenge',
          'Challenge finished',coalesce(winner_name,'A circlemate')||' won '||challenge.title||'.',route
        ) is not null then queued:=queued+1; end if;
      exception when others then
        -- The result is already persisted; announcing it must never undo that.
        raise warning 'circle result notification skipped: %',sqlerrm;
      end;
    end if;
  end loop;
  return queued;
end $$;
revoke all on function public.notify_circle_challenge_result(bigint) from public,anon,authenticated;

-- Same wrapper as 202608291700, plus the result push. The push only fires on
-- the transition from open to closed, so calling this repeatedly (worker sweep
-- then in-app call) announces the week exactly once.
create or replace function public.finalize_circle_challenge(target_challenge_id bigint) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  last_round date;
  was_closed boolean;
  winner uuid;
begin
  select (challenge.closed_at is not null)
  into was_closed
  from public.circle_weekly_challenges challenge
  where challenge.id=target_challenge_id;

  perform public.ensure_circle_challenge_rounds(target_challenge_id);
  select max(round_item.challenge_date) into last_round
  from public.circle_challenge_rounds round_item
  where round_item.challenge_id=target_challenge_id;

  if last_round is null then return null; end if;

  if public.circle_challenge_round_state(target_challenge_id,last_round)<>'final'
    and not public.circle_challenge_all_eligible_players_complete(target_challenge_id)
  then
    return null;
  end if;

  winner:=public.finalize_circle_challenge_after_grace(target_challenge_id);

  if coalesce(was_closed,false)=false and winner is not null and exists(
    select 1 from public.circle_weekly_challenges challenge
    where challenge.id=target_challenge_id and challenge.closed_at is not null
  ) then
    -- The week is closed and the prize is awarded by this point. Announcing it
    -- is best-effort: a failing outbox must never roll the close back for the
    -- member RPCs that call this finalizer synchronously.
    begin
      perform public.notify_circle_challenge_result(target_challenge_id);
    exception when others then
      raise warning 'circle result notification skipped: %',sqlerrm;
    end;
  end if;

  return winner;
end $$;
revoke all on function public.finalize_circle_challenge(bigint) from public,anon,authenticated;

-- Close whatever is already overdue so winners become visible immediately after
-- this migration is applied. This deliberately calls the mature finalizer
-- directly rather than the notifying wrapper: a week that ended while nobody
-- was looking still needs its winner recorded and its standings closed, but it
-- must not replay "you won / someone won" pushes for history the Circle has
-- already moved past. Bounded to the last 7 days as a second guard.
do $$
declare
  item record;
begin
  for item in
    select distinct challenge.id
    from public.circle_weekly_challenges challenge
    join public.circle_challenge_rounds round_item
      on round_item.challenge_id=challenge.id
    where challenge.closed_at is null
      and round_item.challenge_date>=current_date-7
      and challenge.id in (select public.circle_challenges_due_for_finalization(null))
  loop
    perform public.finalize_circle_challenge_after_grace(item.id);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Competition updates: announce a change of leader while an occurrence is
-- still ranked-playable. The last seen leader is persisted per occurrence so a
-- single locked row decides whether a result actually changed the lead; the
-- event_key adds one announcement per leader per Circle-local day, so a lead
-- that flips back and forth cannot spam the Circle.
-- ---------------------------------------------------------------------------
create table if not exists public.circle_challenge_leader_watch (
  challenge_id bigint primary key references public.circle_weekly_challenges(id) on delete cascade,
  leader_id uuid,
  leader_score integer,
  updated_at timestamptz not null default now()
);
alter table public.circle_challenge_leader_watch enable row level security;
revoke all on table public.circle_challenge_leader_watch from public,anon,authenticated;

create or replace function public.notify_circle_challenge_leader_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  challenge record;
  last_round date;
  round_state text;
  scored_players integer;
  new_leader uuid;
  new_score integer;
  previous record;
  leader_name text;
  member record;
  route jsonb;
begin
  if new.mode<>'challenge' or new.circle_challenge_id is null then return new; end if;

  select
    item.id,item.circle_id,item.closed_at,
    coalesce(nullif(btrim(item.title),''),'Weekly challenge') as title
  into challenge
  from public.circle_weekly_challenges item
  where item.id=new.circle_challenge_id;

  if challenge.id is null or challenge.closed_at is not null then return new; end if;

  select max(round_item.challenge_date) into last_round
  from public.circle_challenge_rounds round_item
  where round_item.challenge_id=challenge.id;
  if last_round is null then return new; end if;

  round_state:=public.circle_challenge_round_state(challenge.id,last_round);
  if round_state not in ('open','grace') then return new; end if;

  -- Everything from here on is best-effort: this trigger runs inside the
  -- game_stats insert that saves a finished game, so no failure below — lock,
  -- ranking or outbox — may abort the player's result.
  begin

  -- Take the per-occurrence lock before any total is read. game_stats rows for
  -- one occurrence arrive from several players at once; without the lock two
  -- simultaneous results would each rank a snapshot that cannot see the other's
  -- row, and the second would overwrite the first's real lead with a stale one.
  insert into public.circle_challenge_leader_watch(challenge_id)
  values(challenge.id)
  on conflict(challenge_id) do nothing;

  select watch.challenge_id,watch.leader_id,watch.leader_score
  into previous
  from public.circle_challenge_leader_watch watch
  where watch.challenge_id=challenge.id
  for update;

  select count(*) into scored_players
  from public.circle_challenge_member_totals(challenge.id) totals
  where totals.rounds_played>0;
  if scored_players<2 then return new; end if;

  select totals.member_id,totals.challenge_score
  into new_leader,new_score
  from public.circle_challenge_member_totals(challenge.id) totals
  where totals.rounds_played>0
  order by
    totals.challenge_score desc,
    totals.rounds_played desc,
    totals.total_hints,
    totals.total_mistakes,
    totals.adjusted_seconds,
    totals.finished_at,
    totals.member_id
  limit 1;

  if new_leader is null then return new; end if;

  if previous.leader_id is null then
    -- The first scored result of an occurrence records the lead silently.
    update public.circle_challenge_leader_watch
    set leader_id=new_leader,leader_score=new_score,updated_at=now()
    where challenge_id=challenge.id;
    return new;
  end if;

  if previous.leader_id is not distinct from new_leader then
    update public.circle_challenge_leader_watch
    set leader_score=new_score,updated_at=now()
    where challenge_id=challenge.id;
    return new;
  end if;

  update public.circle_challenge_leader_watch
  set leader_id=new_leader,leader_score=new_score,updated_at=now()
  where challenge_id=challenge.id;

  select coalesce(nullif(btrim(profile.name),''),'A circlemate')
  into leader_name
  from public.profiles profile
  where profile.id=new_leader;
  -- A missing profile row must never turn the notification body into null:
  -- notification_events.body is NOT NULL, and this runs inside the game_stats
  -- insert so an exception here would fail the player's finished game.
  leader_name:=coalesce(leader_name,'A circlemate');

  route:=jsonb_build_object(
    'route','circle','circleId',challenge.circle_id,'challengeId',challenge.id
  );

  for member in
    select
      membership.user_id,
      coalesce(preference.competition_updates_enabled,true) as enabled
    from public.circle_members membership
    left join public.notification_preferences preference
      on preference.user_id=membership.user_id
    where membership.circle_id=challenge.circle_id
      and membership.user_id<>new_leader
      and membership.user_id<>new.user_id
  loop
    if not member.enabled then continue; end if;
    begin
      perform public.enqueue_notification_event(
        -- The recipient is part of the key: one push per member per leader per
        -- Circle-local day, so a lead that flips back and forth cannot spam.
        'circle_leader:'||challenge.id||':'||new_leader||':'||public.circle_today(challenge.circle_id)||':'||member.user_id,
        member.user_id,new_leader,'competition_update',
        'New leader',leader_name||' just took the lead in '||challenge.title||'.',route
      );
    exception when others then
      -- This trigger runs inside the game_stats insert, so a push outbox
      -- problem must never fail the player's finished game.
      raise warning 'circle leader notification skipped: %',sqlerrm;
    end;
  end loop;
  exception when others then
    -- Never let a ranking or outbox failure roll back the player's finished game.
    raise warning 'circle leader change skipped: %',sqlerrm;
  end;
  return new;
end $$;
revoke all on function public.notify_circle_challenge_leader_change() from public,anon,authenticated;
drop trigger if exists game_stats_notify_circle_leader_change on public.game_stats;
create trigger game_stats_notify_circle_leader_change after insert on public.game_stats
for each row execute function public.notify_circle_challenge_leader_change();

-- ---------------------------------------------------------------------------
-- circle_challenges_enabled: announce a newly scheduled occurrence. This is
-- the producer that existing preference never had, so the toggle now controls
-- something real. Only the current or next occurrence of a Circle is
-- announced, and the event_key makes it exactly one push per member.
-- ---------------------------------------------------------------------------
create or replace function public.notify_circle_challenge_scheduled() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  title text;
  notification_body text;
  member record;
  route jsonb;
begin
  -- Only the current or next occurrence of the Circle is announced.
  if new.closed_at is not null
    or new.week_start is null
    or new.week_start<public.circle_week_start(new.circle_id)
    or new.week_start>public.circle_week_start(new.circle_id)+7 then
    return new;
  end if;

  title:=coalesce(nullif(btrim(new.title),''),'Weekly challenge');
  if new.week_start<=public.circle_today(new.circle_id) then
    notification_body:=title||' is live now.';
  else
    notification_body:=title||' starts '||to_char(new.week_start,'FMDay FMDD Mon')||'.';
  end if;

  route:=jsonb_build_object(
    'route','circle','circleId',new.circle_id,'challengeId',new.id
  );

  for member in
    select
      membership.user_id,
      coalesce(preference.circle_challenges_enabled,true) as enabled
    from public.circle_members membership
    left join public.notification_preferences preference
      on preference.user_id=membership.user_id
    where membership.circle_id=new.circle_id
  loop
    if not member.enabled then continue; end if;
    begin
      perform public.enqueue_notification_event(
        'circle_scheduled:'||new.id||':'||member.user_id,
        member.user_id,null,'circle_challenge','New Circle challenge',notification_body,route
      );
    exception when others then
      -- Scheduling a challenge must succeed even if the outbox is unhealthy.
      raise warning 'circle schedule notification skipped: %',sqlerrm;
    end;
  end loop;
  return new;
end $$;
revoke all on function public.notify_circle_challenge_scheduled() from public,anon,authenticated;
drop trigger if exists circle_weekly_challenges_notify_scheduled on public.circle_weekly_challenges;
create trigger circle_weekly_challenges_notify_scheduled after insert on public.circle_weekly_challenges
for each row execute function public.notify_circle_challenge_scheduled();
