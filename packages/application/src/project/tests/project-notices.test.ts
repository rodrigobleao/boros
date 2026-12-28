import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project.ts";

const shop = { id: "shop", organization: "acme", repository: "/data/shop.git" };

function withNoticesTo(url: string) {
  return ProjectConfigSchema.safeParse({ ...shop, notices: { url } });
}

describe("the address of the notices of a project", () => {
  it.each([
    ["over an encrypted connection", "https://hooks.acme.test/boros"],
    ["this machine by its IPv4 address", "http://127.0.0.1:8080/boros"],
    ["another IPv4 address of this machine", "http://127.255.255.254/boros"],
    ["this machine by its name", "http://localhost:8080/boros"],
    ["this machine by its name, in capitals", "http://LOCALHOST:8080/boros"],
    ["this machine by its IPv6 address", "http://[::1]:8080/boros"],
  ])("may be %s", (_what, url) => {
    expect(withNoticesTo(url).data?.notices).toEqual({ url, format: "boros" });
  });

  it.each([
    ["another machine", "http://hooks.acme.test/boros"],
    ["another machine by its IPv4 address", "http://10.0.0.7:8080/boros"],
    ["a machine whose name only starts like the IPv4 address of this one", "http://127.0.0.1.evil.test/"],
    ["a machine whose name only starts like the name of this one", "http://localhost.evil.test/"],
    ["a machine whose name only ends like the name of this one", "http://evil-localhost/boros"],
    ["a machine in a domain named like this one", "http://hooks.localhost.evil.test/boros"],
    ["another machine by its IPv6 address", "http://[::2]:8080/boros"],
  ])("is refused over a plain connection to %s, and the file says why", (_what, url) => {
    expect(withNoticesTo(url).error?.issues).toEqual([
      {
        code: "custom",
        path: ["notices", "url"],
        message: "The address of the notices uses https, unless it is this machine.",
      },
    ]);
  });

  it.each([
    ["a file of this machine", "file:///tmp/notices"],
    ["a transfer of files to this machine", "ftp://127.0.0.1/boros"],
    ["a scheme that only starts like the web", "httpx://127.0.0.1/boros"],
    ["a scheme that only ends like the web", "xhttp://127.0.0.1/boros"],
    ["a scheme that only ends like the encrypted web", "xhttps://hooks.acme.test/boros"],
  ])("is refused when it is %s, which reaches no webhook", (_what, url) => {
    expect(withNoticesTo(url).success).toBe(false);
  });

  it("is refused once, as no address, when it is not an address at all", () => {
    expect(withNoticesTo("hooks.acme.test").error?.issues).toEqual([
      expect.objectContaining({ code: "invalid_format", format: "url", path: ["notices", "url"] }),
    ]);
  });
});
