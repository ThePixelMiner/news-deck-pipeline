-- Votes go straight from the app to Supabase (free tier), no server of our own.
-- Readers sign in with Supabase anonymous auth; phone OTP upgrades them later.
alter table readers add column if not exists auth_id uuid unique;

alter table votes enable row level security;
alter table polls enable row level security;
create policy "polls are public" on polls for select using (true);

-- One vote per reader per poll; returns district and state results.
create or replace function cast_vote(p_poll uuid, p_option int)
returns table (option_index int, all_votes int, district_votes int)
language plpgsql security definer set search_path = public as $$
declare r readers;
begin
  select * into r from readers where auth_id = auth.uid();
  if r.id is null then raise exception 'unknown reader'; end if;
  if exists (select 1 from polls where id = p_poll and (paused or now() not between opens_at and closes_at)) then
    raise exception 'poll closed';
  end if;
  insert into votes (poll_id, reader_id, option_index, district)
  values (p_poll, r.id, p_option, r.district) on conflict do nothing;
  return query
    select v.option_index, count(*)::int, (count(*) filter (where v.district = r.district))::int
    from votes v where v.poll_id = p_poll group by v.option_index order by v.option_index;
end $$;

grant execute on function cast_vote(uuid, int) to authenticated;
