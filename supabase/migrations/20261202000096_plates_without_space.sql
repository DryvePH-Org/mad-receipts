-- Plates are written without a space or dash (owner, 2 Dec 2026): NKF4771, ABC123 (older cars), AB1234 (a conduction sticker).
-- The few cars and folders still written "NKF 4771" are rewritten. Only values that become one of the three shapes are touched; anything else
-- (a CS number, a typo) stays as it is for a person to check. Each car's history gets one line for the change, marked as a tidy-up.
update public.docs_units
   set plate_display = upper(regexp_replace(plate_display, '[^A-Za-z0-9]', '', 'g')), last_change_source = 'tidy', updated_by = null
 where plate_display is distinct from upper(regexp_replace(plate_display, '[^A-Za-z0-9]', '', 'g'))
   and upper(regexp_replace(plate_display, '[^A-Za-z0-9]', '', 'g')) ~ '^([A-Z]{3}[0-9]{3,4}|[A-Z]{2}[0-9]{4})$';

update public.unit_folders
   set plate_display = upper(regexp_replace(plate_display, '[^A-Za-z0-9]', '', 'g'))
 where plate_display is distinct from upper(regexp_replace(plate_display, '[^A-Za-z0-9]', '', 'g'))
   and upper(regexp_replace(plate_display, '[^A-Za-z0-9]', '', 'g')) ~ '^([A-Z]{3}[0-9]{3,4}|[A-Z]{2}[0-9]{4})$';
