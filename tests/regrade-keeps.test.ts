import { describe, expect, it } from "vitest";
import { summarize, type CriterionResult } from "../src/core/grading";
import { gradingNotePath, parseGradingNote, renderGradingNote } from "../src/core/notes";
import { parseRubric, type Rubric } from "../src/core/rubric";
import { makeSubmission, type Submission } from "../src/core/text";
import TeachingCompanionPlugin from "../src/main";
import { ESSAY_RUBRIC, FakeVault, STRONG_ESSAY, WEAK_ESSAY } from "./fakes";

// What a grader typed into a grading note must still be there after the submission is graded
// again. Every test starts from a note as the released version writes it (renderGradingNote
// without a previous note), lets the grader type into it, and runs main.ts's own gradeAndWrite.

const rubric = parseRubric(ESSAY_RUBRIC, "Essay rubric");
const alice = makeSubmission("alice", STRONG_ESSAY, "Submissions/alice.md");
const PATH = gradingNotePath("Teaching/Grading", "Essay rubric", "alice");

const GOOD_REPLY = JSON.stringify({
	criteria: [
		{ criterion: "Thesis", score: 4, justification: "The thesis opens the essay.", evidence: [] },
		{ criterion: "Evidence", score: 9, justification: "Two studies are cited and explained.", evidence: [] },
		{ criterion: "Mechanics", score: 5, justification: "No errors.", evidence: [] },
	],
});

function firstResults(): CriterionResult[] {
	return [
		{ criterion: "Thesis", proposed: 5, max: 5, justification: "The thesis is stated in the first sentence.", quotes: [], flags: [] },
		{ criterion: "Evidence", proposed: 8, max: 10, justification: "Two cited studies support the claim.", quotes: [], flags: [] },
		{ criterion: "Mechanics", proposed: 5, max: 5, justification: "No errors interfere with reading.", quotes: [], flags: [] },
	];
}

function firstNote(submission: Submission = alice): string {
	return renderGradingNote({ rubric, submission, result: summarize(firstResults(), 0, false, 1), model: "qwen3.5:9b", date: "2026-11-07", comments: { tone: "brief", includeQuotes: false } });
}

function grade(vault: FakeVault, r: Rubric = rubric, s: Submission = alice, reply: string = GOOD_REPLY): Promise<{ path: string }> {
	const plugin = new (TeachingCompanionPlugin as unknown as new () => Record<string, unknown>)();
	plugin.vault = vault;
	plugin.client = { chat: async () => reply };
	const gradeAndWrite = plugin.gradeAndWrite as (r: Rubric, s: Submission, signal: AbortSignal | undefined) => Promise<{ path: string }>;
	return gradeAndWrite.call(plugin, r, s, undefined);
}

function count(text: string, part: string): number {
	return text.split(part).length - 1;
}

describe("re-grading keeps the Your score cells as they were typed", () => {
	it("keeps a remark next to the number, a cell without a number, and a total typed in the Total row", async () => {
		const old = firstNote()
			.replace("| Thesis | 5 | 5 |  |", "| Thesis | 5 | 5 | 4 (late, minus 1) |")
			.replace("| Evidence | 8 | 10 |  |", "| Evidence | 8 | 10 | see me |")
			.replace("| **Total** | 18 | 20 | | |", "| **Total** | 18 | 20 | 16.5 | |");
		expect(old).toContain("| Thesis | 5 | 5 | 4 (late, minus 1) |");
		expect(old).toContain("| **Total** | 18 | 20 | 16.5 | |");
		const vault = new FakeVault({ [PATH]: old });
		await grade(vault);
		const note = await vault.read(PATH);
		expect(note).toContain("| Thesis | 4 | 5 | 4 (late, minus 1) | The thesis opens the essay. |");
		expect(note).toContain("| Evidence | 9 | 10 | see me | Two studies are cited and explained. |");
		expect(note).toContain("| Mechanics | 5 | 5 |  | No errors. |");
		expect(note).toContain("| **Total** | 18 | 20 | 16.5 | |");
		// The grade book still reads the number in the cell.
		expect(parseGradingNote(note)?.rows.map((r) => r.yourScore)).toEqual([4, null, null]);
	});

	it("leaves the Total row as the released version writes it when nothing was typed there", async () => {
		const vault = new FakeVault({ [PATH]: firstNote().replace("| Thesis | 5 | 5 |  |", "| Thesis | 5 | 5 | 4.5 |") });
		await grade(vault);
		const note = await vault.read(PATH);
		expect(note).toContain("| Thesis | 4 | 5 | 4.5 | The thesis opens the essay. |");
		expect(note).toContain("| **Total** | 18 | 20 | | |");
	});
});

