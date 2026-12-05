import { describe, expect, it } from "vitest";
import { newRequest } from "./http";
import { apiKeyHeaderConflicts, applied, headerChangeError, planAuthorization, planHeader, setAuthorization, setHeader, warningGroups, type HeaderChange, type Target } from "./multiEdit";
import type { Auth, KeyValue, Request } from "./types";

const none = newRequest().auth;
const bearer = (token: string, enabled = true): Auth => ({ ...none, kind: "bearer", enabled, token, raw: `Bearer ${token}` });
const basic = (username: string, password: string): Auth => ({ ...none, kind: "basic", username, password, raw: `Basic ${username} ${password}` });
const apiKey = (keyName: string, keyValue: string, keyLocation: Auth["keyLocation"] = "header"): Auth => ({ ...none, kind: "apiKey", keyName, keyValue, keyLocation });
const header = (name: string, value: string, enabled = true): KeyValue => ({ enabled, name, value });
const request = (name: string, auth: Auth = none, headers: KeyValue[] = []): Request => ({ ...newRequest(name), auth, headers: { enabled: true, items: headers } });
const target = (req: Request) => ({ path: "/ws/books.http", request: req });
const names = (targets: { request: Request }[]) => targets.map((t) => t.request.name);

/** The plan of setting `auth` on `requests`, by request name. */
const plan = (requests: Request[], auth: Auth) => {
  const p = planAuthorization(requests.map(target), auth);
  return { unchanged: names(p.unchanged), set: names(p.set), replace: names(p.replace) };
};

describe("planAuthorization (Set authorization…: what happens to each request)", () => {
  it("sets it on requests with no authorization, and leaves those with exactly it alone", () => {
    const token = bearer('{{$auth.token("api")}}');
    expect(plan([request("Public"), request("Same", bearer('{{$auth.token("api")}}'))], token)).toEqual({ unchanged: ["Same"], set: ["Public"], replace: [] });
  });

  it("compares what is written: the type and its text", () => {
    const shared = basic("{{user}}", "{{password}}");
    const requests = [
      request("Same", basic("{{user}}", "{{password}}")),
      request("Other password", basic("{{user}}", "{{pass}}")),
      request("Bearer", bearer("{{user}}")),
      request("Key", apiKey("X-Api-Key", "{{user}}")),
    ];
    expect(plan(requests, shared)).toEqual({ unchanged: ["Same"], set: [], replace: ["Other password", "Bearer", "Key"] });
    expect(plan([request("Query", apiKey("key", "k", "query")), request("Header", apiKey("key", "k"))], apiKey("key", "k"))).toEqual({ unchanged: ["Header"], set: [], replace: ["Query"] });
  });

  it("counts a turned-off authorization as another one, even the same text", () => {
    expect(plan([request("Off", bearer("{{token}}", false))], bearer("{{token}}"))).toEqual({ unchanged: [], set: [], replace: ["Off"] });
  });

  it("counts an Authorization header the editor doesn't model as another authorization, turned on or off", () => {
    const requests = [request("Digest", none, [header("Authorization", "Digest abc")]), request("Off", none, [header("authorization", "Digest abc", false)])];
    expect(plan(requests, bearer("{{token}}"))).toEqual({ unchanged: [], set: [], replace: ["Digest", "Off"] });
    // Beside the very authorization asked for, it is still a second one.
    expect(plan([request("Both", bearer("{{token}}"), [header("Authorization", "Digest abc")])], bearer("{{token}}"))).toEqual({ unchanged: [], set: [], replace: ["Both"] });
  });

  it("with No Auth, removes every authorization without asking (no Replace) and leaves the requests without one", () => {
    const requests = [
      request("Public"),
      request("Bearer", bearer("{{token}}")),
      request("Off", bearer("{{token}}", false)),
      request("Digest", none, [header("Authorization", "Digest abc")]),
      request("Digest off", none, [header("authorization", "Digest abc", false)]),
    ];
    expect(plan(requests, none)).toEqual({ unchanged: ["Public"], set: ["Bearer", "Off", "Digest", "Digest off"], replace: [] });
    // Unticking Replace (as a stale choice could) changes nothing for No Auth.
    expect(names(applied(planAuthorization(requests.map(target), none), false))).toEqual(["Bearer", "Off", "Digest", "Digest off"]);
  });

  it("writes the requests to set, and those to replace only with Replace", () => {
    const p = planAuthorization([request("Public"), request("Same", bearer("t")), request("Other", bearer("u"))].map(target), bearer("t"));
    expect(names(applied(p, true))).toEqual(["Public", "Other"]);
    expect(names(applied(p, false))).toEqual(["Public"]);
  });
});

