// D1 schema for the `member` namespace. Semantic source of truth for the physical
// migrations under infra/d1/migrations/member/. Each const MUST stay in lockstep with
// its .sql file (schema-lockstep.test.ts) — change the const and its .sql together, and
// keep MEMBER_MIGRATIONS ordered by id ascending (forward-only, one file per const).
import type { Migration } from "@dub/db";

export const MEMBER_SCHEMA_MIGRATION: Migration = {
  namespace: "member",
  id: "0001_init",
  up: `
CREATE TABLE member_teams (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  key         TEXT NOT NULL,
  name        TEXT NOT NULL,
  color       TEXT,
  description TEXT,
  sort_order  INTEGER NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_member_teams_org_key ON member_teams(org_id, key);
CREATE INDEX idx_member_teams_org ON member_teams(org_id, sort_order);
CREATE TABLE member_people (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  name        TEXT NOT NULL,
  role_title  TEXT,
  status      TEXT NOT NULL,
  contact     TEXT,
  note        TEXT,
  sort_order  INTEGER NOT NULL,
  version     INTEGER NOT NULL,
  archived_at TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_member_people_org ON member_people(org_id, sort_order) WHERE archived_at IS NULL;
CREATE TABLE member_team_links (
  person_id  TEXT NOT NULL REFERENCES member_people(id),
  team_id    TEXT NOT NULL REFERENCES member_teams(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (person_id, team_id)
);
CREATE INDEX idx_member_team_links_team ON member_team_links(team_id);
`.trim(),
};

// 0002: link a 運営メンバー to its identity-roster login account (RBAC 橋渡し).
// Additive ALTER — see infra/d1/migrations/member/0002_identity_link.sql (kept in
// lockstep by schema-lockstep.test.ts). Not a cross-namespace FK (ids stay strings).
export const MEMBER_IDENTITY_LINK_MIGRATION: Migration = {
  namespace: "member",
  id: "0002_identity_link",
  up: `
ALTER TABLE member_people ADD COLUMN identity_user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_member_people_identity
  ON member_people(identity_user_id) WHERE identity_user_id IS NOT NULL;
`.trim(),
};

// 0003: 学科(department)・学年(grade) を note(メモ) から専用カラムへ分離する非破壊 ALTER。
// 既存行を保持し NULL 許容カラムを足すだけ (mirrors 0003_person_dept_grade.sql).
export const MEMBER_PERSON_COLS_MIGRATION: Migration = {
  namespace: "member",
  id: "0003_person_dept_grade",
  up: `
ALTER TABLE member_people ADD COLUMN department TEXT;
ALTER TABLE member_people ADD COLUMN grade TEXT;
`.trim(),
};

// 参加届 (participation submissions). Additive: a person's self-submitted intent to
// join, resolved to a member_people row on submit (invited -> added, or new added).
export const MEMBER_PARTICIPATION_MIGRATION: Migration = {
  namespace: "member",
  id: "0004_participation",
  up: `
CREATE TABLE member_participations (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL,
  member_id        TEXT REFERENCES member_people(id),
  name             TEXT NOT NULL,
  normalized_name  TEXT NOT NULL,
  name_kana        TEXT,
  grade            TEXT,
  department       TEXT,
  contact          TEXT,
  desired_team_id  TEXT REFERENCES member_teams(id),
  desired_activity TEXT,
  note             TEXT,
  status           TEXT NOT NULL,
  match_kind       TEXT NOT NULL,
  submitted_by     TEXT NOT NULL,
  submitted_at     TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_member_participations_org_norm ON member_participations(org_id, normalized_name);
CREATE INDEX idx_member_participations_org ON member_participations(org_id, submitted_at);
CREATE INDEX idx_member_participations_member ON member_participations(member_id);
`.trim(),
};

// 参加届: 学校メール + Gmail の2アドレス. Additive ALTER (non-destructive): both are
// required at the app layer but nullable in DDL (SQLite ADD COLUMN can't be NOT NULL
// without a default). Retained on member_people too so the roster keeps both channels.
export const MEMBER_PARTICIPATION_EMAILS_MIGRATION: Migration = {
  namespace: "member",
  id: "0005_participation_emails",
  up: `
ALTER TABLE member_participations ADD COLUMN school_email TEXT;
ALTER TABLE member_participations ADD COLUMN gmail TEXT;
ALTER TABLE member_people ADD COLUMN school_email TEXT;
ALTER TABLE member_people ADD COLUMN gmail TEXT;
`.trim(),
};

