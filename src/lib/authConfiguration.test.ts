import { describe, expect, it } from "vitest";
import core from "../../crates/httpdesk-core/src/auth/config.rs?raw";
import formCases from "../../crates/httpdesk-core/tests/fixtures/auth-form-cases.json";
import research from "../../docs/research/oauth-security-auth.md?raw";
import {
  AUTHORIZATION_CODE,
  CLIENT_CREDENTIALS,
  GRANTS,
  KEYS,
  choiceOf,
  configurationErrors,
  saveProblems,
  saveProblemsText,
  configurationKind,
  copyConfiguration,
  fieldProblem,
  problemTone,
  SECTIONS,
  grantOf,
  nameError,
  newConfiguration,
  parameterRows,
  parametersValue,
  readOnlyRows,
  redirectProblem,
  secretState,
  setChoice,
  setText,
  setToggle,
  switchGrant,
  textOf,
  toggleOf,
  unknownKeys,
  unsupportedReason,
  usableAsWritten,
  writeSecret,
  type ChoiceField,
  type AuthConfigurationValue,
  type Field,
  type ParameterRow,
  type ToggleField,
} from "./authConfiguration";
import type { AuthConfigurationEntry, Environment } from "./types";

const field = <K extends string>(kind: K, key: string) => CLIENT_CREDENTIALS.fields.find((f) => f.kind === kind && f.key === key) as never;
const placement = field("choice", KEYS.clientCredentials) as ChoiceField;
const automatic = field("toggle", KEYS.acquireAutomatically) as ToggleField;

const env = (variables: Environment["variables"] = [], authConfigurations: AuthConfigurationEntry[] = []): Environment => ({ name: "dev", variables, authConfigurations });

describe("the keys the form writes", () => {
  it("are spelled as the core reads them", () => {
    for (const written of [KEYS.type, KEYS.grantType, KEYS.tokenUrl, KEYS.clientId, KEYS.clientSecret, KEYS.scope, "OAuth2", CLIENT_CREDENTIALS.value]) {
      expect(core, written).toContain(`= "${written}";`);
    }
  });

  it("and so are the options' keys and each value a choice writes", () => {
    for (const written of [KEYS.clientCredentials, KEYS.acquireAutomatically, KEYS.customRequestParameters, "Value", "Use", ...placement.options.map((o) => o.value)]) {
      expect(core, written).toContain(`= "${written}";`);
    }
    expect(placement.options.map((o) => o.value)).toEqual(["basic", "in body", "none"]);
  });

  // The other half is in crates/httpdesk-core/tests/oauth_client_credentials.rs, which
  // sends with each `entry` and expects the token request the fixture describes.
  describe("the entries the core's tests send with are what the form writes", () => {
    type Edit = ["text", string, string] | ["secret", string, string] | ["choice", string, string] | ["toggle", string, boolean] | ["parameters", string, ParameterRow[]];
    for (const c of formCases.cases) {
      it(c.case, () => {
        const configuration: AuthConfigurationEntry = { name: "api", value: newConfiguration() };
        const environment = env([], [configuration]);
        const { value } = configuration;
        for (const [kind, key, entered] of c.edits as Edit[]) {
          const of = <F>() => CLIENT_CREDENTIALS.fields.find((f) => f.kind === kind && f.key === key) as F;
          expect(of(), `${kind} ${key}`).toBeDefined();
          if (kind === "text") setText(value, key, entered);
          else if (kind === "secret") writeSecret(environment, [], configuration, entered, key);
          else if (kind === "choice") setChoice(value, of<ChoiceField>(), entered);
          else if (kind === "toggle") setToggle(value, of<ToggleField>(), entered);
          else {
            // As AuthConfigurationForm.svelte's `setParameters` writes the grid's rows.
            const written = parametersValue(entered);
            if (written === undefined) delete value[key];
            else value[key] = written;
            // And the grid shows them again from what it wrote.
            expect(parameterRows(value[key])).toEqual(entered);
          }
        }
        expect(value).toEqual(c.entry);
        // Order too: the core sends custom request parameters in the file's order.
        expect(JSON.stringify(value[KEYS.customRequestParameters])).toBe(JSON.stringify((c.entry as AuthConfigurationValue)[KEYS.customRequestParameters]));
        expect(Object.fromEntries(environment.variables.map((v) => [v.name, v.value]))).toEqual(c.secrets);
        expect(environment.variables.every((v) => v.secret)).toBe(true);
      });
    }
  });

  it("a new configuration is an OAuth2 one of the first grant, which the form then recognises", () => {
    const value = newConfiguration();
    expect(value).toEqual({ Type: "OAuth2", "Grant Type": "Client Credentials" });
    expect(grantOf(value)).toBe(GRANTS[0]);
  });

  it("the client-credentials form offers the keys HttpDesk honours for that grant", () => {
    expect(CLIENT_CREDENTIALS.fields.map((f) => f.key)).toEqual(["Token URL", "Client ID", "Client Secret", "Client Credentials", "Scope", "Acquire Automatically", "Custom Request Parameters"]);
  });
});

