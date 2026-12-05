import { describe, expect, it } from "vitest";
import { newRequest } from "./http";
import { applied, planAuthorization, setAuthorization, warningGroups, type Target } from "./multiEdit";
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

  it("with No Auth, replaces every authorization and leaves the requests without one", () => {
    const requests = [request("Public"), request("Bearer", bearer("{{token}}")), request("Off", bearer("{{token}}", false)), request("Digest", none, [header("Authorization", "Digest abc")])];
    expect(plan(requests, none)).toEqual({ unchanged: ["Public"], set: [], replace: ["Bearer", "Off", "Digest"] });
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

  it("writes warned requests only when ticked, and those with another authorization only with Replace too", () => {
    const targets = [governed(request("Root"), "", ["api"]), governed(request("Billing none"), "billing", []), governed(request("Billing other", bearer("t")), "billing", [])];
    const p = planAuthorization(targets, api);
    expect(names(applied(p, true))).toEqual(["Root"]);
    expect(names(applied(p, true, true))).toEqual(["Root", "Billing none", "Billing other"]);
    expect(names(applied(p, false, true))).toEqual(["Root", "Billing none"]);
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
