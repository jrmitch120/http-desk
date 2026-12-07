import { describe, expect, it } from "vitest";
import tokens from "../../crates/httpdesk-core/src/auth/tokens.rs?raw";
import { authTokenCard, heldTokenText, nextHeldTokenCheck, configurationProblem, EXPIRY_MARGIN_MS, nextStatusCheck, providerError, tokenRequestText, testWorkedText, tokenStatusShort, tokenStatusText } from "./authStatus";
import type { HeldToken, TokenStatus } from "./types";

/** No token, for a configuration a send acquires one for: what `but` doesn't say otherwise. */
const status = (but: Partial<TokenStatus> = {}): TokenStatus => ({ held: false, expiresAt: null, refreshable: false, acquiredBySend: true, ...but });

describe("tokenStatusText (what the Auth editor says of the Acquired token)", () => {
  const now = new Date(2026, 11, 1, 9, 0, 0);

  it("says none is held, and that a send acquires one", () => {
    expect(tokenStatusText(status(), now)).toBe("No Acquired token. Sending the request acquires one.");
  });

  it("says an expired token is refreshed by the next send while its refresh token is held", () => {
    expect(tokenStatusText(status({ refreshable: true }), now)).toBe("The Acquired token has expired. Sending the request refreshes it, without a new sign-in.");
  });

  it("doesn't say a send acquires or refreshes one for a configuration with Acquire Automatically off", () => {
    expect(tokenStatusText(status({ acquiredBySend: false }), now)).toBe('No Acquired token. A send doesn\'t acquire one ("Acquire Automatically": false): use Get token.');
    expect(tokenStatusText(status({ acquiredBySend: false, refreshable: true }), now)).toBe(
      'The Acquired token has expired. A send doesn\'t refresh it ("Acquire Automatically": false): use Get token.',
    );
    // A held token is held, whoever acquired it.
    expect(tokenStatusText(status({ held: true, acquiredBySend: false }), now)).toBe("Acquired token held for this Session. The identity provider gave it no expiry.");
  });

  it("says when a held token expires: the time today, the date too on another day", () => {
    const today = new Date(2026, 11, 1, 9, 59, 30);
    expect(tokenStatusText(status({ held: true, expiresAt: today.toISOString() }), now)).toBe(`Acquired token held. It expires at ${today.toLocaleTimeString()}.`);
    const later = new Date(2026, 11, 3, 8, 0, 0);
    expect(tokenStatusText(status({ held: true, expiresAt: later.toISOString() }), now)).toBe(`Acquired token held. It expires at ${later.toLocaleString()}.`);
  });

  it("says a token the identity provider gave no expiry for lasts for the Session", () => {
    expect(tokenStatusText(status({ held: true, expiresAt: null }), now)).toBe("Acquired token held for this Session. The identity provider gave it no expiry.");
  });
});

describe("configurationProblem (why a reference has no Auth configuration to act on)", () => {
  it("is none when the selected environment has the configuration", () => {
    expect(configurationProblem("api", "dev", ["admin", "api"])).toBeNull();
  });

  it("names the environment that lacks it", () => {
    expect(configurationProblem("api", "staging", [])).toBe('Environment "staging" has no Auth configuration `api`.');
  });

  it("asks for an environment when none is selected", () => {
    expect(configurationProblem("api", null, [])).toBe("No environment is selected. Auth configurations belong to one.");
  });
});

describe("nextStatusCheck (when a held token's status is worth reading again)", () => {
  const expiresAt = "2026-12-01T10:00:00.000Z";
  const at = (iso: string) => new Date(iso).getTime();

  it("is just after the token stops being used, 30 s before it expires", () => {
    expect(nextStatusCheck(status({ held: true, expiresAt }), at("2026-12-01T09:00:00.000Z"))).toBe(59 * 60_000 + 30_000 + 500);
  });

  it("is never sooner than a second away, so a token at its end isn't asked about in a loop", () => {
    expect(nextStatusCheck(status({ held: true, expiresAt }), at("2026-12-01T09:59:30.000Z"))).toBe(1000);
    expect(nextStatusCheck(status({ held: true, expiresAt }), at("2026-12-01T10:05:00.000Z"))).toBe(1000);
  });

  it("is never for no token, or one that doesn't expire", () => {
    expect(nextStatusCheck(status(), 0)).toBeNull();
    expect(nextStatusCheck(status({ held: true, expiresAt: null }), 0)).toBeNull();
    expect(nextStatusCheck(null, 0)).toBeNull();
  });
});

