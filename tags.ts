export function uniqueTags(values: string[]) {
  const tags = new Map<string, string>();
  for (const value of values) {
    const tag = value.trim().replace(/^#+/, "").trim();
    if (tag && !tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
  }
  return [...tags.values()];
}
export function hashtags(title: string) {
  const found: string[] = [];
  const clean = title
    .replace(/(?:^|\s)#(\p{L}[\p{L}\p{N}_-]{0,39})(?=\s|$)/gu, (_, tag) => {
      found.push(tag);
      return "";
    })
    .trim();
  if (!clean || found.length > 12) return { title, tags: [] };
  return { title: clean, tags: uniqueTags(found) };
}
