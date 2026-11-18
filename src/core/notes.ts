/**
 * The grading note: one per submission under `<grading folder>/<rubric>/<submission>.md`.
 * Frontmatter for the grade book, a scores table with an empty "Your score" column the
 * grader fills in, the evidence quotes, draft comments, and the validation notes. The
 * parser reads the table back (including "Your score") so the grade book and re-grading
 * can use what the grader typed.
 */

import { draftComment, type CommentOptions } from "./comments";
import { parseFrontmatter, renderFrontmatter } from "./frontmatter";
import type { GradingResult } from "./grading";
import { findCriterion, normalizeName, type Rubric } from "./rubric";
import { escapeCell, formatNumber, type Submission } from "./text";
import { joinPath, safeFileName } from "./vault";

export const BANNER = "Draft by a local model. Scores are proposals until you fill in 'your score'.";

export interface GradingNoteInput {
	rubric: Rubric;
	submission: Submission;
	result: GradingResult;
	model: string;
	/** YYYY-MM-DD */
	date: string;
	comments: CommentOptions;
	/** "Your score" values from a previous grading note, carried over by criterion name. */
	previousScores?: Map<string, number>;
	/**
	 * Content of the grading note this one replaces. What the grader typed in it is kept: the
	 * "Your score" cells as typed, the lines under "Grading notes" the plugin did not write, and
	 * its comments (under "Earlier comments", unless they equal the new drafts).
	 */
	previousNote?: string;
}

const COMMENTS_INTRO = "_Drafts to the student, written from the justifications. Edit freely; they never mention scores._";
export const EARLIER_HEADING = "Earlier comments";
const EARLIER_INTRO = "_Comments of the notes that re-grading replaced, newest first, kept in case you had edited them. Delete what you no longer need._";
/** The `##` sections a grading note is made of, in order. */
const NOTE_SECTIONS = ["Scores", "Evidence", "Comments", "Grading notes", EARLIER_HEADING];

/** The lines under `## heading` up to the next of the note's own sections (a `##` the grader added stays inside). */
function sectionBody(content: string, heading: string): string {
	const lines = content.split(/\r?\n/);
	const is = (line: string, h: string): boolean => line.trimEnd() === `## ${h}`;
	const start = lines.findIndex((l) => is(l, heading));
	if (start < 0) return "";
	const next = lines.findIndex((l, i) => i > start && NOTE_SECTIONS.some((h) => h !== heading && is(l, h)));
	return lines.slice(start + 1, next < 0 ? lines.length : next).join("\n");
}

/** What a re-grade must not throw away: the previous comments (when they differ from the new drafts) and what earlier re-grades kept. */
function earlierComments(previous: string, fresh: string, date: string): string {
	const without = (body: string, intro: string): string =>
		body
			.split("\n")
			.filter((l) => l.trim() !== intro)
			.join("\n")
			.trim();
	const parts: string[] = [];
	const old = without(sectionBody(previous, "Comments"), COMMENTS_INTRO);
	if (old && old !== fresh.trim()) parts.push(`**Replaced by the re-grade on ${date}**\n\n${old}`);
	const kept = without(sectionBody(previous, EARLIER_HEADING), EARLIER_INTRO);
	if (kept) parts.push(kept);
	return parts.join("\n\n");
}

/**
 * Every line the plugin itself writes under "Grading notes". On a re-grade these are written
 * anew; any other line found in that section is the grader's and is kept. A line added to
 * `renderGradingNote` needs its pattern here, or re-grading would keep a stale copy of it.
 */
const GENERATED_NOTES = [
	/^- Graded by .+ on \d{4}-\d{2}-\d{2} in \d+ model calls?; nothing left this machine\.$/,
	/^- \d+ quotes? the model offered (?:was|were) not found verbatim in the submission and (?:was|were) dropped\.$/,
	/^- The submission was longer than the context window; the end was cut before grading\. Raise the context size in settings and re-grade for a full read\.$/,
	/^- Not scored by the model: .+\. Score these by hand\.$/,
	/^- .+: (?:No numeric score in the reply; set to 0\.|Score \S+ was outside \S+; clamped to \S+\.|No justification in the reply\.)$/,
	/^- "Your score" values were carried over from the previous grading note\.$/,
	/^- The comments of the note this grading replaced are kept under "Earlier comments"\.$/,
];

