import type { Wiki } from "../lib/wiki";

/** A few starter pages on first run so the wiki isn't a blank screen. */
export async function seedIfEmpty(wiki: Wiki): Promise<boolean> {
  if ((await wiki.listPages()).length) return false;

  await wiki.createPage({
    title: "Home",
    tags: ["meta"],
    message: "Initial page",
    body: `# Welcome to your wiki

This is your home page — edit it to make it yours.

## How it works

- Link to a page with \`[[Page Title]]\`, or give it a label with \`[[Page Title|label]]\`.
- Links to pages that don't exist yet show in red. Click one to create it. They're also listed under **Wanted**.
- Every save keeps a revision. Open **History** on any page to see diffs or restore an older version.
- Nest pages under a parent to build the tree in the sidebar.
- Search with free text, or filter by tag: \`tag:adobe identity\`.

## Shortcuts

| Key | Action |
|---|---|
| ⌘K / Ctrl K | Jump to any page |
| E | Edit the current page |
| ⌘S / Ctrl S | Save while editing |

## Start here

- [[Wiki Syntax]]
- [[Inbox]]
`,
  });

  await wiki.createPage({
    title: "Wiki Syntax",
    parentSlug: "home",
    tags: ["meta"],
    message: "Initial page",
    body: `# Wiki syntax

Standard GitHub-flavored Markdown, plus wiki links.

- \`[[Home]]\` → [[Home]]
- \`[[Home|back home]]\` → [[Home|back home]]
- \`[[Some Future Page]]\` → [[Some Future Page]] (doesn't exist yet)

\`\`\`ts
// Code is left alone, so [[this]] isn't a link.
const audience = await aep.segments.create({ name: "High value" });
\`\`\`

- [ ] Task lists work
- [x] Like this

> Typing \`[[\` in the editor autocompletes page titles.
`,
  });

  await wiki.createPage({
    title: "Inbox",
    tags: ["meta"],
    message: "Initial page",
    body: `# Inbox

A scratchpad for quick notes. Move things into proper pages later.
`,
  });
  return true;
}