describe("tokenRequestText (the last token request, as text)", () => {
  it("is the request line, its headers and its body, as the core kept them (masked)", () => {
    const request = {
      method: "POST",
      url: "https://id.example.com/token",
      headers: [
        ["Authorization", "••••••••"],
        ["Content-Type", "application/x-www-form-urlencoded"],
      ] as [string, string][],
      bodyPreview: "grant_type=client_credentials&scope=read",
      bodySize: 40,
    };
    expect(tokenRequestText(request)).toBe(
      "POST https://id.example.com/token\nAuthorization: ••••••••\nContent-Type: application/x-www-form-urlencoded\n\ngrant_type=client_credentials&scope=read",
    );
  });

  it("has no blank line and body when the request had none", () => {
    expect(tokenRequestText({ method: "GET", url: "https://id.example.com/x", headers: [], bodyPreview: null, bodySize: 0 })).toBe("GET https://id.example.com/x");
  });
});

describe("authTokenCard (what a reference's hover card says it reads)", () => {
  const now = new Date(2026, 11, 1, 9, 0, 0);

  it("shows a held token masked, never the token, and until when it is held", () => {
    const at = new Date(2026, 11, 1, 9, 59, 30);
    expect(authTokenCard("api", "dev", ["api"], status({ held: true, expiresAt: at.toISOString() }), now)).toEqual({
      text: `•••••••• Acquired token of \`api\`, held until ${at.toLocaleTimeString()}`,
      bad: false,
    });
    expect(authTokenCard("api", "dev", ["api"], status({ held: true, expiresAt: null }), now).text).toBe("•••••••• Acquired token of `api`, held for this Session");
  });

  it("says a send acquires one when none is held, or the status isn't known", () => {
    const none = { text: "No Acquired token for `api` yet: sending the request acquires one", bad: false };
    expect(authTokenCard("api", "dev", ["api"], status(), now)).toEqual(none);
    expect(authTokenCard("api", "dev", ["api"], null, now)).toEqual(none);
  });

  it("says an expired token is refreshed by a send, and when a send acquires none at all", () => {
    expect(authTokenCard("api", "dev", ["api"], status({ refreshable: true }), now)).toEqual({ text: "The Acquired token of `api` has expired: sending the request refreshes it", bad: false });
    const off = 'a send doesn\'t acquire one ("Acquire Automatically": false). Use Get token on the Authorization tab';
    expect(authTokenCard("api", "dev", ["api"], status({ acquiredBySend: false }), now)).toEqual({ text: `No Acquired token for \`api\`: ${off}`, bad: false });
    expect(authTokenCard("api", "dev", ["api"], status({ acquiredBySend: false, refreshable: true }), now)).toEqual({ text: `The Acquired token of \`api\` has expired: ${off}`, bad: false });
  });

  it("says why a reference has no configuration, whatever the status", () => {
    expect(authTokenCard("nope", "dev", ["api"], null, now)).toEqual({ text: 'Environment "dev" has no Auth configuration `nope`.', bad: true });
    expect(authTokenCard("api", null, [], null, now)).toEqual({ text: "No environment is selected. Auth configurations belong to one.", bad: true });
  });
});

describe("EXPIRY_MARGIN_MS", () => {
  it("is the core's EXPIRY_MARGIN, so a status is read again just when the core stops using the token", () => {
    const seconds = /pub const EXPIRY_MARGIN: Duration = Duration::from_secs\((\d+)\);/.exec(tokens);
    expect(seconds, "the core no longer writes EXPIRY_MARGIN that way").not.toBeNull();
    expect(EXPIRY_MARGIN_MS).toBe(Number(seconds![1]) * 1000);
  });
});

describe("tokenStatusShort (the Environments window's line about a configuration's token)", () => {
  const now = new Date(2026, 11, 1, 9, 0, 0);
  it("says whether a token is held, and until when, without speaking of a request", () => {
    expect(tokenStatusShort(status(), now)).toBe("No Acquired token");
    expect(tokenStatusShort(status({ refreshable: true }), now)).toBe("The Acquired token has expired");
    expect(tokenStatusShort(status({ held: true, expiresAt: null }), now)).toBe("Acquired token held for this Session");
    expect(tokenStatusShort(status({ held: true, expiresAt: new Date(2026, 11, 1, 9, 59, 30).toISOString() }), now)).toMatch(/^Acquired token held until 9:59:30/);
  });
});

