/** Minimal shape shared by Pi's loaded prompt templates. */
export type QqPromptTemplate = {
  name: string;
  description?: string;
  argumentHint?: string;
  content: string;
  filePath?: string;
};

export type ExpandedPromptTemplate = {
  template: QqPromptTemplate;
  text: string;
};

/** Pi-compatible shell-like argument parsing for template commands. */
export function parseTemplateArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: string | null = null;
  let quoteStart = 0;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quote) {
      if (char === "\\" && input[index + 1] === quote) {
        current += quote;
        index++;
      } else if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
    } else if ((char === '"' || char === "'") && !hasToken) {
      quote = char;
      quoteStart = index;
      hasToken = true;
    } else if (/\s/.test(char)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
    } else {
      current += char;
      hasToken = true;
    }
    // Match Pi: an unclosed quote stays literal and parsing restarts at it.
    if (quote && index === input.length - 1) {
      quote = null;
      current = input[quoteStart];
      index = quoteStart;
    }
  }
  if (hasToken) args.push(current);
  return args;
}

/** Apply Pi's positional, default and argument-slice substitutions once. */
export function substituteTemplateArgs(content: string, args: string[]): string {
  const allArgs = args.join(" ");
  return content.replace(/\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g, (_match, defaultTarget, defaultValue, sliceStart, sliceLength, simple) => {
    if (defaultTarget) {
      const value = defaultTarget === "@" || defaultTarget === "ARGUMENTS" ? allArgs : args[Number(defaultTarget) - 1];
      return value || defaultValue;
    }
    if (sliceStart) {
      let start = Number(sliceStart) - 1;
      if (start < 0) start = 0;
      if (sliceLength) return args.slice(start, start + Number(sliceLength)).join(" ");
      return args.slice(start).join(" ");
    }
    if (simple === "ARGUMENTS" || simple === "@") return allArgs;
    return args[Number(simple) - 1] ?? "";
  });
}

/** Resolve a slash command against Pi-loaded templates, with exact-name matching. */
export function expandPromptTemplate(input: string, templates: QqPromptTemplate[]): ExpandedPromptTemplate | null {
  if (!input.startsWith("/")) return null;
  const match = input.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  const template = templates.find((item) => item.name === match[1]);
  if (!template) return null;
  return { template, text: substituteTemplateArgs(template.content, parseTemplateArgs(match[2] || "")) };
}
