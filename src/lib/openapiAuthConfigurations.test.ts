// What the OpenAPI importer generates is what the Environments modal edits (#276): the
// Auth configurations in `generated-auth-configurations.json`, which
// `crates/httpdesk-core/tests/openapi.rs` checks the importer generates (and the core's
// reader accepts), each get a grant's form with a field for every key.
import { describe, expect, it } from "vitest";
import generated from "../../crates/httpdesk-core/tests/fixtures/openapi/generated-auth-configurations.json";
import { grantOf, nameError, redirectProblem, secretState, textOf, toggleOf, unknownKeys, type AuthConfigurationValue, type ToggleField } from "./authConfiguration";

const configurations = Object.entries(generated.configurations as Record<string, AuthConfigurationValue>);

describe("an Auth configuration the OpenAPI importer generated", () => {
  it("covers both grants the importer writes", () => {
    expect(configurations.map(([, value]) => value["Grant Type"])).toEqual(["Client Credentials", "Authorization Code"]);
  });

  it.each(configurations)("%s is edited by its grant's form, which has a field for every key", (_name, value) => {
    const grant = grantOf(value);
    expect(grant?.value).toBe(value["Grant Type"]);
    expect(unknownKeys(value, grant!)).toEqual([]);
  });

  it.each(configurations)("%s keeps its client secret in a Secret, and its client ID in a variable the form shows", (_name, value) => {
    expect(secretState(value)).toEqual({ kind: "reference", variable: "clientSecret" });
    expect(textOf(value, "Client ID")).toBe("{{clientId}}");
  });

  it("shows the authorization-code configuration with PKCE on", () => {
    const value = generated.configurations.user_login as AuthConfigurationValue;
    const pkce = grantOf(value)!.fields.find((f) => f.key === "PKCE") as ToggleField;
    expect(pkce.kind).toBe("toggle");
    expect(value.PKCE).toBe(true);
    expect(toggleOf(value, pkce)).toBe(true);
  });

  it("gives the authorization-code configuration a Redirect URL the form accepts: loopback, with its port written", () => {
    const value = generated.configurations.user_login as AuthConfigurationValue;
    expect(textOf(value, "Redirect URL")).toBe("http://localhost:8765/callback");
    expect(redirectProblem(textOf(value, "Redirect URL"))).toBeNull();
  });

  it.each(configurations)("%s has a name the form accepts", (name) => {
    expect(nameError(name, [])).toBeNull();
  });
});