describe("planAuthorization across env files (the warning about a missing Auth configuration)", () => {
  /** A target in a file under `folder`'s env file, whose environments have `configurations` between them. */
  const governed = (req: Request, folder: string, configurations: string[]) => ({ path: `/ws/${folder}/x.http`, request: req, env: { folder, configurations } });
  const warnedPlan = (targets: Target[], auth: Auth) => {
    const p = planAuthorization(targets, auth);
    return { unchanged: names(p.unchanged), set: names(p.set), replace: names(p.replace), warned: names(p.warned) };
  };
  const api = bearer('{{$auth.token("api")}}');

  it("warns about requests whose env file has no configuration of the name in any environment, whatever they have now", () => {
    const targets = [
      governed(request("Root none"), "", ["api"]),
      governed(request("Billing none"), "billing", ["billing"]),
      governed(request("Billing other", bearer("{{token}}")), "billing", ["billing"]),
      governed(request("Billing empty"), "billing", []),
    ];
    expect(warnedPlan(targets, api)).toEqual({ unchanged: [], set: ["Root none"], replace: [], warned: ["Billing none", "Billing other", "Billing empty"] });
  });

  it("doesn't warn when some environment of the env file has it (configurations is the union of every environment's)", () => {
    expect(warnedPlan([governed(request("Some"), "", ["other", "api"])], api).warned).toEqual([]);
  });

  it("warns about an ID token reference too, and about nothing but an Auth configuration reference", () => {
    expect(warnedPlan([governed(request("A"), "billing", [])], bearer('{{$auth.idToken("api")}}')).warned).toEqual(["A"]);
    for (const auth of [none, bearer("{{token}}"), bearer('x {{$auth.token("api")}}'), basic("{{user}}", "p")]) {
      expect(warnedPlan([governed(request("A", bearer("{{old}}")), "billing", [])], auth).warned).toEqual([]);
    }
  });

  it("leaves a request that already has exactly the reference alone, warned or not", () => {
    expect(warnedPlan([governed(request("Same", bearer('{{$auth.token("api")}}')), "billing", [])], api)).toEqual({ unchanged: ["Same"], set: [], replace: [], warned: [] });
  });

  it("doesn't warn about a target with no env given", () => {
    expect(warnedPlan([target(request("A"))], api)).toEqual({ unchanged: [], set: ["A"], replace: [], warned: [] });
  });

  it("writes warned requests only when their group is ticked, and those with another authorization only with Replace too", () => {
    const targets = [
      governed(request("Root"), "", ["api"]),
      governed(request("Billing none"), "billing", []),
      governed(request("Billing other", bearer("t")), "billing", []),
      governed(request("Shop none"), "shop", []),
    ];
    const p = planAuthorization(targets, api);
    expect(names(applied(p, true))).toEqual(["Root"]);
    expect(names(applied(p, true, ["billing"]))).toEqual(["Root", "Billing none", "Billing other"]);
    expect(names(applied(p, false, ["billing"]))).toEqual(["Root", "Billing none"]);
    expect(names(applied(p, true, ["shop"]))).toEqual(["Root", "Shop none"]);
    expect(names(applied(p, true, ["billing", "shop"]))).toEqual(["Root", "Billing none", "Billing other", "Shop none"]);
  });

  it("groups the warned requests by the folder of their env file, in the order met", () => {
    const targets = [governed(request("B1"), "billing", []), governed(request("R"), "", ["api"]), governed(request("S1"), "shop", []), governed(request("B2"), "billing", [])];
    const groups = warningGroups(planAuthorization(targets, api).warned);
    expect(groups.map((g) => [g.folder, names(g.targets)])).toEqual([
      ["billing", ["B1", "B2"]],
      ["shop", ["S1"]],
    ]);
  });
});

