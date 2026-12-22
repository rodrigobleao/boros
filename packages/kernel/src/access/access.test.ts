import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { OrganizationIdSchema } from "../shared/ids.ts";
import {
  type Action,
  ActionSchema,
  EVERY_PROJECT,
  mayDo,
  type Principal,
  PrincipalSchema,
  RoleSchema,
} from "./access.ts";

const organizations = fc.constantFrom("acme", "rival", "third");
const projects = fc.constantFrom("shop", "blog", "site");
const roles = fc.constantFrom(...RoleSchema.options);
const actions = fc.constantFrom<Action>(...ActionSchema.options);
const grants = fc.array(fc.record({ project: fc.oneof(projects, fc.constant(EVERY_PROJECT)), role: roles }), {
  minLength: 1,
  maxLength: 5,
});
const principals: fc.Arbitrary<Principal> = fc
  .record({ organization: organizations, grants })
  .map((raw) => PrincipalSchema.parse({ ...raw, actor: { kind: "person", id: "ana" } }));
const places = fc.record(
  { organization: organizations.map((raw) => OrganizationIdSchema.parse(raw)), project: projects },
  { requiredKeys: ["organization"] },
);

const ana = (grantsOf: { project: string; role: string }[]) =>
  PrincipalSchema.parse({ actor: { kind: "person", id: "ana" }, organization: "acme", grants: grantsOf });
const acme = OrganizationIdSchema.parse("acme");

describe("what a principal may do", () => {
  it("is never anything in another organization, whatever it was granted in its own", async () => {
    await fc.assert(
      fc.property(principals, actions, places, (principal, action, place) => {
        if (place.organization !== principal.organization)
          expect(mayDo(principal, action, place)).toBe(false);
      }),
    );
  });

  it("only grows with a stronger role: what a viewer may do a requester may, and an admin too", async () => {
    await fc.assert(
      fc.property(principals, actions, places, (principal, action, place) => {
        const stronger = { viewer: "requester", requester: "admin", admin: "admin" } as const;
        const promoted = PrincipalSchema.parse({
          ...principal,
          grants: principal.grants.map((grant) => ({ ...grant, role: stronger[grant.role] })),
        });
        if (mayDo(principal, action, place)) expect(mayDo(promoted, action, place)).toBe(true);
      }),
    );
  });

  it("never grows by losing a grant", async () => {
    await fc.assert(
      fc.property(principals, actions, places, (principal, action, place) => {
        if (principal.grants.length < 2) return;
        const fewer = PrincipalSchema.parse({ ...principal, grants: principal.grants.slice(1) });
        if (mayDo(fewer, action, place)) expect(mayDo(principal, action, place)).toBe(true);
      }),
    );
  });

  it("is what its role allows in the project of the grant, and nothing in another project", () => {
    const requester = ana([{ project: "shop", role: "requester" }]);
    expect(mayDo(requester, "read", { organization: acme, project: "shop" })).toBe(true);
    expect(mayDo(requester, "request", { organization: acme, project: "shop" })).toBe(true);
    expect(mayDo(requester, "audit", { organization: acme, project: "shop" })).toBe(false);
    expect(mayDo(requester, "read", { organization: acme, project: "blog" })).toBe(false);
  });

  it("reaches every project with a grant on all of them, also one that is created later", () => {
    const viewer = ana([{ project: EVERY_PROJECT, role: "viewer" }]);
    expect(mayDo(viewer, "read", { organization: acme, project: "not-created-yet" })).toBe(true);
    expect(mayDo(viewer, "request", { organization: acme, project: "shop" })).toBe(false);
  });

  it("reaches across the whole organization only with a grant on every project", () => {
    const adminOfOne = ana([{ project: "shop", role: "admin" }]);
    const adminOfAll = ana([{ project: EVERY_PROJECT, role: "admin" }]);
    expect(mayDo(adminOfOne, "audit", { organization: acme })).toBe(false);
    expect(mayDo(adminOfOne, "audit", { organization: acme, project: "shop" })).toBe(true);
    expect(mayDo(adminOfAll, "audit", { organization: acme })).toBe(true);
  });
});

describe("a principal", () => {
  it("is a person or a service, never boros itself, and has at least one grant", () => {
    const system = {
      actor: { kind: "system" },
      organization: "acme",
      grants: [{ project: "shop", role: "admin" }],
    };
    expect(PrincipalSchema.safeParse(system).success).toBe(false);
    const nothing = { actor: { kind: "person", id: "ana" }, organization: "acme", grants: [] };
    expect(PrincipalSchema.safeParse(nothing).success).toBe(false);
    const unknown = {
      actor: { kind: "person", id: "ana" },
      organization: "acme",
      grants: [{ project: "shop", role: "owner" }],
    };
    expect(PrincipalSchema.safeParse(unknown).success).toBe(false);
  });
});