describe("which grant's fields a configuration gets", () => {
  it("matches Type and Grant Type whatever their case", () => {
    expect(grantOf({ Type: "oauth2", "Grant Type": "client credentials" })).toBe(CLIENT_CREDENTIALS);
  });

  it("is none for a type or grant the form doesn't edit", () => {
    expect(grantOf({ Type: "OAuth2", "Grant Type": "Password" })).toBeNull();
    expect(grantOf({ Type: "Mock", "Grant Type": "Client Credentials" })).toBeNull();
    expect(grantOf({})).toBeNull();
  });

  it("lists the keys of an entry the form has no field for", () => {
    const value = { Type: "OAuth2", "Grant Type": "Client Credentials", "Token URL": "u", "Custom Request Headers": {}, "Device Auth URL": "d" };
    expect(unknownKeys(value, CLIENT_CREDENTIALS)).toEqual(["Custom Request Headers", "Device Auth URL"]);
  });
});

describe("a text key", () => {
  it("is read as text, whatever JSON type it has, and empty when absent", () => {
    expect(textOf({ Scope: "read" }, "Scope")).toBe("read");
    expect(textOf({ Scope: 5 }, "Scope")).toBe("5");
    expect(textOf({}, "Scope")).toBe("");
    expect(textOf({ Scope: null }, "Scope")).toBe("");
  });

  it("is written in place, and removed when emptied", () => {
    const value: Record<string, unknown> = { Type: "OAuth2", Scope: "read", "X-Unknown": [1] };
    setText(value, "Scope", "read write");
    setText(value, "Token URL", "https://id.example/token");
    expect(Object.entries(value)).toEqual([["Type", "OAuth2"], ["Scope", "read write"], ["X-Unknown", [1]], ["Token URL", "https://id.example/token"]]);
    setText(value, "Scope", "");
    expect(value).toEqual({ Type: "OAuth2", "X-Unknown": [1], "Token URL": "https://id.example/token" });
  });
});

describe("a choice and a switch", () => {
  it("show the documented default when the key is absent", () => {
    expect(choiceOf({}, placement)).toBe("basic");
    expect(toggleOf({}, automatic)).toBe(true);
  });

  it("read the file's value whatever its case, and keep one that is no option", () => {
    expect(choiceOf({ "Client Credentials": "In Body" }, placement)).toBe("in body");
    expect(choiceOf({ "Client Credentials": "header" }, placement)).toBe("header");
    expect(toggleOf({ "Acquire Automatically": false }, automatic)).toBe(false);
  });

  it("read a switch only from a boolean: text in its place shows the default and is flagged where the core refuses it", () => {
    // As the core reads them: `"Use ID Token": "true"` is off there too, and `"Acquire Automatically": "false"` blocks the send.
    expect(toggleOf({ "Acquire Automatically": "False" }, automatic)).toBe(true);
    expect(toggleOf({ "Use ID Token": "true" }, AUTHORIZATION_CODE.fields.find((f) => f.key === "Use ID Token") as ToggleField)).toBe(false);
    expect(fieldProblem({ "Acquire Automatically": "False" }, automatic, (t) => t)).toBe('The file has "False" here, which is neither true nor false. Switch it to write one.');
    expect(fieldProblem({ "Acquire Automatically": 0 }, automatic, (t) => t)).toBe("The file has 0 here, which is neither true nor false. Switch it to write one.");
    expect(fieldProblem({ "Acquire Automatically": false }, automatic, (t) => t)).toBeNull();
    expect(fieldProblem({}, automatic, (t) => t)).toBeNull();
    // PKCE's own settings are an object the core reads: nothing to flag.
    expect(fieldProblem({ PKCE: { "Code Challenge Method": "plain" } }, AUTHORIZATION_CODE.fields.find((f) => f.key === "PKCE")!, (t) => t)).toBeNull();
  });

  it("don't write the default into an entry that doesn't have the key", () => {
    const value: Record<string, unknown> = {};
    setChoice(value, placement, "basic");
    setToggle(value, automatic, true);
    expect(value).toEqual({});
    setChoice(value, placement, "none");
    setToggle(value, automatic, false);
    expect(value).toEqual({ "Client Credentials": "none", "Acquire Automatically": false });
    // Once the key is there it says what was chosen, the default included.
    setChoice(value, placement, "basic");
    setToggle(value, automatic, true);
    expect(value).toEqual({ "Client Credentials": "basic", "Acquire Automatically": true });
  });
});

