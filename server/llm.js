// Streaming client for any OpenAI-compatible chat API with tool calling.
async function* sseData(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const data = line.startsWith('data:') && line.slice(5).trim();
      if (data && data !== '[DONE]') yield JSON.parse(data);
    }
  }
}

async function request(messages, tools) {
  const { LLM_BASE_URL, LLM_MODEL, LLM_API_KEY } = process.env;
  if (!LLM_API_KEY) throw new Error('LLM_API_KEY is not set');
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${LLM_API_KEY}` },
      body: JSON.stringify({ model: LLM_MODEL, messages, tools, stream: true, stream_options: { include_usage: true } }),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) return res;
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt === 3) throw new Error(`Model API returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, attempt * 2000));
  }
}

// Calls onText as words arrive. Returns the finished assistant message and token usage.
export async function streamModel(messages, tools, onText) {
  const res = await request(messages, tools);
  let content = '';
  let usage = {};
  const calls = [];
  for await (const chunk of sseData(res.body)) {
    usage = chunk.usage ?? usage;
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) {
      content += delta.content;
      onText(delta.content);
    }
    for (const part of delta?.tool_calls ?? []) {
      const i = part.index ?? calls.length;
      const { index: _, function: fn, ...rest } = part;
      const call = (calls[i] ??= { type: 'function', function: { name: '', arguments: '' } });
      Object.assign(call, rest); // keeps extra fields such as Gemini's thought signature
      call.function.name += fn?.name ?? '';
      call.function.arguments += fn?.arguments ?? '';
    }
  }
  const tool_calls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` }));
  const message = { role: 'assistant', content: content || null };
  if (tool_calls.length) message.tool_calls = tool_calls;
  return { message, usage: { input: usage.prompt_tokens ?? 0, output: usage.completion_tokens ?? 0 } };
}