describe("setAuthorization (what a written request ends with)", () => {
  it("has exactly the authorization asked for, turned on, and no other Authorization header", () => {
    const req = request("Digest", bearer("{{old}}", false), [header("Accept", "*/*"), header("Authorization", "Digest abc"), header("AUTHORIZATION", "x", false)]);
    setAuthorization(req, basic("{{user}}", "{{password}}"));
    expect(req.auth).toMatchObject({ kind: "basic", enabled: true, username: "{{user}}", password: "{{password}}" });
    expect(req.headers.items).toEqual([header("Accept", "*/*")]);
  });

  it("with No Auth, removes it all", () => {
    const req = request("Key", apiKey("X-Api-Key", "k"), [header("Authorization", "Digest abc")]);
    setAuthorization(req, none);
    expect(req.auth.kind).toBe("none");
    expect(req.headers.items).toEqual([]);
  });

  it("doesn't share the authorization between requests", () => {
    const auth = bearer("t");
    const [a, b] = [request("A"), request("B")];
    setAuthorization(a, auth);
    setAuthorization(b, auth);
    a.auth.token = "changed";
    expect([b.auth.token, auth.token]).toEqual(["t", "t"]);
  });
});

describe("planHeader (Set header…: what happens to each request)", () => {
  const planned = (requests: Request[], change: HeaderChange) => {
    const p = planHeader(requests.map(target), change);
    return { unchanged: names(p.unchanged), set: names(p.set), replace: names(p.replace) };
  };
  const set = (name: string, value: string): HeaderChange => ({ op: "set", name, value });
  const remove = (name: string): HeaderChange => ({ op: "remove", name });

  it("sets it where it is missing and leaves a request with it once, turned on, with the same value alone", () => {
    const requests = [request("Missing", none, [header("Accept", "*/*")]), request("Same", none, [header("X-Tenant", "{{tenant}}")])];
    expect(planned(requests, set("X-Tenant", "{{tenant}}"))).toEqual({ unchanged: ["Same"], set: ["Missing"], replace: [] });
  });

  it("matches names case-insensitively", () => {
    expect(planned([request("Lower", none, [header("x-tenant", "{{tenant}}")])], set("X-Tenant", "{{tenant}}"))).toEqual({ unchanged: ["Lower"], set: [], replace: [] });
    expect(planned([request("Lower", none, [header("x-tenant", "a")])], set(" X-TENANT ", "b"))).toEqual({ unchanged: [], set: [], replace: ["Lower"] });
  });

  it("counts a different value, a turned-off header and a repeated one under Replace", () => {
    const requests = [
      request("Other", none, [header("X-Tenant", "acme")]),
      request("Off", none, [header("X-Tenant", "{{tenant}}", false)]),
      request("Twice", none, [header("X-Tenant", "{{tenant}}"), header("x-tenant", "{{tenant}}")]),
      request("Twice, one off", none, [header("X-Tenant", "{{tenant}}"), header("X-Tenant", "old", false)]),
    ];
    expect(planned(requests, set("X-Tenant", "{{tenant}}"))).toEqual({ unchanged: [], set: [], replace: ["Other", "Off", "Twice", "Twice, one off"] });
  });

  it("with Remove, takes every request that has it, turned on or off, with no Replace to untick, and leaves those without it", () => {
    const requests = [request("Without", none, [header("Accept", "*/*")]), request("On", none, [header("accept-language", "en")]), request("Off", none, [header("Accept-Language", "en", false)])];
    const change = remove("Accept-Language");
    expect(planned(requests, change)).toEqual({ unchanged: ["Without"], set: ["On", "Off"], replace: [] });
    expect(names(applied(planHeader(requests.map(target), change), false))).toEqual(["On", "Off"]);
  });

  it("counts a request whose Headers section is turned off as not sending it: Set means set", () => {
    const off = (req: Request) => ({ ...req, headers: { ...req.headers, enabled: false } });
    const requests = [off(request("Same, section off", none, [header("X-Tenant", "{{tenant}}")])), off(request("Missing, section off", none, [header("Accept", "*/*")]))];
    expect(planned(requests, set("X-Tenant", "{{tenant}}"))).toEqual({ unchanged: [], set: ["Missing, section off"], replace: ["Same, section off"] });
    // Remove goes by the lines, whatever the section.
    expect(planned(requests, remove("X-Tenant"))).toEqual({ unchanged: ["Missing, section off"], set: ["Same, section off"], replace: [] });
  });

  it("never warns", () => {
    const p = planHeader([{ path: "/ws/b/x.http", request: request("A"), env: { folder: "b", configurations: [] } }], set("X-Tenant", "t"));
    expect(names(p.warned)).toEqual([]);
  });
});

