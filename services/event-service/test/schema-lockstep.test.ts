// Drift guard: schema.ts (the semantic source of truth for the `event` namespace)
// MUST stay in lockstep with the physical migration that infra actually applies
// (infra/d1/migrations/event/0001_init.sql). If the two drift, reads/writes in
// d1-repo.ts silently diverge from the deployed table. Comparison ignores SQL line
// comments and whitespace so cosmetic edits don't trip the guard — only DDL changes do.
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  EVENT_SCHEMA_MIGRATION,
  EVENT_DETAILS_SCHEMA_MIGRATION,
  EVENT_SECTION_LAYOUT_SCHEMA_MIGRATION,
  EVENT_PAGE_LAYOUT_SCHEMA_MIGRATION,
  EVENT_VENUE_CAPACITY_SCHEMA_MIGRATION,
  EVENT_AI_DIGEST_SCHEMA_MIGRATION,
  EVENT_ENABLED_APPS_SCHEMA_MIGRATION,
  EVENT_ADR_SCHEMA_MIGRATION,
} from "../src/schema";

// From services/event-service/ up to the repo root, then into infra.
const PHYSICAL_SQL_PATH = new URL(
  "../../../infra/d1/migrations/event/0001_init.sql",
  import.meta.url,
);
const PHYSICAL_DETAILS_SQL_PATH = new URL(
  "../../../infra/d1/migrations/event/0002_event_details.sql",
  import.meta.url,
);
const PHYSICAL_SECTION_LAYOUT_SQL_PATH = new URL(
  "../../../infra/d1/migrations/event/0003_event_section_layout.sql",
  import.meta.url,
);
const PHYSICAL_PAGE_LAYOUT_SQL_PATH = new URL(
  "../../../infra/d1/migrations/event/0004_event_page_layout.sql",
  import.meta.url,
);

/** Strip `-- ...` line comments, collapse all whitespace, drop trailing `;`. */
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
  it("event-service schema const equals infra/d1/migrations/event/0001_init.sql", () => {
    const physical = readFileSync(PHYSICAL_SQL_PATH, "utf8");
    expect(normalizeDdl(EVENT_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("event-details schema const equals infra/d1/migrations/event/0002_event_details.sql", () => {
    const physical = readFileSync(PHYSICAL_DETAILS_SQL_PATH, "utf8");
    expect(normalizeDdl(EVENT_DETAILS_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("event-section-layout schema const equals infra/d1/migrations/event/0003_event_section_layout.sql", () => {
    const physical = readFileSync(PHYSICAL_SECTION_LAYOUT_SQL_PATH, "utf8");
    expect(normalizeDdl(EVENT_SECTION_LAYOUT_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("event-page-layout schema const equals infra/d1/migrations/event/0004_event_page_layout.sql", () => {
    const physical = readFileSync(PHYSICAL_PAGE_LAYOUT_SQL_PATH, "utf8");
    expect(normalizeDdl(EVENT_PAGE_LAYOUT_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("venue/capacity schema const equals infra/d1/migrations/event/0005_event_venue_capacity.sql", () => {
    const physical = readFileSync(new URL("../../../infra/d1/migrations/event/0005_event_venue_capacity.sql", import.meta.url), "utf8");
    expect(normalizeDdl(EVENT_VENUE_CAPACITY_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("ai-digest schema const equals infra/d1/migrations/event/0006_event_ai_digest.sql", () => {
    const physical = readFileSync(new URL("../../../infra/d1/migrations/event/0006_event_ai_digest.sql", import.meta.url), "utf8");
    expect(normalizeDdl(EVENT_AI_DIGEST_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("enabled-apps schema const equals infra/d1/migrations/event/0007_event_enabled_apps.sql", () => {
    const physical = readFileSync(new URL("../../../infra/d1/migrations/event/0007_event_enabled_apps.sql", import.meta.url), "utf8");
    expect(normalizeDdl(EVENT_ENABLED_APPS_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });

  it("event-adr schema const equals infra/d1/migrations/event/0008_event_adr.sql", () => {
    const physical = readFileSync(new URL("../../../infra/d1/migrations/event/0008_event_adr.sql", import.meta.url), "utf8");
    expect(normalizeDdl(EVENT_ADR_SCHEMA_MIGRATION.up)).toBe(normalizeDdl(physical));
  });
});
