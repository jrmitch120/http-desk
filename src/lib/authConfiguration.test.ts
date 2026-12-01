import { describe, expect, it } from "vitest";
import core from "../../crates/httpdesk-core/src/auth/config.rs?raw";
import formCases from "../../crates/httpdesk-core/tests/fixtures/auth-form-cases.json";
import {
  CLIENT_CREDENTIALS,
  GRANTS,
  KEYS,
  choiceOf,
  copyConfiguration,
  grantOf,
  nameError,
  newConfiguration,
  parameterRows,
  parametersValue,
  secretState,
  setChoice,
  setText,
  setToggle,
  textOf,
  toggleOf,
  unknownKeys,
  writeSecret,
  type ChoiceField,
  type AuthConfigurationValue,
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
    expect(CLIENT_CREDENTIALS.fields.map((f) => f.key)).toEqual(["Token URL", "Client ID", "Client Secret", "Scope", "Client Credentials", "Acquire Automatically", "Custom Request Parameters"]);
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
    expect(toggleOf({ "Acquire Automatically": "False" }, automatic)).toBe(false);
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
