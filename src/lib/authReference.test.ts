import { describe, expect, it } from "vitest";
import vars from "../../crates/httpdesk-core/src/vars.rs?raw";
import { anyAuthConfigurationNames, authConfigurationNames, authNameCompletion, authReference, authReferenceText, authType, authReferencesIn, NOT_IN_A_CONFIGURATION_NAME, requestAuthReferences, wholeAuthReference } from "./authReference";
import { newRequest } from "./http";
import type { AuthKind } from "./types";

const api = { name: "api", member: "token" };

describe("authReference (what is between the braces)", () => {
  it.each([`$auth.token("api")`, `$auth.token('api')`, `$auth.token(api)`, `$auth.token( "api" )`])("%s refers to api", (reference) => {
    expect(authReference(reference)).toEqual(api);
  });

  it.each(["$auth.token", "$auth.token()", `$auth.token("")`, `$auth.tokens("api")`, `$auth.token ("api")`, `$auth.accessToken("api")`, "auth.token(api)", "token", "$uuid"])(
    "%s is no reference to an Auth configuration",
    (reference) => {
      expect(authReference(reference)).toBeNull();
    },
  );
});

describe("a reference to an Auth configuration's ID token", () => {
  it("is read like one to its token, and says which it reads", () => {
    expect(authReference(`$auth.idToken("api")`)).toEqual({ name: "api", member: "idToken" });
    expect(authReference(`$auth.idToken('api')`)).toEqual({ name: "api", member: "idToken" });
    expect(authReferencesIn(`{{$auth.idToken("api")}} {{$auth.token("api")}} {{$auth.idToken(api)}}`)).toEqual([
      { name: "api", member: "idToken" },
      { name: "api", member: "token" },
    ]);
  });

  it("is, when whole, a Bearer token that is an Auth configuration's, like one to its token", () => {
    expect(wholeAuthReference(`{{$auth.idToken("api")}}`)).toEqual({ name: "api", member: "idToken" });
    expect(wholeAuthReference(` {{ $auth.idToken('my api') }} `)).toEqual({ name: "my api", member: "idToken" });
  });

  it("is written by the Send choice ID token, and Access token writes one to the token", () => {
    expect(authReferenceText("api", "idToken")).toBe(`{{$auth.idToken("api")}}`);
    expect(authReferenceText("api", "token")).toBe(`{{$auth.token("api")}}`);
    expect(wholeAuthReference(authReferenceText("api", "idToken"))).toEqual({ name: "api", member: "idToken" });
  });
});

describe("wholeAuthReference (a Bearer token that is an Auth configuration's)", () => {
  it("recognises a token that is exactly one reference, as the reference is written", () => {
    expect(wholeAuthReference(authReferenceText("api"))).toEqual(api);
    expect(authReferenceText("api")).toBe(`{{$auth.token("api")}}`);
    expect(wholeAuthReference(`  {{ $auth.token("my api") }} `)).toEqual({ name: "my api", member: "token" });
  });

  it.each([`x{{$auth.token("api")}}`, `{{$auth.token("api")}}{{$auth.token("b")}}`, `x{{$auth.idToken("api")}}`, `{{$auth.idToken("a")}}{{$auth.token("b")}}`, "{{token}}", "abc", ""])("%s is not one", (text) => {
    expect(wholeAuthReference(text)).toBeNull();
  });
});

describe("requestAuthReferences (the Auth configurations a send needs a token for)", () => {
  it("finds each configuration once, wherever the request uses it", () => {
    const request = newRequest();
    request.url = `https://example.com/items?access_token={{$auth.token("query")}}`;
    request.headers.items = [
      { enabled: true, name: "X-Token", value: `{{$auth.token("header")}}` },
      { enabled: false, name: "X-Off", value: `{{$auth.token("disabled")}}` },
    ];
    request.auth = { ...request.auth, enabled: true, kind: "bearer", token: `{{$auth.token("header")}}` };
    request.body = { ...request.body, enabled: true, text: `{"t": "{{$auth.token('body')}}", "u": "{{tok}}"}` };
    request.variables = [{ name: "own", value: `{{$auth.token("own")}}` }];
    const names = requestAuthReferences(request, [{ name: "tok", value: `{{$auth.token("file")}}` }]).map((r) => r.name);
    expect(names).toEqual(["query", "header", "body", "file", "own"]);
  });

  it("finds none in a request that uses no Auth configuration", () => {
    expect(requestAuthReferences(newRequest())).toEqual([]);
    expect(authReferencesIn("Bearer {{token}} {{$uuid}}")).toEqual([]);
  });
});