describe("re-grading after the rubric was edited", () => {
	it("keeps the score of a criterion that was re-spelled, and writes down the score of one that is gone", async () => {
		const old = firstNote().replace("| Thesis | 5 | 5 |  |", "| Thesis | 5 | 5 | 4.5 |").replace("| Evidence | 8 | 10 |  |", "| Evidence | 8 | 10 | 7 |");
		// The grader tidies the rubric: "Thesis" becomes "**Thesis:**", "Evidence" becomes "Use of sources".
		const edited = parseRubric(ESSAY_RUBRIC.replace("| Thesis | 5 |", "| **Thesis:** | 5 |").replace("| Evidence | 10 |", "| Use of sources | 10 |"), "Essay rubric");
		expect(edited.criteria.map((c) => c.name)).toEqual(["Thesis:", "Use of sources", "Mechanics"]);
		const reply = JSON.stringify({
			criteria: [
				{ criterion: "Thesis:", score: 4, justification: "The thesis opens the essay.", evidence: [] },
				{ criterion: "Use of sources", score: 9, justification: "Two studies are cited and explained.", evidence: [] },
				{ criterion: "Mechanics", score: 5, justification: "No errors.", evidence: [] },
			],
		});
		const vault = new FakeVault({ [PATH]: old });
		await grade(vault, edited, alice, reply);
		const note = await vault.read(PATH);
		expect(note).toContain("| Thesis: | 4 | 5 | 4.5 |");
		expect(note).toContain("| Use of sources | 9 | 10 |  |");
		// The 7 typed for Evidence has no row any more; it must not vanish.
		expect(note).toMatch(/^- .*Evidence.*: 7$/m);

		// Nor on the next re-grade.
		await grade(vault, edited, alice, reply);
		const again = await vault.read(PATH);
		expect(again).toMatch(/^- .*Evidence.*: 7$/m);
		expect(count(again, ": 7\n")).toBe(1);
		expect(again).toContain("| Thesis: | 4 | 5 | 4.5 |");
	});
});