// 参加届: 氏名/振り仮名を 姓(last)/名(first) に分割 + 電話番号. Additive ALTER (non-
// destructive): the legacy single `name` / `name_kana` columns are retained and kept
// in sync by the app ("姓 名" composed into `name`), so every existing reader keeps
// working. 姓/名 required at the app layer; 振り仮名/電話 optional. Nullable in DDL
// (SQLite ADD COLUMN can't be NOT NULL without a default). Retained on member_people.
export const MEMBER_PARTICIPATION_NAME_SPLIT_MIGRATION: Migration = {
  namespace: "member",
  id: "0006_participation_name_split_phone",
  up: `
ALTER TABLE member_participations ADD COLUMN last_name TEXT;
ALTER TABLE member_participations ADD COLUMN first_name TEXT;
ALTER TABLE member_participations ADD COLUMN last_name_kana TEXT;
ALTER TABLE member_participations ADD COLUMN first_name_kana TEXT;
ALTER TABLE member_participations ADD COLUMN phone TEXT;
ALTER TABLE member_people ADD COLUMN last_name TEXT;
ALTER TABLE member_people ADD COLUMN first_name TEXT;
ALTER TABLE member_people ADD COLUMN last_name_kana TEXT;
ALTER TABLE member_people ADD COLUMN first_name_kana TEXT;
ALTER TABLE member_people ADD COLUMN phone TEXT;
`.trim(),
};

// 参加届: 氏名のローマ字(アルファベット)表記. Additive ALTER (non-destructive): 姓/名 を
// ローマ字で別途保持し、アルファベットのメールアドレス発行 (例 first.last@) の候補生成に
// 使う。任意フィールド (英字) で nullable. Retained on member_people too so the roster
// keeps the alphabet name. Mirrors 0007_participation_romaji.sql (schema-lockstep).
export const MEMBER_PARTICIPATION_ROMAJI_MIGRATION: Migration = {
  namespace: "member",
  id: "0007_participation_romaji",
  up: `
ALTER TABLE member_participations ADD COLUMN last_name_romaji TEXT;
ALTER TABLE member_participations ADD COLUMN first_name_romaji TEXT;
ALTER TABLE member_people ADD COLUMN last_name_romaji TEXT;
ALTER TABLE member_people ADD COLUMN first_name_romaji TEXT;
`.trim(),
};

// 参加届: 管理者レビュー状態 (review_state). 名簿への反映を「提出時に自動」から
// 「管理者が一覧で確定」へ変更 (B案) するための additive ALTER (non-destructive, 冪等).
// 既存の自動反映済み行 (0007以前に提出され member_people へ反映済み) は review_state=
// 'added' として後方互換を保つ (backfill)。以後の新規提出は app 層が 'pending' を書き、
// 確定時に 'added'/'skipped' へ更新する。Mirrors 0008_participation_review_state.sql
// (schema-lockstep). SQLite ADD COLUMN は NOT NULL 既定を付けられないため nullable。
export const MEMBER_PARTICIPATION_REVIEW_STATE_MIGRATION: Migration = {
  namespace: "member",
  id: "0008_participation_review_state",
  up: `
ALTER TABLE member_participations ADD COLUMN review_state TEXT;
UPDATE member_participations SET review_state = 'added' WHERE review_state IS NULL;
`.trim(),
};

// 参加届: 希望する活動(desired_activity) を名簿(member_people)にも保持する additive ALTER
// (non-destructive)。0005〜0007 が 参加届 の各項目を member_people へミラーしたのと同じ流儀
// で、唯一ミラーされていなかった desired_activity を足す。これにより本人が アカウント設定 →
// 参加情報 で自分の 参加届 (希望活動 を含む) を自己 read/update でき、実DBへ往復保存できる。
// SQLite ADD COLUMN は既定値を付けられないため nullable。Mirrors
// 0009_person_desired_activity.sql (schema-lockstep).
export const MEMBER_PERSON_DESIRED_ACTIVITY_MIGRATION: Migration = {
  namespace: "member",
  id: "0009_person_desired_activity",
  up: `
ALTER TABLE member_people ADD COLUMN desired_activity TEXT;
`.trim(),
};

