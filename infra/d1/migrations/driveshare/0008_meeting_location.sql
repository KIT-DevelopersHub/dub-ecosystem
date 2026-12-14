-- namespace: driveshare | owner: drive-share-service (カレンダー > ミーティング: 場所)
-- A meeting's 場所 (the Google event's location: a room, an address or a URL). Additive and nullable:
-- every existing meeting reads as "no location", and a worker from before this migration keeps
-- working (it neither reads nor writes the column).
ALTER TABLE driveshare_meetings ADD COLUMN location TEXT;
