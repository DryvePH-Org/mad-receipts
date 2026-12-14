-- The car's OR expiry from its scanned papers, once for the cars already scanned (from now on MAD does it after every scan: src/lib/docs/or-from-papers.ts).
-- The latest "valid until" read on the car's official receipts (IN and OUT papers and the new OR back from the transfer; not the payment papers)
-- fills an empty OR expiry or moves it forward. A receipt naming another plate, or a date before 2015 or over 4 years ahead, is left out.
-- It never moves a date back. Each change is in the car's history with the source 'scanner'.

create or replace function pg_temp.safe_date(t text) returns date language plpgsql as $$
begin
  return t::date;
exception when others then
  return null;
end $$;

with ors as (
  select f.plate_no, max(pg_temp.safe_date(d ->> 'validUntil')) as valid_until
  from public.folder_files f
  cross join lateral jsonb_array_elements(case when jsonb_typeof(f.details -> 'detections') = 'array' then f.details -> 'detections' else '[]'::jsonb end) d
  where f.read_status = 'done'
    and (f.archive is null or f.archive = 'transfer')
    and d ->> 'type' = 'official_receipt'
    and coalesce(d ->> 'validUntil', '') ~ '^\d{4}-\d{2}-\d{2}$'
    and (coalesce(d ->> 'plate', '') = '' or upper(regexp_replace(d ->> 'plate', '[^A-Za-z0-9]', '', 'g')) = f.plate_no)
    and pg_temp.safe_date(d ->> 'validUntil') between date '2015-01-01' and (now() at time zone 'Asia/Manila')::date + 4 * 366
  group by f.plate_no
)
update public.docs_units u
   set or_expiry = o.valid_until, last_change_source = 'scanner', updated_by = null
  from ors o, public.docs_units_current c
 where c.id = u.id and c.plate_no = o.plate_no and o.valid_until is not null
   and (u.or_expiry is null or u.or_expiry < o.valid_until);
