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
    const actions = { openSettings: vi.fn(), showRequestSettings: vi.fn(), chooseEnvironment: vi.fn(), sendFirst: vi.fn(), openAuthConfigurationsFor: vi.fn(), acquireTokenFor: vi.fn() };
    fix.run(actions, "tab-1");
    expect(actions.chooseEnvironment).toHaveBeenCalledOnce();
  });

  it("offers to open the Environments modal on the environment that lacks the configuration", () => {
    const e = auth({ name: "api", reason: "noConfiguration", environment: "dev" });
    expect(describeSendError(e)).toEqual({ heading: "Auth configuration not found", hint: "Nothing was sent." });
    const fix = sendErrorFix(e)!;
    expect(fix.label).toBe("Open Environments");
    const actions = { openSettings: vi.fn(), showRequestSettings: vi.fn(), chooseEnvironment: vi.fn(), sendFirst: vi.fn(), openAuthConfigurationsFor: vi.fn(), acquireTokenFor: vi.fn() };
    fix.run(actions, "tab-1");
    expect(actions.openAuthConfigurationsFor).toHaveBeenCalledExactlyOnceWith("tab-1", "dev");
  });

  it.each([
    [{ name: "api", reason: "readsOutside", key: "Token URL", variable: "{{$processEnv HOME}}" }, "Auth configuration not supported"],
    [{ name: "api", reason: "noIdToken" }, "No ID token"],
    [{ name: "api", reason: "unsupportedType", value: "Kerberos" }, "Auth configuration not supported"],
    [{ name: "api", reason: "unsupportedGrant", value: "Implicit" }, "Auth configuration not supported"],
    [{ name: "api", reason: "missingKey", key: "Token URL" }, "Auth configuration incomplete"],
    [{ name: "api", reason: "undefinedVariables", environment: "dev", variables: ["clientSecret"] }, "Undefined variables in the Auth configuration"],
    [{ name: "api", reason: "notAcquired" }, "No token acquired"],
  ] satisfies [AuthErrorDetails, string][])("a configuration problem (%o) is headed %s, and the core's message says the rest", (details, heading) => {
    expect(describeSendError(auth(details))).toEqual({ heading, hint: "Nothing was sent." });
    expect(sendErrorFix(auth(details))).toBeNull();
  });

  it.each([
    [{ name: "api", reason: "unsupportedValue", key: "PKCE.Code Challenge Method", value: "MD5" }, "Auth configuration not supported"],
    [{ name: "api", reason: "redirectNotLoopback", url: "https://app.example.com/callback" }, "Redirect URL not supported"],
  ] satisfies [AuthErrorDetails, string][])("a sign-in configuration problem (%o) is headed %s", (details, heading) => {
    expect(describeSendError(auth(details))).toEqual({ heading, hint: "Nothing was sent." });
    expect(sendErrorFix(auth(details))).toBeNull();
  });

  it("offers to acquire the token a send doesn't acquire for a configuration with Acquire Automatically off", () => {
    const e = auth({ name: "api", reason: "automaticAcquisitionOff" });
    expect(describeSendError(e)).toEqual({
      heading: "No token acquired",
      hint: "Nothing was sent. A send doesn't acquire a token for Auth configuration `api`, which has \"Acquire Automatically\": false. Acquire one, then send again.",
    });
    const fix = sendErrorFix(e)!;
    expect(fix.label).toBe("Acquire token");
    const actions = { openSettings: vi.fn(), showRequestSettings: vi.fn(), chooseEnvironment: vi.fn(), sendFirst: vi.fn(), openAuthConfigurationsFor: vi.fn(), acquireTokenFor: vi.fn() };
    fix.run(actions, "tab-1");
    expect(actions.acquireTokenFor).toHaveBeenCalledExactlyOnceWith("tab-1", "api");
  });

  it("says a Run doesn't wait for a sign-in, and that one sign-in is enough", () => {
    expect(describeSendError(auth({ name: "api", reason: "signInNeeded" }))).toEqual({
      heading: "Sign-in needed",
      hint: "Nothing was sent for this request. The Acquired token is kept for the Session, so one sign-in is enough for the Run.",
    });
  });

  it("names a redirect port that is in use as that, and any other failure to listen as unavailable", () => {
    const hint = "Nothing was sent, and the browser wasn't opened. HttpDesk listens on the port only while a sign-in for Auth configuration `api` is in progress.";
    expect(describeSendError(auth({ name: "api", reason: "portUnavailable", port: 8765, inUse: true }))).toEqual({ heading: "Redirect port in use", hint });
    expect(describeSendError(auth({ name: "api", reason: "portUnavailable", port: 80, inUse: false }))).toEqual({ heading: "Redirect port unavailable", hint });
  });

  it("explains a sign-in that timed out, was refused, or whose browser didn't open", () => {
    expect(describeSendError(auth({ name: "api", reason: "signInTimedOut", host: "idp.example.com" }))).toEqual({
      heading: "Sign-in timed out",
      hint: "Nothing was sent to the API. The browser tab that was opened no longer leads anywhere: send again for a new one.",
    });
    expect(describeSendError(auth({ name: "api", reason: "signInRefused", error: "access_denied", description: null }))).toEqual({
      heading: "The identity provider refused the sign-in",
      hint: "Nothing was sent to the API. Check the Client ID, Scope and Redirect URL of Auth configuration `api` against what is registered with the identity provider.",
    });
    expect(describeSendError(auth({ name: "api", reason: "browserNotOpened" }))).toEqual({
      heading: "Could not open the browser",
      hint: "Nothing was sent. Check the Auth URL of Auth configuration `api`.",
    });
  });

  it("says that a token acquired for a Session cleared meanwhile was discarded", () => {
    expect(describeSendError(auth({ name: "api", reason: "sessionCleared" }))).toEqual({
      heading: "Session cleared while acquiring the token",
      hint: "Nothing was sent to the API. A token acquired for a Session that has since been cleared is discarded.",
    });
    expect(sendErrorFix(auth({ name: "api", reason: "sessionCleared" }))).toBeNull();
  });

  it("still explains a reason this build doesn't know", () => {
    const e = auth({ name: "api", reason: "somethingNew" } as unknown as AuthErrorDetails);
    expect(describeSendError(e)).toEqual({ heading: "Could not get a token", hint: "Nothing was sent." });
    expect(sendErrorFix(e)).toBeNull();
  });
});
