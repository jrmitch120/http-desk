// After Generate or Replace in the Import wizard: the toast that says what was written, and
// the one that says what to look at in the specification (demo polish of #395, findings
// 4.1, 4.2, N2, N3 and N4).
import { describe, expect, it } from "vitest";
import { generatedMessage, warningsMessage } from "./openapiGenerated";

describe("the toast after Generate", () => {
  it("names the count and the folder, and counts the environments it added", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["production", "local-development", "eu"], fixed: false })).toBe(
      "Generated 5 requests in swagger-petstore · 3 environments added.",
    );
  });

  it("names the one environment it added", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["production"], fixed: false })).toBe(
      "Generated 5 requests in swagger-petstore · production added.",
    );
  });

  it("leaves out environments when none is new", () => {
    expect(generatedMessage({ requests: 1, folder: "pets", newEnvironments: [], fixed: false })).toBe("Generated 1 request in pets.");
  });

  it("doesn't say an environment is in use: the import leaves the active one as it is", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["production"], fixed: false })).not.toMatch(/using/i);
  });

  it("with a fixed URL, names the environment added for credentials", () => {
    expect(generatedMessage({ requests: 5, folder: "swagger-petstore", newEnvironments: ["default"], fixed: true })).toBe(
      "Generated 5 requests in swagger-petstore · added a default environment for your credentials.",
    );
  });
});

describe("the toast after Replace", () => {
  it("says the import was replaced, with the environments that are new, as the footer counts them", () => {
    expect(generatedMessage({ requests: 3, folder: "swagger-petstore", newEnvironments: ["staging"], fixed: false, replaced: true })).toBe(
      "Replaced the import in swagger-petstore: 3 requests · staging added.",
    );
  });

  it("leaves out environments when none is new", () => {
    expect(generatedMessage({ requests: 1, folder: "pets", newEnvironments: [], fixed: false, replaced: true })).toBe("Replaced the import in pets: 1 request.");
  });
});

describe("the warning toast after an import", () => {
  const redirect = 'Auth configuration "petstore_auth" signs in through the redirect URL http://localhost:8765/callback: register it with the identity provider';

  it("is the one warning itself, with no count in front", () => {
    expect(warningsMessage([redirect])).toBe(redirect + ".");
  });

  it("with several, is the first, and how many more", () => {
    expect(warningsMessage([redirect, "Two", "Three"])).toBe(`${redirect}. And 2 more warnings.`);
    expect(warningsMessage([redirect, "Two"])).toBe(`${redirect}. And 1 more warning.`);
  });
});