describe("the Client Secret", () => {
  it("is empty, a reference to one variable, a literal, or some other expression", () => {
    expect(secretState({})).toEqual({ kind: "empty" });
    expect(secretState({ "Client Secret": "" })).toEqual({ kind: "empty" });
    expect(secretState({ "Client Secret": "{{clientSecret}}" })).toEqual({ kind: "reference", variable: "clientSecret" });
    expect(secretState({ "Client Secret": " {{ my.secret }} " })).toEqual({ kind: "reference", variable: "my.secret" });
    expect(secretState({ "Client Secret": "s3cr3t" })).toEqual({ kind: "literal", value: "s3cr3t" });
    expect(secretState({ "Client Secret": 12345 })).toEqual({ kind: "literal", value: "12345" });
    expect(secretState({ "Client Secret": "{{a}}-{{b}}" })).toEqual({ kind: "expression", text: "{{a}}-{{b}}" });
    expect(secretState({ "Client Secret": "{{$dotenv SECRET}}" })).toEqual({ kind: "expression", text: "{{$dotenv SECRET}}" });
  });

  it("typed into a new configuration becomes a Secret of the environment and a reference in the entry", () => {
    const value = newConfiguration();
    const dev = env([{ name: "baseUrl", value: "u", secret: false }], [{ name: "api", value }]);
    writeSecret(dev, [], dev.authConfigurations![0], "s");
    writeSecret(dev, [], dev.authConfigurations![0], "s3cr3t");
    expect(value["Client Secret"]).toBe("{{clientSecret}}");
    expect(dev.variables).toEqual([
      { name: "baseUrl", value: "u", secret: false },
      { name: "clientSecret", value: "s3cr3t", secret: true },
    ]);
    expect(JSON.stringify(value)).not.toContain("s3cr3t");
  });

  it("typed where the entry already refers to a variable changes that variable, and makes it a Secret", () => {
    const value: Record<string, unknown> = { "Client Secret": "{{token}}" };
    const dev = env([{ name: "token", value: "old", secret: false, jsonType: "number" }], [{ name: "api", value }]);
    writeSecret(dev, [], dev.authConfigurations![0], "new");
    expect(value["Client Secret"]).toBe("{{token}}");
    expect(dev.variables).toEqual([{ name: "token", value: "new", secret: true }]);
  });

  it("typed over a literal or another expression replaces it with a reference: no value typed here reaches the shared file", () => {
    for (const written of ["hand-written-secret", "{{a}}{{b}}"]) {
      const value: Record<string, unknown> = { "Client Secret": written };
      const dev = env([], [{ name: "api", value }]);
      writeSecret(dev, [], dev.authConfigurations![0], "{{typed}} is a value here");
      expect(value["Client Secret"]).toBe("{{clientSecret}}");
      expect(dev.variables).toEqual([{ name: "clientSecret", value: "{{typed}} is a value here", secret: true }]);
    }
  });

  it("moving a literal to the private file keeps its value as the Secret", () => {
    const value: Record<string, unknown> = { "Client Secret": "hand-written-secret" };
    const dev = env([], [{ name: "api", value }]);
    const state = secretState(value);
    if (state.kind !== "literal") throw new Error("a literal");
    writeSecret(dev, [], dev.authConfigurations![0], state.value);
    expect(value).toEqual({ "Client Secret": "{{clientSecret}}" });
    expect(dev.variables).toEqual([{ name: "clientSecret", value: "hand-written-secret", secret: true }]);
  });

  it("gets a variable of its own when clientSecret is another configuration's, a variable's or a shared variable's name", () => {
    const other: AuthConfigurationEntry = { name: "other", value: { "Client Secret": "{{clientSecret}}" } };
    const orders: AuthConfigurationEntry = { name: "orders api", value: {} };
    const dev = env([{ name: "clientSecret", value: "theirs", secret: true }], [other, orders]);
    writeSecret(dev, [], orders, "mine");
    expect(orders.value["Client Secret"]).toBe("{{ordersApiClientSecret}}");
    expect(dev.variables.find((v) => v.name === "clientSecret")!.value).toBe("theirs");

    const again: AuthConfigurationEntry = { name: "orders api", value: {} };
    const second = env([{ name: "ordersApiClientSecret", value: "x", secret: true }], [again]);
    writeSecret(second, [{ name: "clientSecret", value: "shared", secret: false }], again, "mine");
    expect(again.value["Client Secret"]).toBe("{{ordersApiClientSecret2}}");
  });

  it("emptied clears the Secret's value, or removes a literal", () => {
    const referring: AuthConfigurationEntry = { name: "api", value: { "Client Secret": "{{clientSecret}}" } };
    const dev = env([{ name: "clientSecret", value: "s", secret: true }], [referring]);
    writeSecret(dev, [], referring, "");
    expect(referring.value).toEqual({ "Client Secret": "{{clientSecret}}" });
    expect(dev.variables).toEqual([{ name: "clientSecret", value: "", secret: true }]);

    const literal: AuthConfigurationEntry = { name: "api", value: { "Client Secret": "lit" } };
    const plain = env([], [literal]);
    writeSecret(plain, [], literal, "");
    expect(literal.value).toEqual({});
    expect(plain.variables).toEqual([]);
  });
});

