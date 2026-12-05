import { describe, expect, it } from "vitest";
import { authIdentity, authType, hasAuthorization, unmodelledAuthorization } from "./authorization";
import { newRequest } from "./http";
import type { Auth, AuthKind } from "./types";

describe("authType (the Auth editor's type: OAuth 2.0 is a Bearer token that is one whole reference)", () => {
  const auth = (kind: AuthKind, token = "") => ({ ...newRequest().auth, kind, token });

  it.each([`{{$auth.token("api")}}`, `{{$auth.token('api')}}`, `{{$auth.token(api)}}`, ` {{ $auth.token("api") }} `, `{{$auth.idToken("api")}}`, ` {{ $auth.idToken(api) }} `])("a Bearer token %s is OAuth 2.0", (token) => {
    expect(authType(auth("bearer", token))).toBe("oauth2");
  });

  it.each([`x{{$auth.token("api")}}`, `{{$auth.token("api")}} x`, `{{$auth.token("a")}}{{$auth.token("b")}}`, `{{$auth.idToken("api")}} x`, "{{token}}", "abc", "", `{{$auth.token("")}}`, `{{$auth.idToken("")}}`])(
    "a Bearer token %s is a Bearer token",
    (token) => {
      expect(authType(auth("bearer", token))).toBe("bearer");
    },
  );

  it.each(["none", "basic", "apiKey"] as const)("%s is itself, whatever its token field holds", (kind) => {
    expect(authType(auth(kind, `{{$auth.token("api")}}`))).toBe(kind);
  });
});

describe("authIdentity (two authorizations are the same one when they write the same)", () => {
  const none = newRequest().auth;
  it("compares the type and the text, not whether it is on or how it was written", () => {
    const a: Auth = { ...none, kind: "bearer", token: "{{t}}", raw: "Bearer  {{t}}" };
    expect(authIdentity(a)).toBe(authIdentity({ ...a, enabled: false, raw: null }));
    expect(authIdentity(a)).not.toBe(authIdentity({ ...a, kind: "basic", username: "{{t}}" }));
    expect(authIdentity({ ...none, kind: "apiKey", keyName: "k", keyLocation: "query" })).not.toBe(authIdentity({ ...none, kind: "apiKey", keyName: "k", keyLocation: "header" }));
  });
});

describe("hasAuthorization / unmodelledAuthorization (an Authorization header counts, in any case)", () => {
  it("counts the editor's authorization and a hand-written Authorization header", () => {
    const req = newRequest();
    expect(hasAuthorization(req)).toBe(false);
    req.headers.items = [{ enabled: false, name: " authorization ", value: "Digest x" }];
    expect([unmodelledAuthorization(req), hasAuthorization(req)]).toEqual([true, true]);
  });
});
