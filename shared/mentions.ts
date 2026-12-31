/** Mentions in step replies: "@" followed by the full email of a person. Pure, used by the API and the player. */
export interface TextPart {
  text: string;
  /** Set when this part is a mention: the person's email as stored. */
  email?: string;
}

/** What may follow the email: "@a@x.co" is not a mention of a@x.co in "@a@x.community" or "@a@x.co.id". */
const END = /^(?:$|[^a-z0-9_.-]|[.-]+(?:$|[^a-z0-9_.-]))/;

/** Splits a text into plain parts and mentions of the given emails. The parts always join back to the same text. */
export function splitMentions(text: string, emails: readonly string[]): TextPart[] {
  const known = [...emails].sort((a, b) => b.length - a.length);
  const parts: TextPart[] = [];
  let from = 0;
  for (const m of text.matchAll(/@[^\s@]+@[^\s@]+/g)) {
    const at = m.index;
    if (at > 0 && /[\w.+-]/.test(text[at - 1])) continue;
    const candidate = m[0].slice(1).toLowerCase();
    const email = known.find((e) => candidate.startsWith(e.toLowerCase()) && END.test(candidate.slice(e.length)));
    if (!email) continue;
    if (at > from) parts.push({ text: text.slice(from, at) });
    from = at + 1 + email.length;
    parts.push({ text: text.slice(at, from), email });
  }
  if (from < text.length || !parts.length) parts.push({ text: text.slice(from) });
  return parts;
}

/** The given emails that the text mentions, each once. */
export function mentionedEmails(text: string, emails: readonly string[]): string[] {
  return [...new Set(splitMentions(text, emails).flatMap((p) => (p.email ? [p.email] : [])))];
}