// 0010: 各メンバーが配下につく「リーダー」への自己参照リンク (leader_id) を足す additive
// ALTER (non-destructive)。組織図の親子関係と名簿の組織図順ソートに使う。null は直属リーダー
// 無し。既存行は全て null（後方互換）。SQLite ADD COLUMN は既定値/参照制約を付けられないため
// nullable のプレーン TEXT（アプリ層で同一 org・非自己参照を検証）。Mirrors
// 0010_person_leader.sql (schema-lockstep).
export const MEMBER_PERSON_LEADER_MIGRATION: Migration = {
  namespace: "member",
  id: "0010_person_leader",
  up: `
ALTER TABLE member_people ADD COLUMN leader_id TEXT;
CREATE INDEX IF NOT EXISTS idx_member_people_leader
  ON member_people(leader_id) WHERE leader_id IS NOT NULL;
`.trim(),
};

// 0011: 名列番号 (roster_number, 例 "3EP2-26") を足す additive ALTER (non-destructive)。
// 既存行は全て null。形式検証・正規化はアプリ層。Mirrors 0011_person_roster_number.sql
// (schema-lockstep).
export const MEMBER_PERSON_ROSTER_NUMBER_MIGRATION: Migration = {
  namespace: "member",
  id: "0011_person_roster_number",
  up: `
ALTER TABLE member_people ADD COLUMN roster_number TEXT;
`.trim(),
};

// 0012: 参加届にも名列番号 (roster_number) を足す additive ALTER (non-destructive)。
// 管理者が確定すると member_people.roster_number へ引き継ぐ。Mirrors
// 0012_participation_roster_number.sql (schema-lockstep).
export const MEMBER_PARTICIPATION_ROSTER_NUMBER_MIGRATION: Migration = {
  namespace: "member",
  id: "0012_participation_roster_number",
  up: `
ALTER TABLE member_participations ADD COLUMN roster_number TEXT;
`.trim(),
};

// 0013: 名簿の学年を参加届と同じ選択肢 (1〜4 / graduate) に正規化する (冪等な UPDATE)。
// Mirrors 0013_person_grade_normalize.sql (schema-lockstep).
export const MEMBER_PERSON_GRADE_NORMALIZE_MIGRATION: Migration = {
  namespace: "member",
  id: "0013_person_grade_normalize",
  up: `
UPDATE member_people SET grade = '1' WHERE grade IN ('1年', '1年生', '１', '１年', '１年生');
UPDATE member_people SET grade = '2' WHERE grade IN ('2年', '2年生', '２', '２年', '２年生');
UPDATE member_people SET grade = '3' WHERE grade IN ('3年', '3年生', '３', '３年', '３年生');
UPDATE member_people SET grade = '4' WHERE grade IN ('4年', '4年生', '４', '４年', '４年生');
UPDATE member_people SET grade = 'graduate' WHERE grade IN ('院生', '大学院', 'M1', 'M2', 'D1', 'D2', 'D3');
`.trim(),
};

// 0014: オンボーディング案内項目 (新規テーブルのみ・additive)。公開ページ /onboarding が
// sort_order 昇順で表示する。Mirrors 0014_onboarding_items.sql (schema-lockstep).
export const MEMBER_ONBOARDING_ITEMS_MIGRATION: Migration = {
  namespace: "member",
  id: "0014_onboarding_items",
  up: `
CREATE TABLE member_onboarding_items (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  title       TEXT NOT NULL,
  description TEXT,
  url         TEXT,
  sort_order  INTEGER NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_member_onboarding_items_org ON member_onboarding_items(org_id, sort_order);
`.trim(),
};

// 0015: オンボーディング案内のミーティング (新規テーブルのみ・additive)。team_id = '' が
// 全体ミーティング。Mirrors 0015_onboarding_meetings.sql (schema-lockstep).
export const MEMBER_ONBOARDING_MEETINGS_MIGRATION: Migration = {
  namespace: "member",
  id: "0015_onboarding_meetings",
  up: `
CREATE TABLE member_onboarding_meetings (
  org_id      TEXT NOT NULL,
  team_id     TEXT NOT NULL,
  schedule    TEXT NOT NULL,
  url         TEXT,
  updated_by  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (org_id, team_id)
);
`.trim(),
};

