-- Gear usage periods and ride starts become real instants (timestamptz), so a component's or
-- reminder's count runs from the exact moment it began, not from the start of that day.
-- Existing dates become local midnight in Europe/London (the user_profile default), so every
-- past period keeps counting exactly the rides it counted before.
-- Idempotent: each conversion only runs while the column is still a plain date.

alter table workouts add column if not exists started_at timestamptz;

do $$
begin
  if (select data_type from information_schema.columns
        where table_schema = 'public' and table_name = 'bike_components' and column_name = 'installed_at') = 'date' then
    alter table bike_components alter column installed_at drop default;
    alter table bike_components
      alter column installed_at type timestamptz using (installed_at::timestamp at time zone 'Europe/London');
    alter table bike_components alter column installed_at set default now();
  end if;

  if (select data_type from information_schema.columns
        where table_schema = 'public' and table_name = 'bike_components' and column_name = 'retired_at') = 'date' then
    alter table bike_components
      alter column retired_at type timestamptz using (retired_at::timestamp at time zone 'Europe/London');
  end if;

  if (select data_type from information_schema.columns
        where table_schema = 'public' and table_name = 'component_triggers' and column_name = 'last_done_at') = 'date' then
    alter table component_triggers
      alter column last_done_at type timestamptz using (last_done_at::timestamp at time zone 'Europe/London');
  end if;
end $$;

notify pgrst, 'reload schema';
