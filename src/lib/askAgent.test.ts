import { describe, expect, it } from "vitest";
import { withoutPrompt } from "./askAgent";

// The same cases as `with_no_prompt_the_command_is_typed_without_its_place_or_the_option_taking_it`
// in src-tauri/src/terminals/agent.rs, which types the line in the app; this one is shown in its menus and the mock.
describe("withoutPrompt, what Start Agent types", () => {
  it.each([
    ["claude {prompt}", "claude"],
    ["codex {prompt}", "codex"],
    ["gemini -i {prompt}", "gemini"],
    ["copilot -i {prompt}", "copilot"],
    ["aider --message {prompt} --yes", "aider --yes"],
    ['agent -p "{prompt}" --model x', "agent --model x"],
    ["agent --prompt={prompt} --go", "agent --go"],
    ["agent --verbose --prompt={prompt}", "agent --verbose"],
    ['agent "Look at {prompt} now" --go', "agent --go"],
    ["  agent   --go  ", "agent --go"],
    ["agent --go", "agent --go"],
  ])("%s is typed as %s", (command, typed) => {
    expect(withoutPrompt(command)).toBe(typed);
  });
});
