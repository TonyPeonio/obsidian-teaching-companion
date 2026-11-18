import { describe, expect, it } from "vitest";
import { summarize, type CriterionResult } from "../src/core/grading";
import { gradingNotePath, parseGradingNote, renderGradingNote } from "../src/core/notes";
import { parseRubric, type Rubric } from "../src/core/rubric";
import { makeSubmission, type Submission } from "../src/core/text";
import TeachingCompanionPlugin from "../src/main";
import { ESSAY_RUBRIC, FakeVault, STRONG_ESSAY } from "./fakes";

// These tests drive main.ts's own grading path (gradeAndWrite) with an in-memory vault and a
// stand-in for the Ollama client, so they fail when the guards are taken out of main.ts.

const rubric = parseRubric(ESSAY_RUBRIC, "Essay rubric");
const submission = makeSubmission("alice", STRONG_ESSAY, "Submissions/alice.md");
const PATH = gradingNotePath("Teaching/Grading", "Essay rubric", "alice");

const GOOD_REPLY = JSON.stringify({
	criteria: [
		{ criterion: "Thesis", score: 4, justification: "The thesis opens the essay.", evidence: [{ quote: "Remote work raises productivity for knowledge workers", location: "paragraph 1" }] },
		{ criterion: "Evidence", score: 9, justification: "Two studies are cited and explained.", evidence: [] },
		{ criterion: "Mechanics", score: 5, justification: "No errors.", evidence: [] },
	],
});

function firstNote(): string {
	const results: CriterionResult[] = [
		{ criterion: "Thesis", proposed: 5, max: 5, justification: "The thesis is stated in the first sentence.", quotes: [], flags: [] },
		{ criterion: "Evidence", proposed: 8, max: 10, justification: "Two cited studies support the claim.", quotes: [], flags: [] },
		{ criterion: "Mechanics", proposed: 5, max: 5, justification: "No errors interfere with reading.", quotes: [], flags: [] },
	];
	return renderGradingNote({ rubric, submission, result: summarize(results, 0, false, 1), model: "qwen3.5:9b", date: "2026-11-07", comments: { tone: "brief", includeQuotes: false } });
}

interface Harness {
	vault: FakeVault;
	grade(): Promise<{ path: string }>;
}

/** A plugin whose vault is in memory and whose model answers with `reply` after `whileAnswering` ran. */
function harness(files: Record<string, string>, reply: string, whileAnswering?: (vault: FakeVault) => Promise<void>): Harness {
	const vault = new FakeVault(files);
	const plugin = new (TeachingCompanionPlugin as unknown as new () => Record<string, unknown>)();
	plugin.vault = vault;
	plugin.client = {
		chat: async () => {
			await whileAnswering?.(vault);
			return reply;
		},
	};
	const gradeAndWrite = plugin.gradeAndWrite as (r: Rubric, s: Submission, signal: AbortSignal | undefined) => Promise<{ path: string }>;
	return { vault, grade: () => gradeAndWrite.call(plugin, rubric, submission, undefined) };
}

describe("re-grading a submission that already has a grading note", () => {
	it("keeps a score the grader typed while the model was still answering", async () => {
		const old = firstNote();
		const h = harness({ [PATH]: old }, GOOD_REPLY, async (vault) => {
			// The model takes minutes; meanwhile the grader fills in "Your score" for Thesis.
			await vault.modify(PATH, old.replace("| Thesis | 5 | 5 |  |", "| Thesis | 5 | 5 | 4.5 |"));
		});
		await h.grade();
		const rows = parseGradingNote(await h.vault.read(PATH))?.rows ?? [];
		expect(rows.find((r) => r.criterion === "Thesis")).toMatchObject({ proposed: 4, yourScore: 4.5 });
	});

	it("keeps the comments the grader had edited", async () => {
		// The grader rewrites the draft comment for Evidence (the text under ## Comments, not the table cell).
		const old = firstNote();
		const at = old.indexOf("## Comments");
		const edited = old.slice(0, at) + old.slice(at).replace("Two cited studies support the claim.", "Alice, come to office hours: the second study does not show what you say it shows.");
		expect(edited).not.toBe(old);
		const h = harness({ [PATH]: edited }, GOOD_REPLY);
		await h.grade();
		const note = await h.vault.read(PATH);
		expect(note).toContain("Alice, come to office hours: the second study does not show what you say it shows.");
		// The new drafts are there as well, under Comments.
		expect(note).toContain("Two studies are cited and explained.");
		expect(note).toContain("## Earlier comments");

		// A second re-grade does not drop what the first one kept.
		const again = harness({ [PATH]: note }, GOOD_REPLY);
		await again.grade();
		expect(await again.vault.read(PATH)).toContain("Alice, come to office hours: the second study does not show what you say it shows.");
	});

	it("adds no earlier-comments section when the comments did not change", async () => {
		const h = harness({}, GOOD_REPLY);
		await h.grade();
		const once = await h.vault.read(PATH);
		expect(once).not.toContain("## Earlier comments");
		await h.grade();
		expect(await h.vault.read(PATH)).not.toContain("## Earlier comments");
	});

	it("leaves the note as it was when the model scored no criterion at all", async () => {
		const old = firstNote().replace("| Thesis | 5 | 5 |  |", "| Thesis | 5 | 5 | 4 |");
		const h = harness({ [PATH]: old }, '{"criteria":[]}');
		await expect(h.grade()).rejects.toThrow(/did not score any criterion/);
		expect(await h.vault.read(PATH)).toBe(old);
	});
});

describe("a file that is not a grading note at the grading note's path", () => {
	it("is not overwritten", async () => {
		const mine = "# Alice\n\nMet on Tuesday; she asked for an extension until the 20th.\n";
		const h = harness({ [PATH]: mine }, GOOD_REPLY);
		await expect(h.grade()).rejects.toThrow(/not a grading note/);
		expect(await h.vault.read(PATH)).toBe(mine);
	});

	it("an empty file there is filled in", async () => {
		const h = harness({ [PATH]: "\n" }, GOOD_REPLY);
		await h.grade();
		expect(parseGradingNote(await h.vault.read(PATH))?.rows).toHaveLength(3);
	});
});