/** What the grader typed under "Grading notes" of the replaced note: every line there that the plugin did not write. */
function typedGradingNotes(previous: string): string {
	return sectionBody(previous, "Grading notes")
		.split("\n")
		.filter((l) => !GENERATED_NOTES.some((re) => re.test(l.trimEnd())))
		.join("\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.trimEnd();
}

/** The "Your score" cells of the replaced note as they were typed, empty ones left out; `total` is the Total row's cell. */
function typedScores(previous: string): { rows: { criterion: string; text: string }[]; total: string } {
	const rows: { criterion: string; text: string }[] = [];
	let total = "";
	for (const cells of scoreTableCells(parseFrontmatter(previous).body) ?? []) {
		const name = cells[0].replace(/\*+/g, "").trim();
		const text = cells[3];
		if (!name || !text) continue;
		if (/^total$/i.test(name)) total = text;
		else rows.push({ criterion: name, text });
	}
	return { rows, total };
}

/**
 * The vault path of the file a grading note was written for (its `source` property, without
 * the "(first 3 of 9 pages)" remark a long PDF gets); "" when the note does not say.
 */
export function gradedSource(content: string): string {
	const { data } = parseFrontmatter(content);
	return typeof data.source === "string" ? sourcePath(data.source) : "";
}

export function sourcePath(source: string): string {
	return source.replace(/ \(first \d+ of \d+ pages\)$/, "").trim();
}

export function gradingNotePath(gradingFolder: string, rubricName: string, submissionName: string): string {
	return joinPath(gradingFolder, safeFileName(rubricName), `${safeFileName(submissionName)}.md`);
}

export function gradingFolderFor(gradingFolder: string, rubricName: string): string {
	return joinPath(gradingFolder, safeFileName(rubricName));
}

export function renderGradingNote(input: GradingNoteInput): string {
	const { rubric, submission, result } = input;
	const out: string[] = [];
	out.push(
		renderFrontmatter({
			rubric: rubric.name,
			submission: submission.name,
			source: submission.source,
			total_proposed: formatNumber(result.totalProposed),
			total_max: formatNumber(result.totalMax),
			status: "draft",
			graded: input.date,
			model: input.model,
		}),
	);
	out.push("");
	out.push(`> [!warning] ${BANNER}`);
	out.push("");
	out.push("## Scores");
	out.push("");
	out.push("| Criterion | Proposed | Max | Your score | Justification |");
	out.push("|---|---|---|---|---|");
	// "Your score" is the grader's text. From the replaced note it is carried over as it was typed
	// ("4 (late)", "see me"), to the criterion of the same name whatever its case, emphasis or
	// punctuation. A typed cell whose criterion is no longer in the rubric is written down below.
	const typed = input.previousNote ? typedScores(input.previousNote) : { rows: [], total: "" };
	const taken = new Set<number>();
	let carried = 0;
	for (const r of result.results) {
		const key = normalizeName(r.criterion);
		const at = typed.rows.findIndex((t, i) => !taken.has(i) && normalizeName(t.criterion) === key);
		const prev = input.previousScores?.get(r.criterion);
		let yours = "";
		if (at >= 0) {
			taken.add(at);
			yours = escapeCell(typed.rows[at].text);
		} else if (prev !== undefined) yours = formatNumber(prev);
		if (yours) carried++;
		out.push(`| ${escapeCell(r.criterion)} | ${r.proposed === null ? "" : formatNumber(r.proposed)} | ${formatNumber(r.max)} | ${yours} | ${escapeCell(r.justification)} |`);
	}
	const orphans = typed.rows.filter((_, i) => !taken.has(i));
	out.push(`| **Total** | ${formatNumber(result.totalProposed)} | ${formatNumber(result.totalMax)} | ${typed.total ? `${escapeCell(typed.total)} ` : ""}| |`);
	out.push("");
	out.push("## Evidence");
	out.push("");
	for (const r of result.results) {
		out.push(`### ${r.criterion}`);
		out.push("");
		if (r.quotes.length === 0) out.push(r.proposed === null ? "_Not scored by the model._" : "_No verbatim evidence was found for this criterion._");
		for (const q of r.quotes) out.push(`> "${q.text.replace(/\r?\n/g, " ")}"${q.location ? ` — ${q.location}` : ""}`);
		out.push("");
	}
	const comments: string[] = [];
	for (const r of result.results) {
		comments.push(`### ${r.criterion}`);
		comments.push("");
		comments.push(draftComment(r, findCriterion(rubric.criteria, r.criterion), input.comments));
		comments.push("");
	}
	const earlier = input.previousNote ? earlierComments(input.previousNote, comments.join("\n"), input.date) : "";
	out.push("## Comments");
	out.push("");
	out.push(COMMENTS_INTRO);
	out.push("");
	out.push(...comments);
	out.push("## Grading notes");
	out.push("");
	out.push(`- Graded by ${input.model} on ${input.date} in ${result.calls} model call${result.calls === 1 ? "" : "s"}; nothing left this machine.`);
	if (result.droppedQuotes) out.push(`- ${result.droppedQuotes} quote${result.droppedQuotes === 1 ? "" : "s"} the model offered ${result.droppedQuotes === 1 ? "was" : "were"} not found verbatim in the submission and ${result.droppedQuotes === 1 ? "was" : "were"} dropped.`);
	if (result.truncated) out.push("- The submission was longer than the context window; the end was cut before grading. Raise the context size in settings and re-grade for a full read.");
	if (result.missingCriteria.length) out.push(`- Not scored by the model: ${result.missingCriteria.join(", ")}. Score these by hand.`);
	for (const r of result.results) {
		for (const f of r.flags) {
			if (/not found in the submission|Not scored by the model/.test(f)) continue;
			out.push(`- ${r.criterion}: ${f}`);
		}
	}
	if (carried) out.push("- \"Your score\" values were carried over from the previous grading note.");
	if (earlier) out.push(`- The comments of the note this grading replaced are kept under "${EARLIER_HEADING}".`);
	// Not one of GENERATED_NOTES: the next re-grade finds these lines as the grader's and keeps them.
	for (const o of orphans) out.push(`- "Your score" typed for ${o.criterion.replace(/\s+/g, " ")}, which is no longer a criterion of the rubric: ${escapeCell(o.text)}`);
	out.push("");
	const typedNotes = input.previousNote ? typedGradingNotes(input.previousNote) : "";
	if (typedNotes) {
		out.push(typedNotes);
		out.push("");
	}
	if (earlier) {
		out.push(`## ${EARLIER_HEADING}`);
		out.push("");
		out.push(EARLIER_INTRO);
		out.push("");
		out.push(earlier);
		out.push("");
	}
	return out.join("\n");
}

// ---------------------------------------------------------------- reading back

export interface ScoreRow {
	criterion: string;
	proposed: number | null;
	max: number;
	yourScore: number | null;
	justification: string;
}

export interface GradingNoteSummary {
	rubric: string;
	submission: string;
	status: string;
	totalProposed: number;
	totalMax: number;
	rows: ScoreRow[];
	/** Sum of "Your score" when every row has one; null otherwise. */
	finalTotal: number | null;
	/** True when every criterion has a "Your score". */
	complete: boolean;
}

/** Reads a grading note; null when the note is not one (no Scores table). */
export function parseGradingNote(content: string): GradingNoteSummary | null {
	const { data, body } = parseFrontmatter(content);
	const rows = parseScoresTable(body);
	if (!rows) return null;
	const totalMax = rows.reduce((s, r) => s + r.max, 0);
	const totalProposed = Math.round(rows.reduce((s, r) => s + (r.proposed ?? 0), 0) * 100) / 100;
	const complete = rows.length > 0 && rows.every((r) => r.yourScore !== null);
	const finalTotal = complete ? Math.round(rows.reduce((s, r) => s + (r.yourScore ?? 0), 0) * 100) / 100 : null;
	return {
		rubric: typeof data.rubric === "string" ? data.rubric : "",
		submission: typeof data.submission === "string" ? data.submission : "",
		status: typeof data.status === "string" ? data.status : "draft",
		totalProposed,
		totalMax,
		rows,
		finalTotal,
		complete,
	};
}

/** The cells of every row of the Scores table (the Total row included); null when the note has no such table. */
function scoreTableCells(body: string): string[][] | null {
	const lines = body.split(/\r?\n/);
	const start = lines.findIndex((l) => /^\|\s*criterion\s*\|\s*proposed\s*\|\s*max\s*\|\s*your score\s*\|/i.test(l));
	if (start < 0) return null;
	const rows: string[][] = [];
	for (let i = start + 2; i < lines.length && lines[i].trim().startsWith("|"); i++) {
		const cells = splitCells(lines[i]);
		if (cells.length >= 4) rows.push(cells);
	}
	return rows;
}

function parseScoresTable(body: string): ScoreRow[] | null {
	const table = scoreTableCells(body);
	if (!table) return null;
	const rows: ScoreRow[] = [];
	for (const cells of table) {
		const name = cells[0].replace(/\*+/g, "").trim();
		if (!name || /^total$/i.test(name)) continue;
		rows.push({
			criterion: name,
			proposed: parseScoreCell(cells[1]),
			max: parseScoreCell(cells[2]) ?? 0,
			yourScore: parseScoreCell(cells[3]),
			justification: cells[4] ?? "",
		});
	}
	return rows;
}

/** "4", "4.5", "4/5", "4 pts" → 4; empty or non-numeric → null. */
export function parseScoreCell(s: string): number | null {
	const m = /-?\d+(?:\.\d+)?/.exec(s.replace(/\*+/g, ""));
	return m ? Number(m[0]) : null;
}

function splitCells(line: string): string[] {
	let s = line.trim();
	if (s.startsWith("|")) s = s.slice(1);
	if (s.endsWith("|")) s = s.slice(0, -1);
	const cells: string[] = [];
	let cur = "";
	for (let i = 0; i < s.length; i++) {
		if (s[i] === "\\" && s[i + 1] === "|") {
			cur += "|";
			i++;
		} else if (s[i] === "|") {
			cells.push(cur.trim());
			cur = "";
		} else cur += s[i];
	}
	cells.push(cur.trim());
	return cells;
}

/** The grader's "Your score" entries by criterion, for carrying over on a re-grade. */
export function yourScoresOf(summary: GradingNoteSummary | null): Map<string, number> {
	const map = new Map<string, number>();
	for (const r of summary?.rows ?? []) if (r.yourScore !== null) map.set(r.criterion, r.yourScore);
	return map;
}

// ---------------------------------------------------------------- sections

/** Replaces the body of `## heading` (to the next `##` or higher), or appends the section. */
export function replaceSection(content: string, heading: string, body: string): string {
	const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const re = new RegExp(`^##\\s+${escaped}\\s*$`, "m");
	const m = re.exec(content);
	const section = `## ${heading}\n\n${body.trim()}\n`;
	if (!m) {
		const sep = content.endsWith("\n\n") ? "" : content.endsWith("\n") ? "\n" : "\n\n";
		return content + sep + section;
	}
	const after = content.slice(m.index + m[0].length);
	const next = /^#{1,2}\s+\S/m.exec(after);
	const tail = next ? after.slice(next.index) : "";
	return content.slice(0, m.index) + section + (tail ? "\n" + tail : "");
}