describe("providerError (an identity provider's refusal, readable)", () => {
  it("reads RFC 6749's error and its description from a JSON body", () => {
    expect(providerError('{"error":"invalid_client","error_description":"Unknown client"}')).toBe("Unknown client (invalid_client)");
  });
  it("says what a standard error means when no description is given", () => {
    expect(providerError('{"error":"invalid_scope"}')).toBe("The scope was refused (invalid_scope)");
    expect(providerError('{"error":"invalid_grant"}')).toBe("The grant or code was refused (invalid_grant)");
    expect(providerError('{"error":"custom_thing"}')).toBe("custom_thing");
  });
  it("reads a form-encoded body too", () => {
    expect(providerError("error=unauthorized_client&error_description=Not+allowed+here")).toBe("Not allowed here (unauthorized_client)");
  });
  it("is null for a body that isn't an OAuth error", () => {
    expect(providerError("<html>Bad gateway</html>")).toBeNull();
    expect(providerError('{"message":"nope"}')).toBeNull();
    expect(providerError("")).toBeNull();
  });
});

describe("testWorkedText (the Environments window's line when Test got a token)", () => {
  const now = new Date(2026, 11, 1, 9, 0, 0);
  const at = (seconds: number) => new Date(now.getTime() + seconds * 1000).toISOString();

  it("says it works and when the token expires, roughly", () => {
    expect(testWorkedText({ expiresAt: at(3600), idToken: false }, false, now)).toBe("Works · access token · expires in 1 h");
    expect(testWorkedText({ expiresAt: at(3599.5), idToken: false }, false, now)).toBe("Works · access token · expires in 1 h");
    expect(testWorkedText({ expiresAt: at(300), idToken: false }, false, now)).toBe("Works · access token · expires in 5 min");
    expect(testWorkedText({ expiresAt: at(45), idToken: false }, false, now)).toBe("Works · access token · expires in 45 s");
    expect(testWorkedText({ expiresAt: at(3 * 86400), idToken: false }, false, now)).toBe("Works · access token · expires in 3 days");
    expect(testWorkedText({ expiresAt: null, idToken: false }, false, now)).toBe("Works · access token · no expiry given");
  });

  it("names the ID token when one came back too", () => {
    expect(testWorkedText({ expiresAt: at(7200), idToken: true }, false, now)).toBe("Works · access and ID token · expires in 2 h");
  });

  it("says the edits it was tested with must be saved for requests to use it", () => {
    expect(testWorkedText({ expiresAt: at(3600), idToken: false }, true, now)).toBe("Works · access token · expires in 1 h · save to use it");
  });
});

describe("heldTokenText (a row of the Session panel's Acquired tokens)", () => {
  const now = new Date("2026-05-01T12:00:00Z");
  const row = (over: Partial<HeldToken> = {}): HeldToken => ({ id: 1, envFile: "/ws/http-client.env.json", environment: "dev", name: "api", usable: true, expiresAt: "2026-05-01T12:42:00Z", refreshable: false, usedBySends: true, ...over });

  it("says how long a usable token still lasts, or that it lasts for the Session", () => {
    expect(heldTokenText(row(), now)).toBe("Expires in 42 min");
    expect(heldTokenText(row({ expiresAt: null }), now)).toBe("Held for this Session");
  });

  it("says a token has expired once the core stops using it, even just before its stated expiry", () => {
    expect(heldTokenText(row({ usable: false, expiresAt: "2026-05-01T12:00:20Z" }), now)).toBe("Expired");
    expect(heldTokenText(row({ usable: false, expiresAt: "2026-05-01T11:00:00Z" }), now)).toBe("Expired");
  });

  it("adds that a refresh token is held with it", () => {
    expect(heldTokenText(row({ refreshable: true }), now)).toBe("Expires in 42 min · refreshable");
    expect(heldTokenText(row({ usable: false, refreshable: true }), now)).toBe("Expired · refreshable");
  });
});

describe("nextHeldTokenCheck (when the Acquired tokens section reads its rows again)", () => {
  const now = Date.parse("2026-05-01T12:00:00Z");
  const row = (usable: boolean, expiresAt: string | null): HeldToken => ({ id: 1, envFile: "/ws/http-client.env.json", environment: "dev", name: "api", usable, expiresAt, refreshable: false, usedBySends: true });

  it("is just after the first usable token stops being used", () => {
    const rows = [row(true, "2026-05-01T13:00:00Z"), row(true, "2026-05-01T12:10:00Z"), row(false, "2026-05-01T11:00:00Z"), row(true, null)];
    expect(nextHeldTokenCheck(rows, now)).toBe(10 * 60_000 - EXPIRY_MARGIN_MS + 500);
  });

  it("is never for rows that won't change by themselves", () => {
    expect(nextHeldTokenCheck([row(false, "2026-05-01T11:00:00Z"), row(true, null)], now)).toBeNull();
    expect(nextHeldTokenCheck([], now)).toBeNull();
  });
});
