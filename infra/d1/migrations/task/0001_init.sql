-- task-service (#5). Aligned to frozen @dub/types (task). task_dependencies owned here.
CREATE TABLE task_tasks (
  id          TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL,
  title       TEXT NOT NULL,
  description TEXT,
  status      TEXT NOT NULL,
  priority    TEXT NOT NULL,
  assignee_id TEXT,
  due_at      TEXT,
  origin      TEXT NOT NULL,
  version     INTEGER NOT NULL,
  archived_at TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_task_tasks_event ON task_tasks(event_id, status);
CREATE INDEX idx_task_tasks_assignee ON task_tasks(assignee_id, status);
CREATE INDEX idx_task_tasks_due ON task_tasks(due_at) WHERE archived_at IS NULL;

CREATE TABLE task_dependencies (
  task_id       TEXT NOT NULL REFERENCES task_tasks(id),
  depends_on_id TEXT NOT NULL REFERENCES task_tasks(id),
  created_at    TEXT NOT NULL,
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);
CREATE INDEX idx_task_deps_depends_on ON task_dependencies(depends_on_id);
