// Drift guard: schema.ts (semantic source of truth for the `driveshare` namespace) MUST
// stay in lockstep with the physical migration infra applies
// (infra/d1/migrations/driveshare/0001_init.sql). Comparison ignores line comments and
// whitespace so only DDL changes trip the guard.
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { DRIVESHARE_ATTENDANCE_MIGRATION, DRIVESHARE_GOOGLE_API_USAGE_MIGRATION, DRIVESHARE_GOOGLE_ACCOUNT_MIGRATION, DRIVESHARE_MEETING_TARGETS_MIGRATION, DRIVESHARE_MEETINGS_MIGRATION, DRIVESHARE_SCHEMA_MIGRATION, DRIVESHARE_TEIREI_DOCS_MIGRATION, DRIVESHARE_MEETING_MINUTES_MIGRATION, DRIVESHARE_TEIREI_AGENDA_MIGRATION } from "../src/schema";

const PHYSICAL_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0001_init.sql", import.meta.url);
const GOOGLE_ACCOUNT_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0002_google_account.sql", import.meta.url);
const ATTENDANCE_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0004_meeting_attendance.sql", import.meta.url);
const GOOGLE_API_USAGE_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0005_google_api_usage.sql", import.meta.url);
const MEETING_TARGETS_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0006_meeting_targets.sql", import.meta.url);
const MEETING_MINUTES_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0010_meeting_minutes.sql", import.meta.url);
const TEIREI_DOCS_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0007_teirei_docs.sql", import.meta.url);
const TEIREI_AGENDA_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0011_teirei_agenda.sql", import.meta.url);
const MEETINGS_SQL_PATH = new URL("../../../infra/d1/migrations/driveshare/0003_meetings.sql", import.meta.url);

function normalizeDdl(sql: string): string {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .replace(/\s+/g, " ")
    .replace(/\s*;\s*/g, ";")
    .replace(/;$/, "")
    .trim();
}

describe("schema.ts <-> physical migration lockstep", () => {
  it("drive-share-service schema const equals infra/d1/migrations/driveshare/0001_init.sql", () => {
    const physical = readFileSync(PHYSICAL_SQL_PATH, "utf8");
    expect(normalizeDdl(DRIVESHARE_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("google-account schema const equals infra/d1/migrations/driveshare/0002_google_account.sql", () => {
    const physical = readFileSync(GOOGLE_ACCOUNT_SQL_PATH, "utf8");
    expect(normalizeDdl(DRIVESHARE_GOOGLE_ACCOUNT_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("meetings schema const equals infra/d1/migrations/driveshare/0003_meetings.sql", () => {
    const physical = readFileSync(MEETINGS_SQL_PATH, "utf8");
    expect(normalizeDdl(DRIVESHARE_MEETINGS_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("attendance schema const equals infra/d1/migrations/driveshare/0004_meeting_attendance.sql", () => {
    const physical = readFileSync(ATTENDANCE_SQL_PATH, "utf8");
    expect(normalizeDdl(DRIVESHARE_ATTENDANCE_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("google api usage schema const equals infra/d1/migrations/driveshare/0005_google_api_usage.sql", () => {
    const physical = readFileSync(GOOGLE_API_USAGE_SQL_PATH, "utf8");
    expect(normalizeDdl(DRIVESHARE_GOOGLE_API_USAGE_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("meeting targets schema const equals infra/d1/migrations/driveshare/0006_meeting_targets.sql", () => {
    const physical = readFileSync(MEETING_TARGETS_SQL_PATH, "utf8");
    expect(normalizeDdl(DRIVESHARE_MEETING_TARGETS_MIGRATION.up)).toBe(normalizeDdl(physical));
  });
  it("teirei docs schema const equals infra/d1/migrations/driveshare/0007_teirei_docs.sql", () => {
    expect(normalizeDdl(DRIVESHARE_TEIREI_DOCS_MIGRATION.up)).toBe(normalizeDdl(readFileSync(TEIREI_DOCS_SQL_PATH, "utf8")));
  });
  it("meeting minutes schema const equals infra/d1/migrations/driveshare/0010_meeting_minutes.sql", () => {
    expect(normalizeDdl(DRIVESHARE_MEETING_MINUTES_MIGRATION.up)).toBe(normalizeDdl(readFileSync(MEETING_MINUTES_SQL_PATH, "utf8")));
  });
  it("teirei agenda schema const equals infra/d1/migrations/driveshare/0011_teirei_agenda.sql", () => {
    expect(normalizeDdl(DRIVESHARE_TEIREI_AGENDA_MIGRATION.up)).toBe(normalizeDdl(readFileSync(TEIREI_AGENDA_SQL_PATH, "utf8")));
  });
});