describe("custom request parameters", () => {
  it("are rows of name and value: a string, each element of an array, or an object's Value with its Use", () => {
    const written = { audience: "https://api", resource: ["a", "b"], prompt: { Value: "login", Use: "In Auth Request" }, plain: { Value: ["x", "y"] } };
    const rows = parameterRows(written)!;
    expect(rows).toEqual([
      { name: "audience", value: "https://api" },
      { name: "resource", value: "a" },
      { name: "resource", value: "b" },
      { name: "prompt", value: "login", use: "In Auth Request" },
      { name: "plain", value: "x", use: "" },
      { name: "plain", value: "y", use: "" },
    ]);
    expect(parametersValue(rows)).toEqual(written);
  });

  it("are none when the key is absent, and the key goes when the last row does", () => {
    expect(parameterRows(undefined)).toEqual([]);
    expect(parametersValue([])).toBeUndefined();
    expect(parametersValue([{ name: " ", value: "ignored" }])).toBeUndefined();
  });

  it("aren't offered as rows when the file has a shape rows can't write back unchanged", () => {
    expect(parameterRows("audience=x")).toBeNull();
    expect(parameterRows({ audience: 5 })).toBeNull();
    expect(parameterRows({ audience: ["only"] })).toBeNull();
    expect(parameterRows({ audience: { Value: "x", Use: "Everywhere", Extra: 1 } })).toBeNull();
  });

  it("a row typed in the form is written as a string, and a second of the same name makes an array", () => {
    expect(parametersValue([{ name: "audience", value: "a" }])).toEqual({ audience: "a" });
    expect(parametersValue([{ name: "audience", value: "a" }, { name: "x", value: "1" }, { name: "audience", value: "b" }])).toEqual({ audience: ["a", "b"], x: "1" });
  });
});

describe("a configuration's name", () => {
  it("must be there, be the only one of that name in its environment, and fit inside a reference", () => {
    expect(nameError("api", [])).toBeNull();
    expect(nameError("orders-api.v2", ["api"])).toBeNull();
    expect(nameError("  ", [])).toBe("Give the Auth configuration a name.");
    expect(nameError("api", ["api"])).toBe('This environment already has an Auth configuration named "api".');
    for (const bad of ['a"b', "a'b", "a,b", "a(b", "a)b", "a{b", "a}b"]) {
      expect(nameError(bad, []), bad).toBe('A name can\'t contain quotes, commas, brackets or braces: requests refer to it as {{$auth.token("name")}}.');
    }
  });
});

describe("copying a configuration to another environment", () => {
  it("adds a copy that shares nothing with the original, under the same name", () => {
    const original: AuthConfigurationEntry = { name: "api", value: { Type: "OAuth2", "Custom Request Parameters": { a: ["1", "2"] }, "Client Secret": "{{clientSecret}}" } };
    const prod: Environment = { name: "prod", variables: [] };
    copyConfiguration(original, prod);
    expect(prod.authConfigurations).toEqual([original]);
    (prod.authConfigurations![0].value["Custom Request Parameters"] as { a: string[] }).a.push("3");
    expect(original.value["Custom Request Parameters"]).toEqual({ a: ["1", "2"] });
    // The Secret's value stays in its own environment: the copy refers to the other environment's.
    expect(prod.variables).toEqual([]);
  });

  it("replaces a configuration of that name where it is", () => {
    const prod: Environment = { name: "prod", variables: [], authConfigurations: [{ name: "a", value: {} }, { name: "api", value: { old: true } }, { name: "z", value: {} }] };
    copyConfiguration({ name: "api", value: { Type: "OAuth2" } }, prod);
    expect(prod.authConfigurations).toEqual([{ name: "a", value: {} }, { name: "api", value: { Type: "OAuth2" } }, { name: "z", value: {} }]);
  });
});

// ---------------------------------------------------------------- the authorization code grant (#275)

const acField = <K extends string>(kind: K, key: string) => AUTHORIZATION_CODE.fields.find((f) => f.kind === kind && f.key === key) as never;
const SIGN_IN = {
  Type: "OAuth2",
  "Grant Type": "Authorization Code",
  "Auth URL": "https://id.example.com/authorize",
  "Token URL": "https://id.example.com/token",
  "Redirect URL": "http://localhost:8765/callback",
  "Client ID": "app",
};
/** A resolver for values with no variables in them. */
const asWritten = (text: string) => text;

