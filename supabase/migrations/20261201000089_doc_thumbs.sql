-- Small thumbnails of the car-document photos (about 240 px JPEG), made once from the Drive picture and kept here, so a car's page does not fetch every
-- photo through Google again after each deploy. Private: only the server reads or writes it. The app works without it (it then makes them each time).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('doc-thumbs', 'doc-thumbs', false, 1048576, array['image/jpeg'])
on conflict (id) do update set file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
