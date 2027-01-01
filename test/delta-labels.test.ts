// Every rule the settings list has a revision-delta row with the same name, so a new rule
// can't be left out of "Since you opened this note" (doubled words once was).
import assert from "node:assert/strict";
import { RULE_LABELS } from "../src/settings";
import { diffSnapshots, snapshot } from "../src/core/delta.mjs";

const empty = snapshot({ words: 0, grade: 0, flesch: 0, avgSentenceWords: 0, counts: {} } as never);
const rows = diffSnapshots(empty, empty);
for (const rule of RULE_LABELS) {
	const row = rows.find((r) => r.key === rule.id);
	assert.ok(row, `rule "${rule.id}" has no delta row`);
	assert.equal(row.label, rule.name, `rule "${rule.id}" is named differently in the delta`);
}

console.log("delta-labels: ok");

// The ignore menu reads `marked as <one>`: every rule needs its own singular, with the right article.
for (const rule of RULE_LABELS) {
	assert.match(rule.one, /^(a [^aeiou]|an [aeiou])/i, `${rule.id}: "${rule.one}"`);
}
assert.equal(RULE_LABELS.find((rule) => rule.id === "passive")?.one, "a passive phrase");
