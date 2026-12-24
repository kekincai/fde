/**
 * Node has no HTMLRewriter (a Workers global). This stand-in understands only what the single-page
 * parser asks for: the text of <title>, and attributes of <meta> / <time> elements matched by
 * `tag[attribute="value"]` or `tag[attribute]`. Listing pages (link extraction) are not covered.
 */
type Handlers = {
  element?: (element: { getAttribute(name: string): string | null }) => void;
  text?: (chunk: { text: string }) => void;
};

function attributes(tag: string): Map<string, string> {
  return new Map([...tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((match) => [match[1], match[2]]));
}

class PageOnlyHTMLRewriter {
  private readonly rules: Array<{ selector: string; handlers: Handlers }> = [];

  on(selector: string, handlers: Handlers): this {
    this.rules.push({ selector, handlers });
    return this;
  }

  transform(response: Response): Response {
    const rules = this.rules;
    return new Response(new ReadableStream({
      async start(controller) {
        const html = await response.text();
        for (const { selector, handlers } of rules) {
          const [, tag, attribute, value] = selector.match(/^(\w+)(?:\[([\w:-]+)(?:="([^"]*)")?\])?$/) ?? [];
          if (!tag) throw new Error(`the test HTMLRewriter does not support the selector ${selector}`);
          for (const match of html.matchAll(new RegExp(`<${tag}\\b([^>]*)>(?:([^<]*)</${tag}>)?`, 'gi'))) {
            const found = attributes(match[1]);
            if (attribute && (!found.has(attribute) || (value !== undefined && found.get(attribute) !== value))) continue;
            handlers.element?.({ getAttribute: (name) => found.get(name) ?? null });
            if (match[2]) handlers.text?.({ text: match[2] });
          }
        }
        controller.enqueue(new TextEncoder().encode(html));
        controller.close();
      }
    }));
  }
}

export function installPageOnlyHTMLRewriter(): void {
  (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter ??= PageOnlyHTMLRewriter;
}