// 0016: 学籍番号 (student_number, 例 "1400980") を名簿と参加届に足す additive ALTER
// (non-destructive)。既存行は全て null。形式検証・正規化はアプリ層。参加届は管理者が
// 確定すると member_people.student_number へ引き継ぐ。Mirrors 0016_student_number.sql
// (schema-lockstep).
export const MEMBER_STUDENT_NUMBER_MIGRATION: Migration = {
  namespace: "member",
  id: "0016_student_number",
  up: `
ALTER TABLE member_people ADD COLUMN student_number TEXT;
ALTER TABLE member_participations ADD COLUMN student_number TEXT;
`.trim(),
};

// 0017: 人事アプリ (応募者・面談日・履歴・オンボーディングのチェック状態) の新規テーブル (additive)。
// 名簿は複製せず member_id で結ぶ。チェックリストの項目は member_onboarding_items を流用。
// Mirrors 0017_hr.sql (schema-lockstep).
export const MEMBER_HR_MIGRATION: Migration = {
  namespace: "member",
  id: "0017_hr",
  up: `
CREATE TABLE member_hr_applicants (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL,
  name              TEXT NOT NULL,
  name_kana         TEXT,
  email             TEXT,
  department        TEXT,
  grade             TEXT,
  desired_team_id   TEXT,
  source            TEXT,
  motivation        TEXT,
  interview_at      TEXT,
  stage             TEXT NOT NULL,
  member_id         TEXT,
  participation_id  TEXT,
  version           INTEGER NOT NULL,
  archived_at       TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_member_hr_applicants_org ON member_hr_applicants(org_id, stage) WHERE archived_at IS NULL;
CREATE TABLE member_hr_events (
  id            TEXT PRIMARY KEY,
  applicant_id  TEXT NOT NULL REFERENCES member_hr_applicants(id),
  kind          TEXT NOT NULL,
  from_stage    TEXT,
  to_stage      TEXT,
  body          TEXT,
  actor_id      TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_member_hr_events_applicant ON member_hr_events(applicant_id, created_at);
CREATE TABLE member_hr_onboarding_checks (
  person_id   TEXT NOT NULL REFERENCES member_people(id),
  item_id     TEXT NOT NULL,
  checked_by  TEXT NOT NULL,
  checked_at  TEXT NOT NULL,
  PRIMARY KEY (person_id, item_id)
);
`.trim(),
};

// 0018: 役職 (position) を名簿と参加届に足す additive ALTER。既存行は null。参加届は管理者が
// 確定すると member_people.position へ引き継ぐ。Mirrors 0018_position.sql (schema-lockstep).
export const MEMBER_POSITION_MIGRATION: Migration = {
  namespace: "member",
  id: "0018_position",
  up: `
ALTER TABLE member_people ADD COLUMN position TEXT;
ALTER TABLE member_participations ADD COLUMN position TEXT;
`.trim(),
};

// 0019: 人事アプリの面談申し込みフォーム (定義 org ごと 1 行 + 回答 → 応募者) の新規テーブル (additive)。
// Mirrors 0019_hr_interview_form.sql (schema-lockstep).
export const MEMBER_HR_INTERVIEW_FORM_MIGRATION: Migration = {
  namespace: "member",
  id: "0019_hr_interview_form",
  up: `
CREATE TABLE member_hr_forms (
  org_id          TEXT NOT NULL,
  form_key        TEXT NOT NULL,
  title           TEXT NOT NULL,
  description     TEXT,
  questions_json  TEXT NOT NULL,
  accepting       INTEGER NOT NULL DEFAULT 1,
  version         INTEGER NOT NULL,
  updated_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (org_id, form_key)
);
CREATE TABLE member_hr_form_responses (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  form_key        TEXT NOT NULL,
  applicant_id    TEXT NOT NULL REFERENCES member_hr_applicants(id),
  answers_json    TEXT NOT NULL,
  questions_json  TEXT NOT NULL,
  via             TEXT NOT NULL,
  submitted_by    TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_member_hr_form_responses_org ON member_hr_form_responses(org_id, form_key, created_at);
CREATE INDEX idx_member_hr_form_responses_applicant ON member_hr_form_responses(applicant_id);
`.trim(),
};

