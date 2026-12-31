/** Output-language instructions appended to explainer and answer system prompts. */

const LANGUAGE_NAMES = Object.freeze({
  zh: { name: "Simplified Chinese with Chinese punctuation", native: "Chinese" },
  en: { name: "English", native: "English" },
});

/**
 * Returns the paragraph to append to a system prompt, or "" for `auto`/missing/unknown.
 * @param {unknown} language
 * @param {{ explainer?: boolean, zhLength?: string }} [options]
 */
export function outputLanguageInstruction(language, { explainer = false, zhLength } = {}) {
  if (language !== "zh" && language !== "en") return "";
  const entry = LANGUAGE_NAMES[language];
  const lines = [
    "",
    "",
    `Output language: write the entire response in ${entry.name}, including the ${explainer ? "# heading" : "TITLE line"}, section headings, prose, and diagram labels, regardless of the language of the question, source document, ancestors, or notes. Keep code, identifiers, commands, formulas, and proper nouns without a common ${entry.native} form as they are.`,
  ];
  if (explainer && language === "zh") lines.push(zhLength ?? "Length override: instead of 500-900 words, aim for about 800-1,600 Chinese characters.");
  return lines.join("\n");
}
