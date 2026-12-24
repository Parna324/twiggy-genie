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

const FIRST_BYTE_MS = 10_000;
const TOTAL_MS = 60_000;
const REST_MS = 5 * 60_000;
const restUntil = new Map(); // model -> time before which we try the others first

// LLM_MODEL can list several models, separated by commas. Free models are often
// busy, so when one is rate limited, down or silent we move on to the next, and
// try the failed one last for a few minutes so later replies don't wait for it.
async function request(messages, tools) {
  const { LLM_BASE_URL, LLM_MODEL = '', LLM_API_KEY } = process.env;
  if (!LLM_API_KEY) throw new Error('LLM_API_KEY is not set');
  const resting = (model) => (restUntil.get(model) ?? 0) > Date.now();
  const listed = LLM_MODEL.split(',').map((m) => m.trim());
  const models = [...listed.filter((m) => !resting(m)), ...listed.filter(resting)];
  let problem;
  for (let attempt = 0; attempt < models.length * 2; attempt++) {
    if (attempt === models.length) await new Promise((r) => setTimeout(r, 2000));
    const model = models[attempt % models.length];
    const abort = new AbortController();
    const slow = setTimeout(() => abort.abort(new Error('no answer in time')), FIRST_BYTE_MS);
    try {
      const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${LLM_API_KEY}` },
        body: JSON.stringify({ model, messages, tools, stream: true, stream_options: { include_usage: true } }),
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(TOTAL_MS)]),
      });
      if (res.ok) {
        restUntil.delete(model);
        return { res, model };
      }
      problem = `${model} returned ${res.status}: ${(await res.text()).replace(/\s+/g, ' ').slice(0, 700)}`;
      const tryAnother = res.status === 404 || res.status === 429 || res.status >= 500;
      if (!tryAnother) break;
    } catch (err) {
      problem = `${model}: ${err.message}`;
    } finally {
      clearTimeout(slow);
    }
    restUntil.set(model, Date.now() + REST_MS);
    console.warn('Model problem:', problem);
  }
  throw new Error(problem);
}

// Calls onText as words arrive. Returns the finished assistant message and token usage.
export async function streamModel(messages, tools, onText) {
  const { res, model } = await request(messages, tools);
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
  return { message, model, usage: { input: usage.prompt_tokens ?? 0, output: usage.completion_tokens ?? 0 } };
}
