-- T-1871 one-off data fix for prod dub-core. DO NOT MERGE.
-- Approved by Sasaki (C-1430 2026-12-31 10:08 / reset of due_soon_notified_at 10:11).
-- Same SQL as services/task-service/src/repo.ts archive()/update(). Exact-ID WHERE only.
UPDATE task_tasks SET archived_at = '2026-12-31T01:20:00.000Z', updated_at = '2026-12-31T01:20:00.000Z', version = version + 1 WHERE id = 'task_01M8C768VMG6SFJPJB99KH73KT' AND archived_at IS NULL;
UPDATE task_tasks SET archived_at = '2026-12-31T01:20:00.000Z', updated_at = '2026-12-31T01:20:00.000Z', version = version + 1 WHERE id = 'task_01M8C7698SJ5A0KEAZZDPV9PBX' AND archived_at IS NULL;
UPDATE task_tasks SET due_at = '2027-01-31T09:00:00.000Z', due_soon_notified_at = NULL, updated_at = '2026-12-31T01:20:00.000Z', version = version + 1 WHERE id = 'task_01M8C541E5RZJVS14MTDY6JMEG' AND archived_at IS NULL;
