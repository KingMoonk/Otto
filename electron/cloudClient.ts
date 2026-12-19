import type { CloudFallbackConfig } from '../shared/types';
import type { OllamaChatMessage } from './ollama';

/**
 * Converts the agent transcript into strictly alternating user/assistant turns for providers that
 * reject or drop other shapes. Tool results (`role: 'tool'`) were previously filtered out entirely for
 * Anthropic/Gemini, so escalated turns lost every tool observation; they are now kept as user content.
 * Consecutive same-role messages are merged and the conversation always starts with a user turn.
 */
export function toAlternatingTurns(
  messages: OllamaChatMessage[]
): { role: 'user' | 'assistant'; content: string }[] {
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user';
    const content = m.role === 'tool' ? `[Tool result]\n${m.content || ''}` : m.content || '';
    if (!content.trim()) continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n\n${content}`;
    else out.push({ role, content });
  }
  if (out.length > 0 && out[0].role !== 'user') out.unshift({ role: 'user', content: '(continue)' });
  if (out.length === 0) out.push({ role: 'user', content: '(continue)' });
  return out;
}

async function errorBody(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  return text.slice(0, 600);
}

/**
 * Optional Hybrid Cloud Escalation Client:
 * Supports OpenAI, OpenRouter, Anthropic, Google Gemini, and custom OpenAI-compatible endpoints
 * when the user explicitly clicks "Cloud Escalate" or enables fallback for ultra-hard tasks.
 */
export class CloudFallbackClient {
  async chat(params: {
    cloud: CloudFallbackConfig;
    apiKey: string;
    messages: OllamaChatMessage[];
    onToken?: (token: string) => void;
    signal?: AbortSignal;
  }): Promise<{ content: string; model: string }> {
    const { cloud, apiKey, messages, onToken, signal } = params;
    if (!apiKey) {
      throw new Error('Cloud fallback API key is not configured. Add it in Permissions & Settings → Hybrid Cloud.');
    }

    if (cloud.provider === 'anthropic') {
      const systemMsg = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const conv = toAlternatingTurns(messages);

      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: cloud.model || 'claude-sonnet-4-20250514',
          max_tokens: 4096,
          system: systemMsg || undefined,
          messages: conv,
        }),
        signal,
      });
      if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${await errorBody(res)}`);
      const data = (await res.json()) as { content?: { type: string; text?: string }[] };
      const text = (data.content || []).map((c) => c.text || '').join('');
      if (text) onToken?.(text);
      return { content: text, model: `cloud:${cloud.model || 'claude-sonnet-4-20250514'}` };
    }

    if (cloud.provider === 'gemini') {
      const model = cloud.model || 'gemini-2.5-flash';
      const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const contents = toAlternatingTurns(messages).map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

      // Key goes in a header, not the URL query, so it cannot leak into proxy/network logs or error text.
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: systemText ? { parts: [{ text: systemText }] } : undefined,
            contents,
          }),
          signal,
        }
      );
      if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${await errorBody(res)}`);
      const data = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
      };
      const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
      if (text) onToken?.(text);
      return { content: text, model: `cloud:${model}` };
    }

    // OpenAI / OpenRouter / Custom OpenAI-compatible SSE streaming
    const base = (cloud.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: cloud.model || 'gpt-4o-mini',
        stream: true,
        messages: messages.map((m) => ({
          role: m.role === 'tool' ? 'user' : m.role,
          content: m.content,
        })),
      }),
      signal,
    });

    if (!res.ok || !res.body) {
      throw new Error(`Cloud API HTTP ${res.status}: ${await errorBody(res)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let content = '';

    const handleLines = (lines: string[]) => {
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as {
            choices?: { delta?: { content?: string } }[];
          };
          const tok = parsed.choices?.[0]?.delta?.content;
          if (tok) {
            content += tok;
            onToken?.(tok);
          }
        } catch {
          // ignore partial SSE chunk
        }
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      handleLines(lines);
    }
    // Flush the decoder and a final event that arrived without a trailing newline.
    buf += decoder.decode();
    if (buf.trim()) handleLines([buf]);

    return { content, model: `cloud:${cloud.model || 'gpt-4o-mini'}` };
  }
}
