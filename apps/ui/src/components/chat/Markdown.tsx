import { type ReactNode, useMemo } from "react";
import { type LinkedInline, linkCardIds } from "../../lib/card-link";
import { type Block, type Inline, parseMarkdown, parsePlain } from "../../lib/markdown";
import { CardAnchor, type CardLinking, useCardLinking } from "../CardLink";
import { CopyButton } from "./CopyButton";

/*
 * Turns the parsed tree into elements: message text only ever reaches React as text, never as HTML. The tree is
 * static for one message, so positions are stable keys.
 */

const inline = (nodes: Inline[], linking: CardLinking | null): ReactNode[] =>
  rendered(linking ? linkCardIds(nodes, linking.exists) : nodes, linking);

const rendered = (nodes: (Inline | LinkedInline)[], linking: CardLinking | null): ReactNode[] =>
  nodes.map((node, i) => inlineNode(node, i, linking));

function inlineNode(node: Inline | LinkedInline, i: number, linking: CardLinking | null): ReactNode {
  const key = `${i}-${node.type}`;
  switch (node.type) {
    case "text":
      return node.text;
    case "card":
      return linking ? <CardAnchor key={key} linking={linking} id={node.id} /> : node.id;
    case "code":
      return <code key={key}>{node.text}</code>;
    case "strong":
      return <strong key={key}>{rendered(node.children, linking)}</strong>;
    case "em":
      return <em key={key}>{rendered(node.children, linking)}</em>;
    case "link":
      return (
        <a key={key} href={node.href} target="_blank" rel="noopener noreferrer">
          {rendered(node.children, null)}
        </a>
      );
  }
}

const BOROS_LABELS: Record<string, string> = {
  "boros-action": "Requested an action",
  "boros-report": "Card report",
};

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  // A questions block still in the text was not accepted by the heart: it stays readable (ADR 0021).
  if (lang.startsWith("boros-") && lang !== "boros-questions")
    return (
      <details className="my-2 rounded-lg border border-border px-3 py-2 text-sm">
        <summary className="cursor-pointer text-muted hover:text-hover transition-colors">
          {BOROS_LABELS[lang] ?? "Review verdict"}
        </summary>
        <div aria-live="off" className="code-copy flex justify-end">
          <CopyButton text={code} name="code" />
        </div>
        <pre>{code}</pre>
      </details>
    );
  return (
    <figure className="code-block">
      {lang && <figcaption>{lang}</figcaption>}
      <pre>
        <code>{code}</code>
      </pre>
      <div aria-live="off" className="code-copy">
        <CopyButton text={code} name="code" />
      </div>
    </figure>
  );
}

const blocks = (nodes: Block[], linking: CardLinking | null): ReactNode[] =>
  nodes.map((node, i) => blockNode(node, i, linking));

function blockNode(node: Block, i: number, linking: CardLinking | null): ReactNode {
  const key = `${i}-${node.type}`;
  switch (node.type) {
    case "paragraph":
      return <p key={key}>{inline(node.children, linking)}</p>;
    case "heading": {
      // The page's own title is the h1: a message's headings start below it.
      const Tag = `h${Math.min(node.level + 1, 6)}` as "h2" | "h3" | "h4" | "h5" | "h6";
      return (
        <Tag key={key} data-level={node.level}>
          {inline(node.children, linking)}
        </Tag>
      );
    }
    case "code":
      return <CodeBlock key={key} lang={node.lang} code={node.code} />;
    case "quote":
      return <blockquote key={key}>{blocks(node.children, linking)}</blockquote>;
    case "list": {
      const items = node.items.map((item, n) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static parse of one message
        <li key={n}>{blocks(item, linking)}</li>
      ));
      return node.ordered ? (
        <ol key={key} start={node.start}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
  }
}

/** A message's text: markdown for replies, or exactly as typed (`plain`) apart from fenced blocks. */
export function Markdown({ text, plain = false }: { text: string; plain?: boolean }) {
  const tree = useMemo(() => (plain ? parsePlain(text) : parseMarkdown(text)), [text, plain]);
  const linking = useCardLinking();
  return <div className="prose-chat">{blocks(tree, linking)}</div>;
}
