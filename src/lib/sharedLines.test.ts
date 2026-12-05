import { describe, expect, it } from "vitest";
import { newRequest } from "./http";
import { sharedAuthorization } from "./sharedLines";
import type { Auth, Request } from "./types";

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