// 0020: スポンサーアプリ (名刺の共有) の新規テーブル (additive)。写真本体は R2、ここは形式だけ
// (image_content_type NULL = 写真なし)。Mirrors 0020_sponsor_cards.sql (schema-lockstep).
export const MEMBER_SPONSOR_CARDS_MIGRATION: Migration = {
  namespace: "member",
  id: "0020_sponsor_cards",
  up: `
CREATE TABLE member_sponsor_cards (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL,
  company_name        TEXT,
  person_name         TEXT,
  department          TEXT,
  title               TEXT,
  email               TEXT,
  phone               TEXT,
  note                TEXT,
  image_content_type  TEXT,
  version             INTEGER NOT NULL,
  created_by          TEXT NOT NULL,
  created_by_name     TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  archived_at         TEXT
);
CREATE INDEX idx_member_sponsor_cards_org ON member_sponsor_cards(org_id, updated_at) WHERE archived_at IS NULL;
`.trim(),
};

// 0021: スポンサーアプリの営業進捗 (新規テーブル・additive)。Mirrors 0021_sponsor_leads.sql (schema-lockstep).
export const MEMBER_SPONSOR_LEADS_MIGRATION: Migration = {
  namespace: "member",
  id: "0021_sponsor_leads",
  up: `
CREATE TABLE member_sponsor_leads (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL,
  company_name      TEXT NOT NULL,
  industry          TEXT,
  owner             TEXT,
  contact_name      TEXT,
  contact_role      TEXT,
  contact_email     TEXT,
  source            TEXT,
  contact_type      TEXT,
  evidence          TEXT,
  priority          TEXT,
  plan              TEXT,
  status            TEXT NOT NULL,
  first_contact_on  TEXT,
  last_contact_on   TEXT,
  proposed_on       TEXT,
  agreed_on         TEXT,
  next_action       TEXT,
  next_action_on    TEXT,
  expected_amount   INTEGER,
  confidence        TEXT,
  budget_period     TEXT,
  decision_period   TEXT,
  note              TEXT,
  version           INTEGER NOT NULL,
  created_by        TEXT NOT NULL,
  created_by_name   TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  archived_at       TEXT
);
CREATE INDEX idx_member_sponsor_leads_org ON member_sponsor_leads(org_id, updated_at) WHERE archived_at IS NULL;
`.trim(),
};

// 0022: スポンサーアプリの月間目標 (新規テーブル・additive)。Mirrors 0022_sponsor_goals.sql (schema-lockstep).
export const MEMBER_SPONSOR_GOALS_MIGRATION: Migration = {
  namespace: "member",
  id: "0022_sponsor_goals",
  up: `
CREATE TABLE member_sponsor_goals (
  org_id            TEXT NOT NULL,
  month             TEXT NOT NULL,
  contacted_target  INTEGER,
  proposed_target   INTEGER,
  agreed_target     INTEGER,
  amount_target     INTEGER,
  version           INTEGER NOT NULL,
  updated_by        TEXT NOT NULL,
  updated_by_name   TEXT,
  updated_at        TEXT NOT NULL,
  PRIMARY KEY (org_id, month)
);
`.trim(),
};

export const MEMBER_GOALS_MIGRATION: Migration = {
  id: "0023_goals",
  namespace: "member",
  up: `
CREATE TABLE member_goals (
  org_id           TEXT NOT NULL,
  team_id          TEXT NOT NULL,
  month            TEXT NOT NULL,
  title            TEXT NOT NULL,
  kpis_json        TEXT NOT NULL,
  version          INTEGER NOT NULL,
  updated_by       TEXT NOT NULL,
  updated_by_name  TEXT,
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (org_id, team_id, month)
);
CREATE INDEX idx_member_goals_org_month ON member_goals(org_id, month);
`.trim(),
};

// 0024: スポンサーのメール連携 (メールからの自動更新の履歴。新規テーブルのみ・additive)。Mirrors 0024_sponsor_mail_sync.sql (schema-lockstep).
export const MEMBER_SPONSOR_MAIL_SYNC_MIGRATION: Migration = {
  namespace: "member",
  id: "0024_sponsor_mail_sync",
  up: `
CREATE TABLE member_sponsor_lead_activity (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL,
  lead_id           TEXT NOT NULL,
  source            TEXT NOT NULL,
  direction         TEXT NOT NULL,
  mail_at           TEXT NOT NULL,
  counterpart       TEXT NOT NULL,
  matched_by        TEXT NOT NULL,
  mailbox           TEXT,
  changes_json      TEXT NOT NULL,
  created_at        TEXT NOT NULL
);
CREATE INDEX idx_member_sponsor_lead_activity_lead ON member_sponsor_lead_activity(lead_id, created_at);
`.trim(),
};

