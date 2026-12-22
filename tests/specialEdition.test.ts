import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SPECIAL_DIR, specialEditionIssues, loadSeasonSpecialEditions, specialPath,
} from "../src/core/specialEdition.js";
import { attachArticles } from "../src/pipeline/bundle.js";
import { saveRecap } from "../src/core/recapStore.js";
import { WeekRecap } from "../src/core/recap.js";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "special-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const minimal = (week: number) => ({
  season: 2026, week, kicker: "Special edition", title: "Midseason",
  intro: ["Hello."], lead: { title: `Week ${week}`, body: ["Scores."] },
  teamShort: {}, sections: [{ id: "a", title: "A", blocks: [{ type: "p", text: "x" }] }],
});
const write = (doc: object, week: number) => {
  mkdirSync(join(root, SPECIAL_DIR), { recursive: true });
  writeFileSync(specialPath(2026, week, root), JSON.stringify(doc));
};
const recap = (week: number): WeekRecap => ({
  season: "2026", week, games: [], topSix: [], high: { r: 1, p: 1 }, low: { r: 2, p: 0 },
});

describe("special editions", () => {
  it("attaches to its week only, alongside the matchup facts", () => {
    write(minimal(8), 8);
    const out = attachArticles("2026", [recap(7), recap(8)], root) as any[];
    expect(out[0].special).toBeUndefined();
    expect(out[1].special.title).toBe("Midseason");
    expect(out[1].special.season).toBeUndefined();
    expect(out[1].games).toEqual([]);
  });

  it("flags unknown block types and duplicate section ids", () => {
    const bad = minimal(8);
    bad.sections.push({ id: "a", title: "B", blocks: [{ type: "chart3d", text: "" }] });
    const issues = specialEditionIssues(bad);
    expect(issues.some((i) => i.includes("duplicates id"))).toBe(true);
    expect(issues.some((i) => i.includes('unknown type "chart3d"'))).toBe(true);
  });

  it("skips a broken file instead of failing the data refresh", () => {
    write({ season: 2026 }, 8);
    expect(loadSeasonSpecialEditions("2026", root).size).toBe(0);
  });
});

describe("committed special editions", () => {
  const dir = join(process.cwd(), SPECIAL_DIR);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));

  it.each(files)("%s is valid and references real teams", (f) => {
    const doc = JSON.parse(readFileSync(join(dir, f), "utf8"));
    expect(specialEditionIssues(doc)).toEqual([]);
    expect(f).toBe(`${doc.season}-week-${String(doc.week).padStart(2, "0")}.json`);
    // Team references are roster ids; player references carry a Sleeper id for the headshot.
    const teamIds: number[] = [];
    const players: { pid?: string; name?: string }[] = [];
    JSON.stringify(doc, (key, value) => {
      if (["team", "a", "b"].includes(key) && typeof value === "number") teamIds.push(value);
      if (key === "player" && value && typeof value === "object") players.push(value);
      return value;
    });
    for (const id of teamIds) expect(id >= 1 && id <= 12, `roster id ${id}`).toBe(true);
    for (const p of players) expect(p.pid && p.name, JSON.stringify(p)).toBeTruthy();
    expect(JSON.stringify(doc)).not.toContain("—");
  });
});

describe("recap bracket and draft order", () => {
  it("passes a published bracket and draft order through to the bundle", () => {
    saveRecap({
      season: 2026, week: 14, generated_at: "2026-12-15T00:00:00.000Z", source_data_hash: "x",
      prompt_versions: { research: "r", writer: "w", editor: "e" }, models: { research: "r", writer: "human", editor: "e" },
      recap: {
        title: "Week 14 Recap", body: ["Done."], for_the_record: [], used_body_fact_ids: [], external_context_used: [], team_bits_used: [],
        playoff_bracket: { title: "Playoff bracket", rounds: [
          { name: "Semifinals", week: 16, games: [{ a: { seed: 1, roster_id: 7 }, b: { label: "Lowest-seeded winner" } }] },
        ] },
        draft_order: { title: "2027 Rookie Draft order", rules: ["Picks 1–6: non-playoff teams."], rows: [
          { pick: "1.01", roster_id: 1, pf: 1119.44, max_pf: 1429.03 },
          { pick: "1.07", roster_id: 3, pf: 1689.32, max_pf: 1931.02, playoff: true },
        ] },
      },
    }, root);
    const [r] = attachArticles("2026", [recap(14)], root) as any[];
    expect(r.article.playoffBracket.rounds[0].games[0]).toEqual({
      a: { seed: 1, rosterId: 7, label: null, short: null, points: null, won: null },
      b: { seed: null, rosterId: null, label: "Lowest-seeded winner", short: null, points: null, won: null },
    });
    expect(r.article.draftOrder.rows).toEqual([
      { pick: "1.01", rosterId: 1, pf: 1119.44, maxPF: 1429.03, playoff: false },
      { pick: "1.07", rosterId: 3, pf: 1689.32, maxPF: 1931.02, playoff: true },
    ]);
  });
});

describe("playoff weeks", () => {
  it("become recap entries with labelled games, title games first and no top-six", async () => {
    const { playoffRecaps } = await import("../src/pipeline/bundle.js");
    const [r] = playoffRecaps("2026", [{ week: 15, games: [
      { a: 1, b: 9, aP: 145.09, bP: 120.68, label: "Toilet Bowl" },
      { a: 12, b: 3, aP: 120.63, bP: 121.88, label: "Quarterfinal" },
    ] }]) as any[];
    expect(r.playoff).toBe(true);
    expect(r.topSix).toEqual([]);
    expect(r.games.map((g: any) => g.label)).toEqual(["Quarterfinal", "Toilet Bowl"]);
    expect(r.games[0]).toMatchObject({ a: 3, aP: 121.88, b: 12, bP: 120.63, w: 3, margin: 1.25 });
    expect(r.high).toEqual({ r: 1, p: 145.09 });
  });

  it("build a matchups-only recap context with byes", async () => {
    const { playoffWeekContext } = await import("../src/pipeline/generateRecap.js");
    const ctx = playoffWeekContext("2026", 15,
      [{ user_id: "u1", display_name: "a" }, { user_id: "u2", display_name: "b", metadata: { team_name: "Bees" } }, { user_id: "u3", display_name: "c" }],
      [{ roster_id: 1, owner_id: "u1" }, { roster_id: 2, owner_id: "u2" }, { roster_id: 3, owner_id: "u3" }],
      [{ roster_id: 1, matchup_id: 1, points: 100 }, { roster_id: 2, matchup_id: 1, points: 90 }, { roster_id: 3, matchup_id: null, points: 120 }],
    ) as any;
    expect(ctx.facts).toEqual([]);
    expect(ctx.matchups).toHaveLength(1);
    expect(ctx.matchups[0].b.teamName).toBe("Bees");
    expect(ctx.byes.map((t: any) => t.rosterId)).toEqual([3]);
  });
});
