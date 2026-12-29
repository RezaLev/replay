/** Reads CHANGELOG.md, the only place release notes are written. Pure, so tests/ can import it. */
export type Block = { type: 'text'; text: string } | { type: 'list'; items: string[] };
export interface Release {
  version: string;
  /** YYYY-MM-DD */
  date: string;
  title: string;
  /** Agent kit shipped with this version, only when the kit changed. */
  kit?: string;
  blocks: Block[];
}

const HEADING = /^## (\d+\.\d+\.\d+) \((\d{4}-\d{2}-\d{2})\): (.+)$/;

/** Supports what the file uses: "## 1.2.3 (YYYY-MM-DD): Judul", "Kit `<hash>`", "- " items and one-line paragraphs. */
export function parseChangelog(markdown: string): Release[] {
  const releases: Release[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const head = HEADING.exec(line);
    if (head) {
      releases.push({ version: head[1], date: head[2], title: head[3], blocks: [] });
      continue;
    }
    const release = releases.at(-1);
    if (!release || !line.trim()) continue; // the intro above the first version is for readers of the file
    const kit = /^Kit `([0-9a-f]{12})`$/.exec(line);
    const last = release.blocks.at(-1);
    if (kit) release.kit = kit[1];
    else if (!line.startsWith('- ')) release.blocks.push({ type: 'text', text: line });
    else if (last?.type === 'list') last.items.push(line.slice(2));
    else release.blocks.push({ type: 'list', items: [line.slice(2)] });
  }
  return releases;
}

/** Splits a line into plain, **bold** and `code` parts. */
export function inlineParts(text: string): { kind: 'text' | 'bold' | 'code'; text: string }[] {
  return text.split(/(`[^`]+`|\*\*.+?\*\*)/).filter(Boolean).map((part) => {
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) return { kind: 'code', text: part.slice(1, -1) };
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) return { kind: 'bold', text: part.slice(2, -2) };
    return { kind: 'text', text: part };
  });
}