// 0025: 人事アプリの面談の日程調整 (面談枠・招待・設定) の新規テーブル (additive)。
// Mirrors 0025_hr_interviews.sql (schema-lockstep).
export const MEMBER_HR_INTERVIEWS_MIGRATION: Migration = {
  namespace: "member",
  id: "0025_hr_interviews",
  up: `
CREATE TABLE member_hr_interview_slots (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL,
  start_at          TEXT NOT NULL,
  end_at            TEXT NOT NULL,
  interviewer_id    TEXT NOT NULL,
  interviewer_name  TEXT NOT NULL,
  applicant_id      TEXT REFERENCES member_hr_applicants(id),
  booked_at         TEXT,
  created_at        TEXT NOT NULL
);
CREATE INDEX idx_member_hr_interview_slots_org ON member_hr_interview_slots(org_id, start_at);
CREATE UNIQUE INDEX idx_member_hr_interview_slots_owner_time ON member_hr_interview_slots(org_id, interviewer_id, start_at);
CREATE UNIQUE INDEX idx_member_hr_interview_slots_applicant ON member_hr_interview_slots(applicant_id) WHERE applicant_id IS NOT NULL;
CREATE TABLE member_hr_interview_invites (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  applicant_id  TEXT NOT NULL UNIQUE REFERENCES member_hr_applicants(id),
  token         TEXT NOT NULL UNIQUE,
  attempts      INTEGER NOT NULL DEFAULT 0,
  sent_at       TEXT,
  last_error    TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_member_hr_interview_invites_org ON member_hr_interview_invites(org_id, created_at);
CREATE TABLE member_hr_interview_settings (
  org_id          TEXT PRIMARY KEY,
  min_open_slots  INTEGER NOT NULL,
  updated_by      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
`.trim(),
};

// 0026: 人事アプリの面談結果 (合否・合格のアカウント発行・メール) の新規テーブル (additive)。
// Mirrors 0026_hr_interview_results.sql (schema-lockstep).
export const MEMBER_HR_INTERVIEW_RESULTS_MIGRATION: Migration = {
  namespace: "member",
  id: "0026_hr_interview_results",
  up: `
CREATE TABLE member_hr_interview_results (
  id                       TEXT PRIMARY KEY,
  org_id                   TEXT NOT NULL,
  applicant_id             TEXT NOT NULL UNIQUE REFERENCES member_hr_applicants(id),
  decision                 TEXT NOT NULL,
  reason                   TEXT NOT NULL,
  include_reason           INTEGER NOT NULL DEFAULT 0,
  status                   TEXT NOT NULL,
  issued_address           TEXT,
  issued_identity_user_id  TEXT,
  issued_member_id         TEXT,
  mail_sent_at             TEXT,
  lease_until              TEXT,
  created_by               TEXT NOT NULL,
  created_at               TEXT NOT NULL,
  completed_at             TEXT
);
CREATE INDEX idx_member_hr_interview_results_org ON member_hr_interview_results(org_id, created_at);
`.trim(),
};

// 0027: 予約済みなのに 面談日程調整中 の応募者を 面談確定 にそろえる (冪等なデータ更新)。
// Mirrors 0027_hr_booked_interview_set.sql (schema-lockstep).
export const MEMBER_HR_BOOKED_BACKFILL_MIGRATION: Migration = {
  namespace: "member",
  id: "0027_hr_booked_interview_set",
  up: `
UPDATE member_hr_applicants
SET stage = 'interview_set', version = version + 1
WHERE stage = 'scheduling'
  AND archived_at IS NULL
  AND id IN (SELECT applicant_id FROM member_hr_interview_slots WHERE applicant_id IS NOT NULL);
`.trim(),
};

export const MEMBER_ACCOUNTING_ISSUER_MIGRATION: Migration = {
  id: "0028_accounting_issuer",
  namespace: "member",
  up: `
CREATE TABLE member_accounting_issuer (
  org_id                   TEXT PRIMARY KEY,
  name                     TEXT NOT NULL,
  office_name              TEXT,
  postal_code              TEXT,
  address                  TEXT,
  phone                    TEXT,
  email                    TEXT,
  url                      TEXT,
  invoice_registration_no  TEXT,
  tax_rate_percent         INTEGER NOT NULL,
  version                  INTEGER NOT NULL,
  updated_by               TEXT NOT NULL,
  updated_by_name          TEXT,
  updated_at               TEXT NOT NULL
);
`.trim(),
};

