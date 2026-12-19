import type { OllamaChatMessage, OllamaToolSchema } from './ollama';

/**
 * Describes the tools in plain text, the way Qwen/Hermes-style chat templates do, so a request
 * sent WITHOUT native `tools` still gets `<tool_call>{...}</tool_call>` text back. Used to replay
 * a step whose native tool call Ollama dropped: the raw text survives and can be repaired.
 */
export function textToolProtocol(tools: OllamaToolSchema[]): string {
  return [
    '# Tools',
    '',
    'You may call one or more functions to assist with the user query.',
    '',
    'You are provided with function signatures within <tools></tools> XML tags:',
    '<tools>',
    ...tools.map((t) => JSON.stringify(t)),
    '</tools>',
    '',
    'For each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:',
    '<tool_call>',
    '{"name": <function-name>, "arguments": <args-json-object>}',
    '</tool_call>',
  ].join('\n');
}

/** The same conversation with the text tool protocol appended to its system message. */
export function withTextToolProtocol(messages: OllamaChatMessage[], tools: OllamaToolSchema[]): OllamaChatMessage[] {
  const block = textToolProtocol(tools);
  const out = messages.map((m) => ({ ...m }));
  const sys = out.find((m) => m.role === 'system');
  if (sys) sys.content = `${sys.content}\n\n${block}`;
  else out.unshift({ role: 'system', content: block });
  return out;
}