describe("the authorization code grant", () => {
  it("is spelled as the core and the research note spell it", () => {
    for (const written of [KEYS.authUrl, KEYS.redirectUrl, KEYS.pkce, AUTHORIZATION_CODE.value]) expect(core, written).toContain(`= "${written}";`);
    expect(research).toContain("| `Use ID Token` |");
    expect(KEYS.useIdToken).toBe("Use ID Token");
  });

  it("is a grant the form edits, with the keys HttpDesk honours for it", () => {
    expect(grantOf({ Type: "OAuth2", "Grant Type": "authorization code" })).toBe(AUTHORIZATION_CODE);
    expect(AUTHORIZATION_CODE.fields.map((f) => f.key)).toEqual([
      "Auth URL",
      "Token URL",
      "Redirect URL",
      "Client ID",
      "Client Secret",
      "Client Credentials",
      "Scope",
      "PKCE",
      "Use ID Token",
      "Acquire Automatically",
      "Custom Request Parameters",
    ]);
  });

  it("has PKCE on unless the file says false, and turning it off writes false", () => {
    const pkce = acField("toggle", KEYS.pkce) as ToggleField;
    const value: Record<string, unknown> = { ...SIGN_IN };
    expect(toggleOf(value, pkce)).toBe(true);
    // The object form chooses a method: still on.
    expect(toggleOf({ PKCE: { "Code Challenge Method": "plain" } }, pkce)).toBe(true);
    setToggle(value, pkce, false);
    expect(value.PKCE).toBe(false);
    expect(toggleOf(value, pkce)).toBe(false);
  });

  it("has Use ID Token off unless the file says true", () => {
    const useIdToken = acField("toggle", KEYS.useIdToken) as ToggleField;
    const value: Record<string, unknown> = { ...SIGN_IN };
    expect(toggleOf(value, useIdToken)).toBe(false);
    setToggle(value, useIdToken, true);
    expect(value["Use ID Token"]).toBe(true);
  });
});

describe("switching grant", () => {
  it("keeps what both grants have and takes the old grant's own keys out of the entry", () => {
    const value: Record<string, unknown> = { ...SIGN_IN, "Client Secret": "{{secret}}", Scope: "read", PKCE: false, "Custom Request Headers": { a: "b" } };
    switchGrant(value, CLIENT_CREDENTIALS);
    expect(value).toEqual({
      Type: "OAuth2",
      "Grant Type": "Client Credentials",
      "Token URL": "https://id.example.com/token",
      "Client ID": "app",
      "Client Secret": "{{secret}}",
      Scope: "read",
      "Custom Request Headers": { a: "b" },
    });
    expect(grantOf(value)).toBe(CLIENT_CREDENTIALS);
  });

  it("gives them back on a switch back, with what was edited meanwhile", () => {
    const value: Record<string, unknown> = { ...SIGN_IN, PKCE: false };
    switchGrant(value, CLIENT_CREDENTIALS);
    setText(value, "Token URL", "https://other.example.com/token");
    switchGrant(value, AUTHORIZATION_CODE);
    expect(value).toEqual({ ...SIGN_IN, "Token URL": "https://other.example.com/token", PKCE: false });
  });

  it("to the grant it already has changes nothing, not even how the file spells it", () => {
    const value = { Type: "OAuth2", "Grant Type": "client credentials", "Auth URL": "kept" };
    switchGrant(value, CLIENT_CREDENTIALS);
    expect(value).toEqual({ Type: "OAuth2", "Grant Type": "client credentials", "Auth URL": "kept" });
  });
});

