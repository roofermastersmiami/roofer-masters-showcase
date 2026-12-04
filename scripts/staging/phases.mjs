export function getPrerequisiteJournal(journal) {
  if (!journal || !Array.isArray(journal.entries)) {
    throw new Error("Drizzle staging journal is missing its migration entries.");
  }
  const entries=journal.entries.filter(entry=>entry.idx<=41);
  if (entries.length!==42||entries.at(-1)?.tag!=="0041_company_permit_qualifier_settings") {
    throw new Error("Staging bootstrap migration boundary is unexpected; refusing partial replay.");
  }
  return {...journal,entries};
}
