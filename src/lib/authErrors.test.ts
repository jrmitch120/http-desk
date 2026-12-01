import { describe, expect, it, vi } from "vitest";
import { describeSendError, sendErrorFix, toSendError } from "./sendError";
import type { AuthErrorDetails } from "./authErrors";
import type { SendError } from "./types";

const auth = (details: AuthErrorDetails): SendError => ({ kind: "auth", message: "the core's message", details });

describe("a send blocked by an Auth configuration", () => {
  it("is a classified send error, kept as it is", () => {
    const e = auth({ name: "api", reason: "provider", status: 401, body: '{"error":"invalid_client"}' });
    expect(toSendError(e)).toBe(e);
  });

  it("says the identity provider refused, and what to check in the configuration", () => {
    const e = auth({ name: "api", reason: "provider", status: 401, body: '{"error":"invalid_client"}' });
    expect(describeSendError(e)).toEqual({
      heading: "The identity provider refused the token request",
      hint: "Nothing was sent to the API. Check the Client ID, Client Secret and Scope of Auth configuration `api`.",
    });
    expect(sendErrorFix(e)).toBeNull();
  });

  it("points at the Token URL when the token request got no answer or no token", () => {
    expect(describeSendError(auth({ name: "api", reason: "tokenRequest", url: "https://idp.example.com/token" }))).toEqual({
      heading: "Token request failed",
      hint: "Nothing was sent to the API. Check the Token URL of Auth configuration `api`, and that the identity provider is reachable.",
    });
    expect(describeSendError(auth({ name: "api", reason: "invalidResponse" }))).toEqual({
      heading: "The identity provider gave no token",
      hint: "Nothing was sent to the API. Check that the Token URL of Auth configuration `api` is the identity provider's token endpoint.",
    });
  });

  it("offers to choose an environment when none is selected", () => {
    const e = auth({ name: "api", reason: "noEnvironment" });
    expect(describeSendError(e)).toEqual({ heading: "No environment for the Auth configuration", hint: "Nothing was sent." });
    const fix = sendErrorFix(e)!;
    expect(fix.label).toBe("Choose environment");
    const actions = { openSettings: vi.fn(), showRequestSettings: vi.fn(), chooseEnvironment: vi.fn(), sendFirst: vi.fn() };
    fix.run(actions, "tab-1");
    expect(actions.chooseEnvironment).toHaveBeenCalledOnce();
  });

  it.each([
    [{ name: "api", reason: "noConfiguration", environment: "dev" }, "Auth configuration not found"],
    [{ name: "api", reason: "unsupportedType", value: "Kerberos" }, "Auth configuration not supported"],
    [{ name: "api", reason: "unsupportedGrant", value: "Implicit" }, "Auth configuration not supported"],
    [{ name: "api", reason: "missingKey", key: "Token URL" }, "Auth configuration incomplete"],
    [{ name: "api", reason: "undefinedVariables", environment: "dev", variables: ["clientSecret"] }, "Undefined variables in the Auth configuration"],
    [{ name: "api", reason: "notAcquired" }, "No token acquired"],
  ] satisfies [AuthErrorDetails, string][])("a configuration problem (%o) is headed %s, and the core's message says the rest", (details, heading) => {
    expect(describeSendError(auth(details))).toEqual({ heading, hint: "Nothing was sent." });
    expect(sendErrorFix(auth(details))).toBeNull();
  });

  it("still explains a reason this build doesn't know", () => {
    const e = auth({ name: "api", reason: "somethingNew" } as unknown as AuthErrorDetails);
    expect(describeSendError(e)).toEqual({ heading: "Could not get a token", hint: "Nothing was sent." });
    expect(sendErrorFix(e)).toBeNull();
  });
});