describe("what the form flags before a send", () => {
  const redirect = acField("text", KEYS.redirectUrl) as Field;

  it("a required key left empty, for the authorization code grant", () => {
    const value = { Type: "OAuth2", "Grant Type": "Authorization Code" };
    const flagged = AUTHORIZATION_CODE.fields.filter((f) => fieldProblem(value, f, asWritten) !== null).map((f) => f.key);
    expect(flagged).toEqual(["Auth URL", "Token URL", "Redirect URL", "Client ID"]);
    expect(fieldProblem(value, redirect, asWritten)).toBe("Redirect URL is required.");
    expect(fieldProblem({ "Redirect URL": "   " }, redirect, asWritten)).toBe("Redirect URL is required.");
  });

  it("the keys the client credentials grant can't do without: the Token URL, the Client ID, and the Client Secret unless client credentials aren't sent", () => {
    const flagged = (value: AuthConfigurationValue, resolve: (text: string) => string | null = asWritten) =>
      CLIENT_CREDENTIALS.fields.filter((f) => fieldProblem(value, f, resolve) !== null).map((f) => f.key);
    const empty = { Type: "OAuth2", "Grant Type": "Client Credentials" };
    expect(flagged(empty)).toEqual(["Token URL", "Client ID", "Client Secret"]);
    expect(fieldProblem(empty, field("secret", KEYS.clientSecret), asWritten)).toBe("Client Secret is required.");
    // `none` sends neither the ID nor the secret, so only the secret can be left out (the core's rule).
    expect(flagged({ ...empty, "Client Credentials": "none" })).toEqual(["Token URL", "Client ID"]);
    expect(flagged({ ...empty, "Client Credentials": " None " })).toEqual(["Token URL", "Client ID"]);
    const complete = { ...empty, "Token URL": "https://id.example.com/token", "Client ID": "desk", "Client Secret": "{{clientSecret}}" };
    expect(flagged(complete, () => "s3cr3t")).toEqual([]);
    // An emptied field leaves the reference with an empty Secret behind it: still no secret.
    expect(flagged(complete, () => "")).toEqual(["Client Secret"]);
    // A Secret this environment doesn't define isn't judged here: the send says so.
    expect(flagged(complete, () => null)).toEqual([]);
    // The authorization code grant works without one, as a public client.
    expect(fieldProblem({ Type: "OAuth2", "Grant Type": "Authorization Code" }, AUTHORIZATION_CODE.fields.find((f) => f.kind === "secret")!, asWritten)).toBeNull();
  });

  it("nothing in a complete configuration", () => {
    expect(AUTHORIZATION_CODE.fields.map((f) => fieldProblem(SIGN_IN, f, asWritten)).filter(Boolean)).toEqual([]);
  });

  it("accepts a Redirect URL on localhost or 127.0.0.1 over http with its port written", () => {
    for (const url of ["http://localhost:8765/callback", "http://127.0.0.1:12345", "http://localhost:80/", " http://LOCALHOST:8765/a?b=c "]) expect(redirectProblem(url), url).toBeNull();
  });

  it("says why any other Redirect URL can't be used", () => {
    expect(redirectProblem("https://app.example.com/callback")).toContain("over plain http, not https");
    expect(redirectProblem("https://localhost:8765/callback")).toContain("over plain http, not https");
    expect(redirectProblem("http://app.example.com:8765/callback")).toContain("app.example.com is not a loopback address");
    expect(redirectProblem("http://[::1]:8765/callback")).toContain("is not a loopback address");
    expect(redirectProblem("http://localhost/callback")).toContain("Add the port");
    // A port somewhere else in the URL is not the one to listen on.
    expect(redirectProblem("http://localhost/callback?next=http://localhost:80")).toContain("Add the port");
    expect(redirectProblem("http://user:pw@localhost:8765/")).toContain("user name or password");
    expect(redirectProblem("http://user@localhost:8765/callback")).toContain("user name or password");
    expect(redirectProblem("http://localhost:0/callback")).toContain("Port 0");
    expect(redirectProblem("localhost")).toContain("isn't a URL");
  });

  // The same URLs as `a_redirect_url_is_one_httpdesk_can_listen_on_or_refused` in the
  // core's auth/config.rs: the form flags exactly what a send would refuse.
  it("agrees with the core about every Redirect URL", () => {
    const listenable = ["http://localhost:8765/callback", "http://127.0.0.1:12345", "http://localhost:80/", "http://127.0.0.1:80", " http://LOCALHOST:8765/a?b=c ", "http://localhost:65535"];
    const refused = [
      "http://localhost/callback",
      "http://localhost:/callback",
      "http://localhost:0/callback",
      "http://localhost:65536/callback",
      "http://localhost/callback?next=//localhost:80/",
      "http://localhost/callback#//localhost:80",
      "http://localhost/a//localhost:80/b",
      "http://127.0.0.1?to=http://127.0.0.1:80",
      "http://localhost\\:80",
      "http://localhost\\//localhost:80",
      "http://user@localhost:80/callback",
      "http://user@localhost:8765/callback",
      "http://:pw@localhost:8765/callback",
      "http://@localhost:80/callback",
      "https://localhost:8765/callback",
      "http://app.example.com:8765/callback",
      "http://[::1]:8765/callback",
      "http://0.0.0.0:8765/callback",
      "localhost:8765",
      "",
    ];
    for (const url of listenable) expect(redirectProblem(url), url).toBeNull();
    for (const url of refused) expect(redirectProblem(url), url).not.toBeNull();
  });

  it("judges a Redirect URL by what its variables resolve to, and not at all when they can't be resolved", () => {
    const value = { "Redirect URL": "{{redirect}}" };
    expect(fieldProblem(value, redirect, () => "https://app.example.com/cb")).toContain("over plain http");
    expect(fieldProblem(value, redirect, () => "http://localhost:8765/cb")).toBeNull();
    expect(fieldProblem(value, redirect, () => null)).toBeNull();
  });
});

