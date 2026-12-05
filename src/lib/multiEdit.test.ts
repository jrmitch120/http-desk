import { describe, expect, it } from "vitest";
import { newRequest } from "./http";
import { applied, planAuthorization, setAuthorization } from "./multiEdit";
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
