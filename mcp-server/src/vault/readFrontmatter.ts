import matter from "gray-matter";

/** Splits frontmatter from the body. gray-matter would run `---js` frontmatter as code, so that is refused. */
export function readFrontmatter(raw: string): { data: Record<string, unknown>; content: string } {
  const refuse = () => { throw new Error("JavaScript frontmatter is not supported."); };
  return matter(raw, { engines: { javascript: { parse: refuse, stringify: refuse } } });
}