describe("a configuration the form doesn't edit", () => {
  it("says why: a Mock type, another type, or a grant HttpDesk doesn't support", () => {
    expect(unsupportedReason({ Type: "Mock", Token: "t" })).toBe("It has Type Mock: requests get the Token written in it, in place of one from an identity provider.");
    expect(unsupportedReason({ Type: "SAML" })).toBe("It has Type SAML, which HttpDesk doesn't support: it reads OAuth2 and Mock configurations.");
    // The core reads a Mock (#268), so requests can use one; nothing else the form doesn't edit.
    expect(usableAsWritten({ Type: "mock", Token: "t" })).toBe(true);
    expect(usableAsWritten({ Type: "SAML" })).toBe(false);
    expect(usableAsWritten({ Type: "OAuth2", "Grant Type": "Password" })).toBe(false);
    expect(unsupportedReason({ Type: "OAuth2", "Grant Type": "Password" })).toBe(
      "It has Grant Type Password, which HttpDesk doesn't support: it acquires tokens with client credentials and authorization code.",
    );
    expect(unsupportedReason({ Type: "OAuth2" })).toContain("It has no Grant Type");
    expect(unsupportedReason({})).toContain("It has no Type");
  });

  it("shows its keys as the file has them, with a credential written out masked", () => {
    expect(readOnlyRows({ Type: "Mock", Token: "abc", "ID Token": "{{idToken}}", Extra: { a: 1 }, On: true })).toEqual([
      { key: "Type", text: "Mock", masked: false },
      { key: "Token", text: "abc", masked: true },
      { key: "ID Token", text: "{{idToken}}", masked: false },
      { key: "Extra", text: '{"a":1}', masked: false },
      { key: "On", text: "true", masked: false },
    ]);
  });

  it("has none for one it edits", () => {
    expect(unsupportedReason(SIGN_IN)).toBeNull();
    expect(unsupportedReason(newConfiguration())).toBeNull();
  });
});

describe("an optional client secret (a public client)", () => {
  it("left empty writes no key and no Secret", () => {
    const configuration: AuthConfigurationEntry = { name: "user", value: { ...SIGN_IN } };
    const environment = env([], [configuration]);
    writeSecret(environment, [], configuration, "", KEYS.clientSecret, true);
    expect(configuration.value).toEqual(SIGN_IN);
    expect(environment.variables).toEqual([]);
  });

  it("typed and then emptied takes back the key and the Secret it made", () => {
    const configuration: AuthConfigurationEntry = { name: "user", value: { ...SIGN_IN } };
    const environment = env([{ name: "baseUrl", value: "u", secret: false }], [configuration]);
    writeSecret(environment, [], configuration, "s", KEYS.clientSecret, true);
    expect(configuration.value["Client Secret"]).toBe("{{clientSecret}}");
    writeSecret(environment, [], configuration, "", KEYS.clientSecret, true);
    expect(configuration.value).toEqual(SIGN_IN);
    expect(environment.variables).toEqual([{ name: "baseUrl", value: "u", secret: false }]);
  });

  it("emptied removes the key and leaves a Secret that was there before, or that another configuration uses", () => {
    const configuration: AuthConfigurationEntry = { name: "user", value: { ...SIGN_IN, "Client Secret": "{{token}}" } };
    const environment = env([{ name: "token", value: "t", secret: true }], [configuration]);
    writeSecret(environment, [], configuration, "", KEYS.clientSecret, true);
    expect(configuration.value).toEqual(SIGN_IN);
    expect(environment.variables).toEqual([{ name: "token", value: "t", secret: true }]);

    const first: AuthConfigurationEntry = { name: "a", value: { ...SIGN_IN } };
    const second: AuthConfigurationEntry = { name: "b", value: { ...SIGN_IN } };
    const both = env([], [first, second]);
    writeSecret(both, [], first, "s", KEYS.clientSecret, true);
    second.value["Client Secret"] = "{{clientSecret}}";
    writeSecret(both, [], first, "", KEYS.clientSecret, true);
    expect(both.variables).toEqual([{ name: "clientSecret", value: "s", secret: true }]);
  });
});

describe("the form's sections", () => {
  it("group each grant's fields as Endpoints, Client, Token and Custom request parameters, in that order", () => {
    const sectionsOf = (fields: Field[]) => SECTIONS.map((s) => ({ section: s.label, keys: fields.filter((f) => f.section === s.id).map((f) => f.key) })).filter((s) => s.keys.length);
    expect(sectionsOf(CLIENT_CREDENTIALS.fields)).toEqual([
      { section: "Endpoints", keys: ["Token URL"] },
      { section: "Client", keys: ["Client ID", "Client Secret", "Client Credentials"] },
      { section: "Token", keys: ["Scope", "Acquire Automatically"] },
      { section: "Custom request parameters", keys: ["Custom Request Parameters"] },
    ]);
    expect(sectionsOf(AUTHORIZATION_CODE.fields)).toEqual([
      { section: "Endpoints", keys: ["Auth URL", "Token URL", "Redirect URL"] },
      { section: "Client", keys: ["Client ID", "Client Secret", "Client Credentials"] },
      { section: "Token", keys: ["Scope", "PKCE", "Use ID Token", "Acquire Automatically"] },
      { section: "Custom request parameters", keys: ["Custom Request Parameters"] },
    ]);
  });

  it("label Use ID Token for what it does", () => {
    const useIdToken = AUTHORIZATION_CODE.fields.find((f) => f.key === KEYS.useIdToken)!;
    expect(useIdToken.label).toBe("$auth.token returns the ID token");
    expect(useIdToken.help).toContain("$auth.idToken");
  });
});

