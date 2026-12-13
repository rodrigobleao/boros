import type { Card } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MouseEvent, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CardSelection } from "../lib/card-link";
import { CardAnchor, type CardLinking, CardLinks, CardRefLink, CardText, useCardLinking } from "./CardLink";
import { Markdown } from "./chat/Markdown";

// The tests run without a DOM or a router: the page's address and the modal's content stand in.
vi.mock("@tanstack/react-router", () => ({ useLocation: () => ({ pathname: "/p/app" }) }));
vi.mock("../lib/board-react", () => ({
  useOptimisticBoard: () => ({ board: null }),
  useBoardView: (_board: unknown, _project: string, cards: Card[] = []) => ({ cards }),
}));
vi.mock("./CardDetails", () => ({
  CardDetailsModal: ({ card }: { card: Card }) => <dialog open>modal of {card.id}</dialog>,
}));

let linking: CardLinking | null = null;
/** Hands the test what a link inside `CardLinks` is given. */
function Probe() {
  linking = useCardLinking();
  return null;
}

function render(children: ReactNode, selection = new CardSelection(), project: string | null = "app") {
  const qc = new QueryClient();
  qc.setQueryData(["cards", "app"], [{ id: "HEART-87", status: "ready" }]);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <CardLinks project={project} selection={selection}>
        {children}
      </CardLinks>
    </QueryClientProvider>,
  );
}

describe("card links", () => {
  it("links an existing card in a message, and not an unknown one or one in code", () => {
    const html = render(<Markdown text={"HEART-87, HEART-999, `HEART-87`"} />);
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="/p/app/board?card=HEART-87"');
    expect(html).toContain("<code>HEART-87</code>");
  });

  it("links an existing card in plain text", () => {
    expect(render(<CardText text="Blocked: HEART-87" />)).toContain('class="card-link">HEART-87</a>');
  });

  it("leaves ids as text where no project says whose they are", () => {
    expect(render(<CardText text="HEART-87" />, new CardSelection(), null)).toBe("HEART-87");
  });

  it("opens the card's modal when its link is clicked", () => {
    const selection = new CardSelection();
    expect(render(<Probe />, selection)).not.toContain("<dialog");
    if (!linking) throw new Error("no card linking provided");

    const anchor = CardAnchor({ linking, id: "HEART-87" });
    const preventDefault = vi.fn();
    anchor.props.onClick({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      currentTarget: null,
      preventDefault,
    } as unknown as MouseEvent<HTMLAnchorElement>);

    expect(preventDefault).toHaveBeenCalled();
    expect(render(<Probe />, selection)).toContain("modal of HEART-87");
  });
});

describe("a card link's text", () => {
  const link = (show: (id: string) => string): CardLinking => ({
    project: "app",
    exists: () => true,
    idOf: (ref) => ref,
    show,
    open: () => {},
  });

  it("shows the card as #number in a single-repo project and links by its id", () => {
    const anchor = CardAnchor({ linking: link((id) => id.replace(/^[^#]*/, "")), id: "web#12" });
    expect(anchor.props.children).toBe("#12");
    expect(anchor.props.href).toContain(encodeURIComponent("web#12"));
  });
});

describe("a card's reference on the board", () => {
  it("links to the card's issue", () => {
    const html = renderToStaticMarkup(<CardRefLink reference="#12" url="https://github.com/o/r/issues/12" />);
    expect(html).toContain('href="https://github.com/o/r/issues/12"');
    expect(html).toContain(">#12</a>");
  });

  it("is plain text for a card without an issue", () => {
    expect(renderToStaticMarkup(<CardRefLink reference="web#12" url={undefined} />)).toBe("web#12");
  });
});
