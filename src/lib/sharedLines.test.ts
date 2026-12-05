import { describe, expect, it } from "vitest";
import { newRequest } from "./http";
import { sharedAuthorization, sharedHeaders } from "./sharedLines";
import type { Auth, KeyValue, Request } from "./types";

const none = newRequest().auth;
const bearer = (token: string, enabled = true): Auth => ({ ...none, kind: "bearer", enabled, token, raw: `Bearer ${token}` });
const basic = (username: string, password: string): Auth => ({ ...none, kind: "basic", username, password, raw: `Basic ${username} ${password}` });
const apiKey = (keyName: string, keyValue: string, keyLocation: Auth["keyLocation"] = "header"): Auth => ({ ...none, kind: "apiKey", keyName, keyValue, keyLocation });
const withAuth = (auth: Auth): Request => ({ ...newRequest("r"), auth });
const withHeader = (name: string, value: string): Request => ({ ...newRequest("r"), headers: { enabled: true, items: [{ enabled: true, name, value }] } });

describe("sharedAuthorization (what a new request in the file starts with)", () => {
  it("is the authorization every authorized request has, turned on", () => {
    expect(sharedAuthorization([withAuth(bearer("{{token}}")), withAuth(bearer("{{token}}"))])).toEqual(bearer("{{token}}"));
    expect(sharedAuthorization([withAuth(basic("{{user}}", "{{password}}"))])).toEqual(basic("{{user}}", "{{password}}"));
    expect(sharedAuthorization([withAuth(apiKey("X-Api-Key", "{{key}}")), withAuth(apiKey("X-Api-Key", "{{key}}"))])).toEqual(apiKey("X-Api-Key", "{{key}}"));
  });

  it("still counts requests without authorization as agreeing", () => {
    const shared = sharedAuthorization([withAuth(none), withAuth(bearer("{{token}}")), withAuth(none), withAuth(bearer("{{token}}"))]);
    expect(shared).toEqual(bearer("{{token}}"));
  });

  it("is none in an empty file, or one with no authorization", () => {
    expect(sharedAuthorization([])).toBeNull();
    expect(sharedAuthorization([withAuth(none), withAuth(none)])).toBeNull();
  });

  it("is none when the authorized requests disagree", () => {
    expect(sharedAuthorization([withAuth(bearer("{{token}}")), withAuth(bearer("{{other}}"))])).toBeNull();
    expect(sharedAuthorization([withAuth(bearer("{{token}}")), withAuth(basic("{{token}}", ""))])).toBeNull();
    expect(sharedAuthorization([withAuth(apiKey("X-Api-Key", "k")), withAuth(apiKey("X-Api-Key", "k", "query"))])).toBeNull();
    expect(sharedAuthorization([withAuth(apiKey("X-Api-Key", "k")), withAuth(apiKey("X-Key", "k"))])).toBeNull();
    expect(sharedAuthorization([withAuth(basic("a", "b")), withAuth(basic("a", "c"))])).toBeNull();
  });

  it("is none when an authorization is turned off, even the only one or one equal to the others", () => {
    expect(sharedAuthorization([withAuth(bearer("{{token}}", false))])).toBeNull();
    expect(sharedAuthorization([withAuth(bearer("{{token}}")), withAuth(bearer("{{token}}", false))])).toBeNull();
  });

  it("is none when a request has an Authorization header the editor doesn't model", () => {
    expect(sharedAuthorization([withAuth(bearer("{{token}}")), withHeader("authorization", "Digest x")])).toBeNull();
  });

  it("is a copy: changing it changes no request of the file", () => {
    const request = withAuth(bearer("{{token}}"));
    const shared = sharedAuthorization([request])!;
    shared.token = "changed";
    expect(request.auth.token).toBe("{{token}}");
  });
});

const on = (name: string, value: string): KeyValue => ({ enabled: true, name, value });
const off = (name: string, value: string): KeyValue => ({ enabled: false, name, value });
const withHeaders = (...items: KeyValue[]): Request => ({ ...newRequest("r"), headers: { enabled: true, items } });

describe("sharedHeaders (the headers a new request in the file starts with)", () => {
  it("is each header every other request has, turned on, with the same value", () => {
    const shared = sharedHeaders([
      withHeaders(on("Accept", "application/json"), on("X-Tenant", "{{tenant}}")),
      withHeaders(on("X-Tenant", "{{tenant}}"), on("Accept", "application/json"), on("X-Debug", "1")),
    ]);
    expect(shared).toEqual([on("Accept", "application/json"), on("X-Tenant", "{{tenant}}")]);
  });

  it("leaves out a header missing from one request, turned off in one, or with another value in one", () => {
    const accept = on("Accept", "application/json");
    expect(sharedHeaders([withHeaders(accept), withHeaders(accept), withHeaders()])).toEqual([]);
    expect(sharedHeaders([withHeaders(accept), withHeaders(accept), withHeaders(off("Accept", "application/json"))])).toEqual([]);
    expect(sharedHeaders([withHeaders(accept), withHeaders(accept), withHeaders(on("Accept", "text/plain"))])).toEqual([]);
    expect(sharedHeaders([withHeaders(accept), withHeaders(accept), withHeaders(accept, on("Accept", "text/plain"))])).toEqual([]);
  });

  it("leaves out a header in a request whose Headers section is turned off", () => {
    const accept = on("Accept", "application/json");
    const sectionOff: Request = { ...withHeaders(accept), headers: { enabled: false, items: [accept] } };
    expect(sharedHeaders([withHeaders(accept), withHeaders(accept), sectionOff])).toEqual([]);
  });

  it("matches names case-insensitively, keeping the first request's casing", () => {
    expect(sharedHeaders([withHeaders(on("X-Tenant", "a")), withHeaders(on("x-tenant", "a"))])).toEqual([on("X-Tenant", "a")]);
  });

  it("still counts a request with the header twice, both turned on with the same value, or with a turned-off copy beside it", () => {
    const accept = on("Accept", "json");
    expect(sharedHeaders([withHeaders(accept, accept), withHeaders(accept, off("Accept", "xml"))])).toEqual([accept]);
    expect(sharedHeaders([withHeaders(off("Accept", "xml"), accept), withHeaders(accept)])).toEqual([accept]);
  });

  it("is nothing when the file has fewer than two other requests", () => {
    expect(sharedHeaders([])).toEqual([]);
    expect(sharedHeaders([withHeaders(on("Accept", "application/json"))])).toEqual([]);
  });

  it("never carries Content-Type, Content-Length, Content-Encoding or Authorization, whatever their case", () => {
    const all = withHeaders(
      on("content-type", "application/json"),
      on("Content-Length", "2"),
      on("CONTENT-ENCODING", "gzip"),
      on("authorization", "Digest x"),
      on("Accept", "application/json"),
    );
    expect(sharedHeaders([all, all])).toEqual([on("Accept", "application/json")]);
  });

  it("carries no description, and is a copy", () => {
    const described = (): Request => withHeaders({ ...on("Accept", "json"), description: "Response format" });
    const request = described();
    const shared = sharedHeaders([request, described()]);
    expect(shared).toEqual([on("Accept", "json")]);
    shared[0].value = "changed";
    expect(request.headers.items[0].value).toBe("json");
  });
});