describe("what keeps a configuration from being saved", () => {
  it("is every field the form flags as an error, in the form's order, and no switch the file wrote its own way", () => {
    const value = { Type: "OAuth2", "Grant Type": "Authorization Code", "Redirect URL": "https://app.example.com/cb", "Acquire Automatically": "false" };
    expect(configurationErrors(value, asWritten).map((e) => e.label)).toEqual(["Auth URL", "Token URL", "Redirect URL", "Client ID"]);
    expect(configurationErrors(value, asWritten)[2]).toMatchObject({ key: "Redirect URL", text: expect.stringContaining("over plain http") });
    expect(configurationErrors(SIGN_IN, asWritten)).toEqual([]);
  });

  it("is nothing for a configuration the form doesn't edit: it is kept as written", () => {
    expect(configurationErrors({ Type: "OAuth2", "Grant Type": "Password" }, asWritten)).toEqual([]);
    expect(configurationErrors({ Type: "Mock" }, asWritten)).toEqual([]);
  });

  it("is an error in red; what the file wrote its own way is a warning in amber", () => {
    expect(problemTone(field("text", KEYS.tokenUrl))).toBe("error");
    expect(problemTone(field("secret", KEYS.clientSecret))).toBe("error");
    expect(problemTone(automatic)).toBe("warning");
  });
});

describe("what a configuration's row in the list says", () => {
  it("names its grant, or why the form only shows it", () => {
    expect(configurationKind({ Type: "OAuth2", "Grant Type": "Client Credentials" })).toEqual({ text: "Client credentials", readOnly: false, usable: true });
    expect(configurationKind({ Type: "oauth2", "Grant Type": "authorization code" })).toEqual({ text: "Authorization code", readOnly: false, usable: true });
    expect(configurationKind({ Type: "Mock", Token: "t" })).toEqual({ text: "Mock token", readOnly: true, usable: true });
    expect(configurationKind({ Type: "OAuth2", "Grant Type": "Password" })).toEqual({
      text: "Password (unsupported)",
      readOnly: true,
      usable: false,
      reason: "HttpDesk doesn't support Grant Type Password",
    });
    expect(configurationKind({ Type: "SAML" })).toEqual({ text: "SAML (unsupported)", readOnly: true, usable: false, reason: "HttpDesk doesn't support Type SAML" });
    expect(configurationKind({})).toEqual({ text: "No Type (unsupported)", readOnly: true, usable: false, reason: "it has no Type" });
  });
});

describe("what Save refuses", () => {
  const complete = { Type: "OAuth2", "Grant Type": "Client Credentials", "Token URL": "https://id/token", "Client ID": "c", "Client Credentials": "none" };
  const incomplete = { Type: "OAuth2", "Grant Type": "Client Credentials" };
  const set = (configurations: Record<string, AuthConfigurationEntry[]>) => ({
    shared: [],
    environments: Object.entries(configurations).map(([name, authConfigurations]) => ({ name, variables: [], authConfigurations })),
    privateFileIgnored: null,
  });

  it("is a new or edited configuration with errors; one saved as it is now is left alone, whatever it has", () => {
    const saved = set({ dev: [{ name: "old", value: incomplete }, { name: "kept", value: complete }] });
    const edited = set({
      dev: [
        { name: "old", value: incomplete },
        { name: "kept", value: { ...complete, "Token URL": "" } },
        { name: "new", value: incomplete },
      ],
      prod: [{ name: "fine", value: complete }],
    });
    const problems = saveProblems(edited, saved, () => asWritten);
    expect(problems.map((p) => [p.environment, p.name, p.errors.map((e) => e.label)])).toEqual([
      ["dev", "kept", ["Token URL"]],
      ["dev", "new", ["Token URL", "Client ID", "Client Secret"]],
    ]);
  });

  it("says how many problems, and where", () => {
    const one = { environment: "dev", name: "api", errors: [{ key: "Token URL", label: "Token URL", text: "" }, { key: "Client ID", label: "Client ID", text: "" }] };
    expect(saveProblemsText([one])).toBe("2 problems in api: Token URL, Client ID");
    expect(saveProblemsText([{ ...one, errors: one.errors.slice(1) }])).toBe("1 problem in api: Client ID");
    expect(saveProblemsText([one, { ...one, name: "login" }])).toBe("4 problems in 2 Auth configurations. In api: Token URL, Client ID");
  });
});