describe("re-grading keeps what the grader typed at the end of the note", () => {
	it("keeps a line added to the Grading notes list, a remark below it and a section of the grader's own", async () => {
		const old =
			firstNote().replace("nothing left this machine.", "nothing left this machine.\n- Handed in two days late.") +
			"\nAlice asked for a second look on the 12th; told her Friday.\n\n## Private\n\n- extension granted until the 20th\n";
		const vault = new FakeVault({ [PATH]: old });
		await grade(vault);
		const note = await vault.read(PATH);
		expect(note).toContain("- Handed in two days late.");
		expect(note).toContain("Alice asked for a second look on the 12th; told her Friday.\n\n## Private\n\n- extension granted until the 20th");
		// The lines the plugin wrote itself are written anew, not kept twice.
		expect(note).not.toContain("on 2026-11-07 in 1 model call");
		expect(count(note, "- Graded by ")).toBe(1);

		// A second re-grade keeps the same text once.
		await grade(vault);
		const again = await vault.read(PATH);
		expect(count(again, "- Handed in two days late.")).toBe(1);
		expect(count(again, "Alice asked for a second look on the 12th; told her Friday.")).toBe(1);
		expect(count(again, "## Private")).toBe(1);
		expect(count(again, "- Graded by ")).toBe(1);
		// The scores table is still the first table of the note.
		expect(parseGradingNote(again)?.rows).toHaveLength(3);
	});

	it("does not take any line the plugin writes under Grading notes for the grader's", () => {
		// A first grading that produces every kind of line: dropped quotes, truncation, an unscored
		// criterion, each validation flag, carried scores and kept comments.
		const messy: CriterionResult[] = [
			{ criterion: "Thesis", proposed: 5, max: 5, justification: "", quotes: [], flags: ["Score 7 was outside 0–5; clamped to 5.", "No justification in the reply."] },
			{ criterion: "Evidence", proposed: 0, max: 10, justification: "Thin.", quotes: [], flags: ["No numeric score in the reply; set to 0.", "2 quotes not found in the submission; dropped."] },
			{ criterion: "Mechanics", proposed: null, max: 5, justification: "", quotes: [], flags: ["Not scored by the model."] },
		];
		const base = firstNote().replace("| Thesis | 5 | 5 |  |", "| Thesis | 5 | 5 | 4 |");
		const old = renderGradingNote({ rubric, submission: alice, result: summarize(messy, 2, true, 3), model: "qwen3.5:9b", date: "2026-11-07", comments: { tone: "brief", includeQuotes: false }, previousScores: new Map([["Thesis", 4]]), previousNote: base });
		for (const line of ["- 2 quotes the model offered were not found", "- The submission was longer", "- Not scored by the model: Mechanics.", "- Thesis: Score 7 was outside", "- Thesis: No justification in the reply.", "- Evidence: No numeric score", "carried over from the previous grading note", 'kept under "Earlier comments"']) {
			expect(old).toContain(line);
		}
		const fresh = renderGradingNote({ rubric, submission: alice, result: summarize(firstResults(), 0, false, 1), model: "qwen3.5:9b", date: "2026-11-08", comments: { tone: "brief", includeQuotes: false }, previousNote: old });
		for (const stale of ["2026-11-07 in 3 model calls", "were not found verbatim", "longer than the context window", "Not scored by the model: Mechanics", "was outside", "No justification in the reply", "No numeric score"]) {
			expect(fresh).not.toContain(stale);
		}
		expect(count(fresh, "carried over from the previous grading note")).toBe(1);
		expect(count(fresh, 'kept under "Earlier comments"')).toBe(1);
		expect(count(fresh, "- Graded by ")).toBe(1);
	});
});

describe("two submissions with the same file name", () => {
	it("does not replace the first one's grading note, with its typed scores, by the second one's grading", async () => {
		const first = makeSubmission("alice", STRONG_ESSAY, "Section A/alice.md");
		const second = makeSubmission("alice", WEAK_ESSAY, "Section B/alice.md");
		const noteOfFirst = firstNote(first).replace("| Thesis | 5 | 5 |  |", "| Thesis | 5 | 5 | 5 |");
		const vault = new FakeVault({ "Section A/alice.md": STRONG_ESSAY, "Section B/alice.md": WEAK_ESSAY, [PATH]: noteOfFirst });
		await expect(grade(vault, rubric, second)).rejects.toThrow(/Section A\/alice\.md/);
		expect(await vault.read(PATH)).toBe(noteOfFirst);
	});

	it("still re-grades a submission whose file was moved or renamed since", async () => {
		const moved = makeSubmission("alice", STRONG_ESSAY, "Essays 2026/alice.md");
		const vault = new FakeVault({ "Essays 2026/alice.md": STRONG_ESSAY, [PATH]: firstNote().replace("| Thesis | 5 | 5 |  |", "| Thesis | 5 | 5 | 4.5 |") });
		await grade(vault, rubric, moved);
		const note = await vault.read(PATH);
		expect(note).toContain("source: Essays 2026/alice.md");
		expect(note).toContain("| Thesis | 4 | 5 | 4.5 |");
	});
});
