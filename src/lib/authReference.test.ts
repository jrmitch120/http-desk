import { describe, expect, it } from "vitest";
import { authReference, authReferenceText, authReferencesIn, requestAuthReferences, wholeAuthReference } from "./authReference";
import { newRequest } from "./http";

const api = { name: "api", member: "token" };

describe("authReference (what is between the braces)", () => {
  it.each([`$auth.token("api")`, `$auth.token('api')`, `$auth.token(api)`, `$auth.token( "api" )`])("%s refers to api", (reference) => {
    expect(authReference(reference)).toEqual(api);
  });

  it.each(["$auth.token", "$auth.token()", `$auth.token("")`, `$auth.tokens("api")`, `$auth.token ("api")`, `$auth.idToken("api")`, "auth.token(api)", "token", "$uuid"])(
    "%s is no reference to an Auth configuration",
    (reference) => {
      expect(authReference(reference)).toBeNull();
    },
  );
});

describe("wholeAuthReference (a Bearer token that is an Auth configuration's)", () => {
  it("recognises a token that is exactly one reference, as the reference is written", () => {
    expect(wholeAuthReference(authReferenceText("api"))).toEqual(api);
    expect(authReferenceText("api")).toBe(`{{$auth.token("api")}}`);
    expect(wholeAuthReference(`  {{ $auth.token("my api") }} `)).toEqual({ name: "my api", member: "token" });
  });

  it.each([`x{{$auth.token("api")}}`, `{{$auth.token("api")}}{{$auth.token("b")}}`, "{{token}}", "abc", ""])("%s is not one", (text) => {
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
