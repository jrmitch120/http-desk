import { describe, expect, it } from "vitest";
import { configurationProblem, nextStatusCheck, tokenRequestText, tokenStatusText } from "./authStatus";

describe("tokenStatusText (what the Auth editor says of the Acquired token)", () => {
  const now = new Date(2026, 11, 1, 9, 0, 0);

  it("says none is held, and that a send acquires one", () => {
    expect(tokenStatusText({ held: false, expiresAt: null }, now)).toBe("No Acquired token. Sending the request acquires one.");
  });

  it("says when a held token expires: the time today, the date too on another day", () => {
    const today = new Date(2026, 11, 1, 9, 59, 30);
    expect(tokenStatusText({ held: true, expiresAt: today.toISOString() }, now)).toBe(`Acquired token held. It expires at ${today.toLocaleTimeString()}.`);
    const later = new Date(2026, 11, 3, 8, 0, 0);
    expect(tokenStatusText({ held: true, expiresAt: later.toISOString() }, now)).toBe(`Acquired token held. It expires at ${later.toLocaleString()}.`);
  });

  it("says a token the identity provider gave no expiry for lasts for the Session", () => {
    expect(tokenStatusText({ held: true, expiresAt: null }, now)).toBe("Acquired token held for this Session. The identity provider gave it no expiry.");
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
    expect(nextStatusCheck({ held: true, expiresAt }, at("2026-12-01T09:00:00.000Z"))).toBe(59 * 60_000 + 30_000 + 500);
  });

  it("is never sooner than a second away, so a token at its end isn't asked about in a loop", () => {
    expect(nextStatusCheck({ held: true, expiresAt }, at("2026-12-01T09:59:30.000Z"))).toBe(1000);
    expect(nextStatusCheck({ held: true, expiresAt }, at("2026-12-01T10:05:00.000Z"))).toBe(1000);
  });

  it("is never for no token, or one that doesn't expire", () => {
    expect(nextStatusCheck({ held: false, expiresAt: null }, 0)).toBeNull();
    expect(nextStatusCheck({ held: true, expiresAt: null }, 0)).toBeNull();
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
