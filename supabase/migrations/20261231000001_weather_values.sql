-- Weather: accept every option the forms offer, and never let an unknown
-- weather word stop the sheet sync.
--
-- The Daily Entry / Connect forms offer "Partly Cloudy" and "Rainy", which
-- the generation_records check refused. One such row from the sheet made the
-- whole sheet-sync run fail, so technician scores and project updates
-- stopped syncing too.

alter table public.generation_records drop constraint if exists generation_weather_check;
alter table public.generation_records
  add constraint generation_weather_check check (weather is null or weather in
    ('Clear Weather', 'Lightly Cloudy', 'Partly Cloudy', 'Fully Cloudy', 'Rainy',
     'Light Rain', 'Heavy Rain', 'Sandstorm', 'Dusty / Hazy'));

-- Any other spelling ("clear", "Fog", "partly cloudy ") is matched to the
-- nearest option. From the sheet, a word that matches nothing is left
-- empty rather than refused; in the suite itself it is still refused.
create or replace function app.generation_weather_tidy()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ok text[] := array['Clear Weather', 'Lightly Cloudy', 'Partly Cloudy', 'Fully Cloudy', 'Rainy',
                       'Light Rain', 'Heavy Rain', 'Sandstorm', 'Dusty / Hazy'];
  v text := nullif(btrim(coalesce(new.weather, '')), '');
begin
  if v is null then
    new.weather := null;
  elsif v = any (v_ok) then
    new.weather := v;
  else
    new.weather := coalesce(
      (select o from unnest(v_ok) o where lower(o) = lower(v) limit 1),
      case when v ~* '^rain(y)?$' then 'Rainy' when v ~* 'partly' then 'Partly Cloudy' end,
      app.weather_from_text(v),
      -- from the sheet, an unknown word is dropped; typed in the suite, it is refused
      case when new.source is distinct from 'sheet' then v end);
  end if;
  return new;
end;
$$;

drop trigger if exists generation_weather_tidy on public.generation_records;
create trigger generation_weather_tidy before insert or update of weather on public.generation_records
  for each row execute function app.generation_weather_tidy();