// 0029: 運営メンバー per event. The event SELECTS its staff / 班 from the org-wide roster
// (mirrors 0029_event_staff.sql). Additive, IF NOT EXISTS.
export const MEMBER_EVENT_STAFF_MIGRATION: Migration = {
  id: "0029_event_staff",
  namespace: "member",
  up: `
CREATE TABLE IF NOT EXISTS member_event_people (
  event_id  TEXT NOT NULL,
  person_id TEXT NOT NULL,
  added_by  TEXT NOT NULL,
  added_at  TEXT NOT NULL,
  PRIMARY KEY (event_id, person_id)
);
CREATE INDEX IF NOT EXISTS idx_member_event_people_person ON member_event_people(person_id);
CREATE TABLE IF NOT EXISTS member_event_teams (
  event_id TEXT NOT NULL,
  team_id  TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (event_id, team_id)
);
CREATE INDEX IF NOT EXISTS idx_member_event_teams_team ON member_event_teams(team_id);
`.trim(),
};

// 0030: the event a 参加届 was submitted for (mirrors 0030_participation_event.sql). Additive.
export const MEMBER_PARTICIPATION_EVENT_MIGRATION: Migration = {
  id: "0030_participation_event",
  namespace: "member",
  up: `
ALTER TABLE member_participations ADD COLUMN event_id TEXT;
`.trim(),
};

export const MEMBER_ACCOUNTING_PRIVACY_POLICY_MIGRATION: Migration = {
  id: "0031_accounting_privacy_policy",
  namespace: "member",
  up: `
CREATE TABLE member_accounting_privacy_policy (
  org_id           TEXT NOT NULL,
  version          INTEGER NOT NULL,
  body             TEXT NOT NULL,
  updated_by       TEXT NOT NULL,
  updated_by_name  TEXT,
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (org_id, version)
);
`.trim(),
};

// All member-namespace migrations in apply order (mirrors infra/d1/migrations/member).
export const MEMBER_MIGRATIONS: readonly Migration[] = [
  MEMBER_SCHEMA_MIGRATION,
  MEMBER_IDENTITY_LINK_MIGRATION,
  MEMBER_PERSON_COLS_MIGRATION,
  MEMBER_PARTICIPATION_MIGRATION,
  MEMBER_PARTICIPATION_EMAILS_MIGRATION,
  MEMBER_PARTICIPATION_NAME_SPLIT_MIGRATION,
  MEMBER_PARTICIPATION_ROMAJI_MIGRATION,
  MEMBER_PARTICIPATION_REVIEW_STATE_MIGRATION,
  MEMBER_PERSON_DESIRED_ACTIVITY_MIGRATION,
  MEMBER_PERSON_LEADER_MIGRATION,
  MEMBER_PERSON_ROSTER_NUMBER_MIGRATION,
  MEMBER_PARTICIPATION_ROSTER_NUMBER_MIGRATION,
  MEMBER_PERSON_GRADE_NORMALIZE_MIGRATION,
  MEMBER_ONBOARDING_ITEMS_MIGRATION,
  MEMBER_ONBOARDING_MEETINGS_MIGRATION,
  MEMBER_STUDENT_NUMBER_MIGRATION,
  MEMBER_HR_MIGRATION,
  MEMBER_POSITION_MIGRATION,
  MEMBER_HR_INTERVIEW_FORM_MIGRATION,
  MEMBER_SPONSOR_CARDS_MIGRATION,
  MEMBER_SPONSOR_LEADS_MIGRATION,
  MEMBER_SPONSOR_GOALS_MIGRATION,
  MEMBER_GOALS_MIGRATION,
  MEMBER_SPONSOR_MAIL_SYNC_MIGRATION,
  MEMBER_HR_INTERVIEWS_MIGRATION,
  MEMBER_HR_INTERVIEW_RESULTS_MIGRATION,
  MEMBER_HR_BOOKED_BACKFILL_MIGRATION,
  MEMBER_ACCOUNTING_ISSUER_MIGRATION,
  MEMBER_EVENT_STAFF_MIGRATION,
  MEMBER_PARTICIPATION_EVENT_MIGRATION,
  MEMBER_ACCOUNTING_PRIVACY_POLICY_MIGRATION,
];
