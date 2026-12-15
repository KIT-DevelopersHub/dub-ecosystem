// System / shared org mailboxes are never invited and never listed as 「未招待」 (T-418, T-432).
import { describe, it, expect } from "vitest";
import { isOrgNonPerson } from "../src/meetings-service";

describe("isOrgNonPerson", () => {
  it.each([
    "dev-monitor@developershub.jp",
    "gcp-admin@developershub.jp",
    "info@developershub.jp",
    "account@developershub.jp",
    "admin@developershub.jp",
    "member@developershub.jp",
    "maintainer@developershub.jp",
    "commander-bot@developershub.jp",
    "Info@DevelopersHub.jp",
  ])("%s is not a person", (email) => {
    expect(isOrgNonPerson(email)).toBe(true);
  });

  it.each([
    "tetsuya.miura@developershub.jp",
    "airi.matsuoka@developershub.jp",
    "yukino.matsuzaka@developershub.jp",
    "yuta.tanida@developershub.jp",
    "info@gmail.com",
    "account@example.com",
    "kenshi.mae@developershub.jp",
  ])("%s stays a person", (email) => {
    expect(isOrgNonPerson(email)).toBe(false);
  });
});
