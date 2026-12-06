import { describe, expect, it } from "vitest";
import { newRequest } from "./http";
import { authRenameNameError, authRenamePreview, governsAuthConfiguration, renameAuthInEnvironments, renameAuthInFile, renameAuthReferences } from "./authRename";
import type { AuthConfigurationEntry, Environment, EnvironmentSet, HttpFile, Request } from "./types";

function fileWith(...requests: Request[]): HttpFile {
  return { header: { comments: [], variables: [], raw: null }, requests, trailing: "", lineEnding: "lf", bom: false };
}

const bearer = (name: string, token: string): Request => ({ ...newRequest(name), auth: { ...newRequest().auth, kind: "bearer", token } });
const configuration = (name: string): AuthConfigurationEntry => ({ name, value: { Type: "OAuth2" } });
const env = (name: string, configurations: string[], source?: string | null): Environment => ({
  name,
  variables: [],
  authConfigurations: configurations.map(configuration),
  ...(source === undefined ? {} : { source: { public: source, private: null } }),
});
const setOf = (...environments: Environment[]): EnvironmentSet => ({ shared: [], environments, privateFileIgnored: null });

describe("renameAuthReferences", () => {
  it("renames both members, however the name is quoted and spaced, and nothing else", () => {
    const text = `{{$auth.token("api")}} {{ $auth.idToken('api') }} {{$auth.token(api)}} {{$auth.token( "api" , "x")}} {{$auth.token("apis")}} {{api}} {{$auth.token("other")}}`;
    expect(renameAuthReferences(text, "api", "pets")).toBe(
      `{{$auth.token("pets")}} {{ $auth.idToken('pets') }} {{$auth.token(pets)}} {{$auth.token( "pets" , "x")}} {{$auth.token("apis")}} {{api}} {{$auth.token("other")}}`,
    );
  });

  it("leaves text without references as it is", () => {
    expect(renameAuthReferences("Bearer abc $auth.token(\"api\")", "api", "pets")).toBe('Bearer abc $auth.token("api")');
  });
});

describe("renameAuthInFile", () => {
  it("rewrites the references in every text of the file, turned off ones included, and says which requests changed", () => {
    const ref = '{{$auth.token("api")}}';
    const req: Request = {
      ...bearer("Login", ref),
      url: `https://x/${ref}`,
      variables: [{ name: "me", value: ref }],
      query: { enabled: true, items: [{ enabled: false, name: "t", value: ref }] },
      headers: { enabled: true, items: [{ enabled: false, name: "X-Id", value: '{{$auth.idToken("api")}}' }] },
      body: { enabled: true, mode: "json", text: `{"t": "${ref}"}` },
    };
    req.auth.raw = `Bearer  ${ref}`;
    const f = fileWith(newRequest("Other"), req, bearer("Elsewhere", '{{$auth.token("other")}}'));
    f.header.variables = [{ name: "tok", value: ref }];
    const changed = renameAuthInFile(f, "api", "pets");
    const to = '{{$auth.token("pets")}}';
    expect(changed).toEqual({ requests: [1], fileVariables: [0] });
    expect(f.header.variables[0].value).toBe(to);
    const r = f.requests[1];
    expect([r.url, r.variables[0].value, r.query.items[0].value, r.headers.items[0].value, r.body.text, r.auth.token, r.auth.raw]).toEqual([
      `https://x/${to}`,
      to,
      to,
      '{{$auth.idToken("pets")}}',
      `{"t": "${to}"}`,
      to,
      `Bearer  ${to}`,
    ]);
    expect(f.requests[2].auth.token).toBe('{{$auth.token("other")}}');
  });

  it("changes nothing and says so where nothing refers to the name", () => {
    const f = fileWith(bearer("A", "{{token}}"));
    const before = structuredClone(f);
    expect(renameAuthInFile(f, "api", "pets")).toEqual({ requests: [], fileVariables: [] });
    expect(f).toEqual(before);
  });
});

describe("authRenamePreview", () => {
  it("lists the files that refer to the name, with how many requests and File variables in each, and their names", () => {
    const ref = '{{$auth.token("api")}}';
    const a = fileWith(bearer("A", ref), bearer("B", "{{token}}"), bearer("C", '{{$auth.idToken("api")}}'));
    const b = fileWith(bearer("D", "{{token}}"));
    const c = fileWith(bearer("E", ref));
    c.header.variables = [{ name: "t", value: ref }];
    expect(
      authRenamePreview(
        [
          { path: "/w/a.http", file: a },
          { path: "/w/b.http", file: b },
          { path: "/w/c.http", file: c },
        ],
        "api",
      ),
    ).toEqual([
      { path: "/w/a.http", detail: "2 requests", items: ["A", "C"] },
      { path: "/w/c.http", detail: "1 request, 1 File variable", items: ["E", "@t"] },
    ]);
    // Looking changes nothing.
    expect(a.requests[0].auth.token).toBe(ref);
  });
});

describe("governsAuthConfiguration", () => {
  it("is whether some environment a file's requests get takes its Auth configuration of that name from the folder's env file", () => {
    // A request below api/, where api/ defines `local` (with its own `api`) and the root supplies `staging`.
    const set = setOf(env("local", ["api"], "api"), env("staging", ["api", "other"], ""));
    expect(governsAuthConfiguration(set, "", "api")).toBe(true);
    expect(governsAuthConfiguration(set, "api", "api")).toBe(true);
    expect(governsAuthConfiguration(set, "", "other")).toBe(true);
    expect(governsAuthConfiguration(set, "api", "other")).toBe(false);
    // The root's `local` has an `api` too, but api/ supplies `local` here: it doesn't count.
    expect(governsAuthConfiguration(setOf(env("local", ["api"], "api"), env("staging", [], "")), "", "api")).toBe(false);
    expect(governsAuthConfiguration(null, "", "api")).toBe(false);
  });
});

describe("renameAuthInEnvironments", () => {
  it("renames the configuration in every environment that has it, keeping its place and value, and says where", () => {
    const set = setOf(env("local", ["first", "api", "last"]), env("staging", ["api"]), env("prod", ["other"]));
    expect(renameAuthInEnvironments(set, "api", "pets")).toEqual(["local", "staging"]);
    expect(set.environments.map((e) => e.authConfigurations!.map((c) => c.name))).toEqual([["first", "pets", "last"], ["pets"], ["other"]]);
    expect(set.environments[1].authConfigurations![0].value).toEqual({ Type: "OAuth2" });
  });
});

describe("authRenameNameError", () => {
  const set = setOf(env("local", ["api", "orders"]), env("staging", ["api", "users"]), env("prod", ["pets"]));

  it("refuses a name another configuration has in an environment the rename applies to", () => {
    expect(authRenameNameError("orders", "api", set, "local")).toBe('This environment already has an Auth configuration named "orders".');
    expect(authRenameNameError("users", "api", set, "local")).toBe('staging already has an Auth configuration named "users".');
    // prod has no `api`, so its `pets` is no clash.
    expect(authRenameNameError("pets", "api", set, "local")).toBeNull();
  });

  it("refuses a name a reference can't hold, and an empty one; unchanged is no error", () => {
    expect(authRenameNameError('a"b', "api", set, "local")).toMatch(/can't contain quotes/);
    expect(authRenameNameError("  ", "api", set, "local")).toBe("Give the Auth configuration a name.");
    expect(authRenameNameError("api", "api", set, "local")).toBeNull();
  });
});
