-- Photos are only for identification. The app compresses them to ~60 KB JPEGs;
-- the bucket now refuses anything over 200 KB or that isn't a JPEG, so nothing large
-- can reach storage even if someone bypasses the app.
begin;
update storage.buckets
   set file_size_limit = 204800,
       allowed_mime_types = array['image/jpeg']
 where id = 'item-photos';
commit;