describe("headerChangeError (what Set header… refuses)", () => {
  it("refuses the Authorization header, in any case, and points to Set authorization…", () => {
    for (const name of ["Authorization", "authorization", " AUTHORIZATION "]) {
      expect(headerChangeError({ op: "set", name, value: "x" })).toMatch(/Set authorization…/);
      expect(headerChangeError({ op: "remove", name })).toMatch(/Set authorization…/);
    }
  });

  it("refuses a missing or malformed name, and takes any other", () => {
    expect(headerChangeError({ op: "set", name: " ", value: "x" })).toBe("Enter a header name.");
    expect(headerChangeError({ op: "set", name: "X Tenant", value: "x" })).toBe("Header names can't contain spaces");
    expect(headerChangeError({ op: "set", name: "X-Tenant", value: "" })).toBeNull();
    expect(headerChangeError({ op: "remove", name: "Accept" })).toBeNull();
  });
});

describe("apiKeyHeaderConflicts (requests whose API key auth is sent in the header named)", () => {
  it("finds API Key auth sent in a header of that name, in any case, turned on or off", () => {
    const targets = [
      request("Key", apiKey("X-Api-Key", "k")),
      request("Key off", { ...apiKey("x-api-key", "k"), enabled: false }),
      request("In the query", apiKey("X-Api-Key", "k", "query")),
      request("Other key", apiKey("X-Other", "k")),
      request("Bearer", bearer("t")),
    ].map(target);
    expect(names(apiKeyHeaderConflicts(targets, " X-API-KEY "))).toEqual(["Key", "Key off"]);
    expect(apiKeyHeaderConflicts(targets, "")).toEqual([]);
  });
});

describe("setHeader (what a written request ends with)", () => {
  it("turns a turned-off Headers section on with Set, so the header is sent; Remove leaves the section as it is", () => {
    const req = request("A", none, [header("Accept", "*/*")]);
    req.headers.enabled = false;
    setHeader(req, { op: "remove", name: "Accept" });
    expect(req.headers.enabled).toBe(false);
    setHeader(req, { op: "set", name: "X-Tenant", value: "t" });
    expect(req.headers).toEqual({ enabled: true, items: [header("X-Tenant", "t")] });
  });

  it("adds a missing header after the last one, turned on", () => {
    const req = request("A", none, [header("Accept", "*/*")]);
    setHeader(req, { op: "set", name: " X-Tenant ", value: "{{tenant}}" });
    expect(req.headers.items).toEqual([header("Accept", "*/*"), header("X-Tenant", "{{tenant}}")]);
  });

  it("changes the first occurrence in place, keeps its casing and description, turns it on, and drops the others", () => {
    const first: KeyValue = { ...header("x-tenant", "old", false), description: "who" };
    const req = request("A", none, [header("Accept", "*/*"), first, header("Host", "h"), header("X-TENANT", "older")]);
    setHeader(req, { op: "set", name: "X-Tenant", value: "{{tenant}}" });
    expect(req.headers.items).toEqual([header("Accept", "*/*"), { enabled: true, name: "x-tenant", value: "{{tenant}}", description: "who" }, header("Host", "h")]);
  });

  it("with Remove, takes every occurrence, turned on or off", () => {
    const req = request("A", none, [header("Accept", "*/*"), header("X-Tenant", "a"), header("x-tenant", "b", false)]);
    setHeader(req, { op: "remove", name: "X-TENANT" });
    expect(req.headers.items).toEqual([header("Accept", "*/*")]);
  });
});
