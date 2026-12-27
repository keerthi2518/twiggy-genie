// Minimal streaming client for any OpenAI-compatible chat API (Gemini, Groq, OpenRouter).
import { config } from '../config.js';

export async function callLlm({ messages, tools, onText }) {
  const { baseUrl, apiKey, model } = config.llm;
  if (!apiKey || !model) throw new Error('LLM_API_KEY and LLM_MODEL are not set');
  const body = JSON.stringify({ model, messages, tools, temperature: 0.2, stream: true, stream_options: { include_usage: true } });

  let res;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) break;
    // Free tiers rate-limit often: wait and retry.
    if (![429, 500, 503].includes(res.status) || attempt === 3) {
      throw new Error(`LLM error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    const wait = Number(res.headers.get('retry-after')) || 2 ** attempt * 3;
    await new Promise((r) => setTimeout(r, Math.min(wait, 30) * 1000));
  }

  const message = { role: 'assistant', content: '' };
  const calls = [];
  let usage = { prompt_tokens: 0, completion_tokens: 0 };
  let buffer = '';

  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop(); // keep the unfinished line for the next chunk
    for (const line of lines) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      const data = JSON.parse(line.slice(5));
      if (data.usage) usage = data.usage;
      const delta = data.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        message.content += delta.content;
        onText?.(delta.content);
      }
      // Tool calls arrive in pieces; join them by index (or id when there is no index).
      for (const part of delta.tool_calls || []) {
        let i = part.index ?? calls.findIndex((c) => c.id === part.id);
        if (i < 0) i = calls.length;
        calls[i] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
        const { index, function: fn, ...rest } = part; // rest keeps provider extras (Gemini thought signatures)
        Object.assign(calls[i], rest);
        if (fn?.name) calls[i].function.name = fn.name;
        if (fn?.arguments) calls[i].function.arguments += fn.arguments;
      }
    }
  }
  const toolCalls = calls.filter(Boolean);
  if (toolCalls.length) message.tool_calls = toolCalls.map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
  return { message, usage };
}
