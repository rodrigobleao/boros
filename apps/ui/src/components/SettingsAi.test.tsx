import { ROLES, type RuntimeHealth, type Settings } from "@boros/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ACTION_LABELS } from "../lib/models";
import { SettingsAi, type SettingsAiProps } from "./SettingsAi";

const runtimes: Settings["runtimes"] = {
  claude: {
    enabled: true,
    tiers: { reasoning: "opus", standard: "sonnet", fast: "haiku" },
    models: ["fable"],
  },
  codex: { enabled: false, tiers: { reasoning: "default", standard: "default", fast: "default" } },
  fake: { enabled: false, tiers: { reasoning: "fake", standard: "fake", fast: "fake" } },
};

/** Settings that name only tiers, as before models could be chosen per action. */
const roles = Object.fromEntries(
  ROLES.map((r) => [r, [{ runtime: "claude", tier: "standard" }]]),
) as Settings["roles"];

const tool: RuntimeHealth = {
  runtime: "claude",
  enabled: true,
  state: "ready",
  loggedIn: true,
  isolated: true,
  version: "2.0.0",
  detail: "Claude Code found",
  models: ["fable", "opus", "sonnet", "haiku"],
};

function render(over: Partial<SettingsAiProps> = {}): string {
  return renderToStaticMarkup(
    <SettingsAi
      runtimes={runtimes}
      roles={roles}
      health={[
        tool,
        { ...tool, runtime: "codex", state: "logged_out", loggedIn: false, models: ["default"] },
      ]}
      healthError={null}
      overridden={() => false}
      onEnable={() => {}}
      onRoles={() => {}}
      onReset={() => {}}
      extraModels={() => null}
      {...over}
    />,
  );
}

/** The markup of one tool or action row. */
function row(html: string, attribute: string): string {
  const from = html.indexOf(attribute);
  const next = html.slice(from + 1).search(/data-(tool|action)=/);
  return html.slice(from, next === -1 ? undefined : from + 1 + next);
}

describe("the AI tab", () => {
  it("has the Tools and Models per action sections", () => {
    const html = render();
    expect(html).toContain(">Tools</h3>");
    expect(html).toContain(">Models per action</h3>");
  });

  it("shows each tool's switch, login, health and models", () => {
    const claude = row(render(), 'data-tool="claude"');
    expect(claude).toContain('aria-label="claude enabled"');
    expect(claude).toContain("logged in · healthy");
    expect(claude).toContain("Models: fable, opus, sonnet, haiku");
    const codex = row(render(), 'data-tool="codex"');
    expect(codex).toContain(">off</span>");
    expect(codex).toContain("not logged in");
  });

  it("shows a row for every action with the model in force and an effort choice", () => {
    const html = render();
    for (const role of ROLES) {
      const action = row(html, `data-action="${role}"`);
      expect(action).toContain(ACTION_LABELS[role]);
      expect(action).toContain("In force: sonnet (claude)");
      expect(action).toContain(`aria-label="${role} effort"`);
      expect(action).toContain('<option value="sonnet" selected="">sonnet</option>');
    }
  });

  it("shows the chosen model and effort", () => {
    const judge = row(
      render({
        roles: {
          ...roles,
          judge: [{ runtime: "claude", tier: "reasoning", model: "fable", effort: "high" }],
        },
      }),
      'data-action="judge"',
    );
    expect(judge).toContain("In force: fable/high (claude)");
    expect(judge).toContain('<option value="high" selected="">high</option>');
  });

  it("shows no tiers", () => {
    expect(render()).not.toMatch(/tier|reasoning|standard/i);
  });

  it("offers a reset only for a changed action", () => {
    const html = render({ overridden: (role) => role === "judge" });
    expect(row(html, 'data-action="judge"')).toContain("Reset to default");
    expect(row(html, 'data-action="head"')).not.toContain("Reset to default");
  });

  it("stays usable while the tools are checked or when the check fails", () => {
    expect(render({ health: undefined })).toContain("checking…");
    const failed = render({ health: undefined, healthError: "offline" });
    expect(failed).toContain("Could not check the tools: offline");
    expect(failed).toContain('aria-label="claude enabled"');
  });
});
