import YAML from "yaml";

export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function parseFrontmatter(markdown: string): ParsedFrontmatter {
  const match = markdown.match(FRONTMATTER_RE);
  if (!match) {
    return {
      data: {},
      body: markdown,
      hasFrontmatter: false,
    };
  }

  try {
    const parsed = YAML.parse(match[1]);
    const data =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    return {
      data,
      body: markdown.slice(match[0].length),
      hasFrontmatter: true,
    };
  } catch {
    return {
      data: {},
      body: markdown.slice(match[0].length),
      hasFrontmatter: true,
    };
  }
}

export function serializeFrontmatter(
  data: Record<string, unknown>,
  body: string,
): string {
  const cleanData: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) {
      cleanData[key] = value;
    }
  }

  const trimmedBody = body.replace(/^\r?\n+/, "");
  if (Object.keys(cleanData).length === 0) {
    return trimmedBody;
  }

  const yamlStr = YAML.stringify(cleanData, { lineWidth: 0 }).trimEnd();
  return `---\n${yamlStr}\n---\n\n${trimmedBody}${trimmedBody.endsWith("\n") ? "" : "\n"}`;
}
