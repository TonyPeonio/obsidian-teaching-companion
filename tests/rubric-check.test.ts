import { describe, expect, it } from "vitest";
import { parseRubric, precheckRubric } from "../src/core/rubric";
import { parseSuggestions, rubricCheckMessages, writeSuggestions } from "../src/core/rubric-check";
import { ESSAY_RUBRIC } from "./fakes";

const rubric = parseRubric(ESSAY_RUBRIC, "Essay rubric");

describe("rubric check", () => {
	it("builds a prompt that lists every criterion and asks for JSON", () => {
		const [system, user] = rubricCheckMessages(rubric);
		expect(system.content).toContain('{"suggestions":[');
		expect(user.content).toContain("Stated total: 20");
		expect(user.content).toContain("- Evidence (0 to 10 points)");
		expect(user.content).toContain("    1: Weak: no identifiable thesis.");
	});

	it("parses a JSON list, and falls back to bullet lines", () => {
		expect(parseSuggestions('{"suggestions":["Thesis and Evidence both reward argument quality.", "  "]}')).toEqual(["Thesis and Evidence both reward argument quality."]);
		expect(parseSuggestions("Here are my thoughts:\n- Mechanics has no observable levels to point at.\n2) Evidence could say how many sources count as enough.\n- ok")).toEqual([
			"Mechanics has no observable levels to point at.",
			"Evidence could say how many sources count as enough.",
		]);
		expect(parseSuggestions('{"suggestions":[]}')).toEqual([]);
	});

	it("writes checks and model suggestions under ## Suggestions, replacing an earlier run", () => {
		const note = ESSAY_RUBRIC.replace("| Mechanics | 5 | Grammar and spelling do not get in the way. |", "| Mechanics | 5 | |");
		const parsed = parseRubric(note, "Essay rubric");
		const issues = precheckRubric(parsed);
		const first = writeSuggestions(note, issues, ["Thesis and Evidence overlap on argument quality."], "qwen3.5:9b", "2026-11-07");
		expect(first).toContain("## Suggestions\n\n### Checks\n\n- **Mechanics**: Has no description; a grader cannot tell what to look for.\n\n### From the model (qwen3.5:9b, 2026-11-07)\n\n- Thesis and Evidence overlap on argument quality.");
		expect(parseRubric(first, "Essay rubric").criteria).toHaveLength(3);

		const second = writeSuggestions(first, [], null, null, "2026-11-08");
		expect(second.match(/## Suggestions/g)).toHaveLength(1);
		expect(second).toContain("- Every criterion has points and a description; points add up.");
		expect(second).toContain("_The model was not asked");
		expect(second).not.toContain("overlap on argument quality");
	});

	it("keeps what the grader typed below the suggestions when the check runs again", () => {
		const first = writeSuggestions(ESSAY_RUBRIC, [], ["Thesis and Evidence overlap on argument quality."], "qwen3.5:9b", "2026-11-07");
		// The section sits at the end of the note, so that is where a grader goes on typing.
		const edited = `${first}\nAsk the instructor whether late work loses points.\n\n### Method\n| Level | Points | Description |\n|---|---|---|\n| Excellent | 5 | Every step is reproducible from the text. |\n`;

		const second = writeSuggestions(edited, [], null, null, "2026-11-08");
		expect(second).toContain("Ask the instructor whether late work loses points.");
		expect(second).toContain("### Method\n| Level | Points | Description |\n|---|---|---|\n| Excellent | 5 | Every step is reproducible from the text. |");
		expect(second.match(/## Suggestions/g)).toHaveLength(1);
		expect(second).not.toContain("overlap on argument quality");
		expect(second).toContain("_The model was not asked");
		// A third run changes nothing but the block.
		expect(writeSuggestions(second, [], null, null, "2026-11-08")).toBe(second);
	});

	it("keeps a list the grader started below the suggestions, after a blank line", () => {
		const first = writeSuggestions("* Introduction (20 points)\n   * The problem and why it matters\n", [], ["Introduction does not say what counts as enough background."], "qwen3.5:9b", "2026-11-07");
		const edited = `${first}\n- Conclusion (10 points)\n`;
		const second = writeSuggestions(edited, [], [], "qwen3.5:9b", "2026-11-08");
		expect(second).toContain("- No overlap or unobservable description found.\n\n- Conclusion (10 points)\n");
		expect(second).not.toContain("enough background");
	});

	it("does not take a ## Suggestions line inside a code block for the section", () => {
		const note = "# Lab rubric\n\nThe check writes its section like this:\n\n```markdown\n## Suggestions\n```\n\n| Criterion | Points | Description |\n|---|---|---|\n| Method | 5 | Every step is reproducible. |\n| Results | 5 | Figures have units and captions. |\n";
		expect(parseRubric(note, "Lab rubric").criteria.map((c) => c.name)).toEqual(["Method", "Results"]);
		const out = writeSuggestions(note, [], [], "qwen3.5:9b", "2026-11-08");
		expect(out.startsWith(note)).toBe(true);
		expect(out).toContain("| Results | 5 | Figures have units and captions. |\n\n## Suggestions\n\n### Checks");
	});

	it("does not read an example table inside a code block as criteria", () => {
		const note = "# Lab rubric\n\nFormat reminder:\n\n```markdown\n| Criterion | Points | Description |\n|---|---|---|\n| Thesis | 5 | Example row. |\n```\n\n| Criterion | Points | Description |\n|---|---|---|\n| Method | 5 | Every step is reproducible. |\n";
		expect(parseRubric(note, "Lab rubric").criteria.map((c) => c.name)).toEqual(["Method"]);
	});

	it("writes a suggestion that came back with line breaks as one list item", () => {
		const out = writeSuggestions("| Criterion | Points | Description |\n|---|---|---|\n| Method | 5 | Reproducible. |\n", [], ["Method is broad:\nsay which steps must be given."], "m", "2026-11-08");
		expect(out).toContain("- Method is broad: say which steps must be given.");
	});
});
