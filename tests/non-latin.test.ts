import { describe, expect, it } from "vitest";
import { parseGradingReply } from "../src/core/grading";
import { normalizeName, parseRubric, precheckRubric } from "../src/core/rubric";
import { makeSubmission } from "../src/core/text";

// The table template with the example criteria replaced by a grader who does not write in English.
const RUBRIC = `---
total: 20
---
# Эссе

| Criterion | Points | Description |
|---|---|---|
| Тезис | 5 | Чёткий тезис в начале текста. |
| Доказательства | 10 | Утверждения подкреплены источниками. |
| 语法 | 5 | 语法和拼写不影响阅读。 |
`;

describe("criterion names that are not written in Latin letters", () => {
	it("keeps every criterion of the rubric instead of folding them into the first one", () => {
		const rubric = parseRubric(RUBRIC, "Эссе");
		expect(rubric.criteria.map((c) => c.name)).toEqual(["Тезис", "Доказательства", "语法"]);
		expect(rubric.criteria.map((c) => c.maxPoints)).toEqual([5, 10, 5]);
		expect(rubric.totalMax).toBe(20);
		expect(precheckRubric(rubric)).toEqual([]);
	});

	it("matches the model's reply to those criteria", () => {
		const rubric = parseRubric(RUBRIC, "Эссе");
		const submission = makeSubmission("анна", "Удалённая работа повышает производительность.\n\nBloom (2015) нашёл рост на 13%.", "Работы/анна.md");
		const reply = JSON.stringify({
			criteria: [
				{ criterion: "Тезис", score: 4, justification: "Тезис есть.", evidence: [{ quote: "Удалённая работа повышает производительность", location: "" }] },
				{ criterion: "Доказательства", score: 7, justification: "Один источник.", evidence: [] },
				{ criterion: "语法", score: 5, justification: "没有错误。", evidence: [] },
			],
		});
		const { results } = parseGradingReply(reply, rubric.criteria, submission);
		expect(results.map((r) => r.proposed)).toEqual([4, 7, 5]);
	});

	it("still treats case, emphasis, punctuation and the two ways of writing an accent as the same name", () => {
		expect(normalizeName("**Use of Evidence:**")).toBe("use of evidence");
		expect(normalizeName("Qualité")).toBe(normalizeName("Qualité"));
		expect(normalizeName("Тезис")).not.toBe(normalizeName("Доказательства"));
	});
});
