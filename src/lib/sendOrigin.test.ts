import { describe, expect, it } from "vitest";
import { askerLine, originLabel, originSaid } from "./sendOrigin";

describe("how a Terminal send speaks of its Terminal", () => {
  it("marks it with its Terminal name, else its number", () => {
    expect(originLabel({ number: 2, name: "agent" })).toBe("agent");
    expect(originLabel({ number: 2, name: null })).toBe("Terminal 2");
  });

  it("says which Terminal asked, in the dialog and in the mark's tooltip, the same way", () => {
    expect(askerLine({ number: 2, name: "agent" })).toBe('A program in the Terminal "agent" asked to send this request.');
    expect(askerLine({ number: 2, name: null })).toBe("A program in Terminal 2 asked to send this request.");
    expect(originSaid({ number: 2, name: "agent" })).toBe('Sent by a program in the Terminal "agent"');
    expect(originSaid({ number: 2, name: null })).toBe("Sent by a program in Terminal 2");
  });

  it("says just a Terminal when the window no longer had the Terminal", () => {
    expect(originLabel({ number: null, name: null })).toBe("Terminal");
    expect(askerLine({ number: null, name: null })).toBe("A program in a Terminal asked to send this request.");
  });
});
