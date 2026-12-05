// Model setup is deliberately not included: this example depends on no model
// provider. Add one, then pass `tools: gauntlet.tools` to a model-based agent:
//
//   import { chatgpt } from 'e2e/oauth/chatgpt';
//   import { gauntlet } from './tests/gauntlet.ts';
//   export default { agents: { default: { model: chatgpt('gpt-6-luna'), tools: gauntlet.tools } } };
//
// An agent with an `executor` (Claude Code or Codex login) takes no tools; the
// test in tests/applications.e2e.ts works with either.
export default {};