describe("authNameCompletion (the configuration's name, after `$auth.token(`)", () => {
  const names = ["api", "admin", "billing"];

  it("offers every Auth configuration in scope once the bracket is typed, with or without a quote", () => {
    const all = [
      { label: "api", insert: `"api`, detail: "Auth configuration" },
      { label: "admin", insert: `"admin`, detail: "Auth configuration" },
      { label: "billing", insert: `"billing`, detail: "Auth configuration" },
    ];
    expect(authNameCompletion("$auth.token(", names, "dev")).toEqual({ from: 12, options: all, closing: `")` });
    expect(authNameCompletion(`$auth.token("`, names, "dev")).toEqual({ from: 12, options: all, closing: `")` });
  });

  it("narrows to the names matching what is typed, and keeps the quote that was typed", () => {
    expect(authNameCompletion(`$auth.token("a`, names, "dev")!.options.map((o) => o.label)).toEqual(["api", "admin"]);
    expect(authNameCompletion(`$auth.token('bil`, names, "dev")).toEqual({
      from: 12,
      options: [{ label: "billing", insert: "'billing", detail: "Auth configuration" }],
      closing: "')",
    });
    expect(authNameCompletion("$auth.token(ad", names, "dev")!.options.map((o) => o.insert)).toEqual([`"admin`]);
  });

  it("offers nothing more once the name is one of them", () => {
    expect(authNameCompletion(`$auth.token("billing`, names, "dev")).toEqual({ from: 12, options: [], closing: `")` });
  });

  it("says why there is nothing to offer", () => {
    expect(authNameCompletion(`$auth.token("`, [], "dev")).toEqual({ from: 12, options: [], hint: 'Environment "dev" has no Auth configurations', closing: `")` });
    expect(authNameCompletion(`$auth.token("`, [], null)).toMatchObject({ options: [], hint: "No environment selected: Auth configurations belong to one" });
    expect(authNameCompletion(`$auth.token("zz`, names, "dev")).toMatchObject({ options: [], hint: 'No Auth configuration of environment "dev" matches' });
  });

  it.each(["$auth.token", "$auth", `$auth.token("api")`, `$auth.token("api", `, "login.response.", "$uuid", `$auth.tokens("`])("%s is not where a name goes", (typed) => {
    expect(authNameCompletion(typed, names, "dev")).toBeNull();
  });
});

describe("authConfigurationNames (the configurations in scope for a request)", () => {
  const entry = (name: string) => ({ name, value: { Type: "OAuth2" } });
  const set = {
    shared: [],
    environments: [
      { name: "dev", variables: [], authConfigurations: [entry("zeta"), entry("api")] },
      { name: "staging", variables: [] },
    ],
    privateFileIgnored: null,
  };

  it("are the selected environment's, in file order", () => {
    expect(authConfigurationNames(set, "dev")).toEqual(["zeta", "api"]);
  });

  it("are none for an environment without any, one that isn't defined, or no environment", () => {
    expect(authConfigurationNames(set, "staging")).toEqual([]);
    expect(authConfigurationNames(set, "prod")).toEqual([]);
    expect(authConfigurationNames(set, null)).toEqual([]);
    expect(authConfigurationNames(null, "dev")).toEqual([]);
  });

  it("of any environment are each name once, in file order (Set authorization… across a folder)", () => {
    const more = { ...set, environments: [...set.environments, { name: "qa", variables: [], authConfigurations: [entry("api"), entry("billing")] }] };
    expect(anyAuthConfigurationNames(more)).toEqual(["zeta", "api", "billing"]);
    expect(anyAuthConfigurationNames(null)).toEqual([]);
  });
});

describe("the characters a configuration's name can't contain", () => {
  it("are the core's, which the OpenAPI import names its configurations by", () => {
    const written = /pub const NOT_IN_A_CONFIGURATION_NAME: \[char; \d+\] = \[(.*)\];/.exec(vars);
    expect(written, "the core no longer writes NOT_IN_A_CONFIGURATION_NAME that way").not.toBeNull();
    const chars = [...written![1].matchAll(/'(\\?.)'/g)].map((m) => m[1].replace(/^\\/, ""));
    expect(chars).toEqual(NOT_IN_A_CONFIGURATION_NAME);
  });
});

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
