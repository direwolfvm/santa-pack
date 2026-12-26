import { z } from 'zod';
import { HttpError } from '../http.js';

/**
 * The language model behind the recording assistant: OpenAI's chat
 * completions with tools, called with `fetch`. The key stays on the server
 * (Secret Manager in production) and is never logged, nor is anything sent or
 * received, which holds people's names and gifts.
 *
 * @typedef {{ role: 'system' | 'user' | 'assistant' | 'tool', content: string | null, tool_calls?: object[], tool_call_id?: string }} Message
 * @typedef {{ id: string, name: string, arguments: string }} ToolCall
 * @typedef {{ name: string, description: string, parameters: object }} Tool
 * @typedef {{ complete(input: { messages: Message[], tools: Tool[] }): Promise<{ content: string | null, toolCalls: ToolCall[] }> }} Llm
 */

const answer = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(z.object({ id: z.string(), function: z.object({ name: z.string(), arguments: z.string() }) }))
            .nullable()
            .optional(),
        }),
      }),
    )
    .min(1),
});

/**
 * @param {{ apiKey: string, model: string, baseUrl: string, fetchImpl?: typeof fetch }} deps
 * @returns {Llm}
 */
export function createOpenAi({ apiKey, model, baseUrl, fetchImpl = fetch }) {
  return {
    async complete({ messages, tools }) {
      try {
        const response = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages,
            tools: tools.map((tool) => ({ type: 'function', function: tool })),
            max_completion_tokens: 4000,
          }),
          redirect: 'error', // never carry the key anywhere else
          signal: AbortSignal.timeout(45_000),
        });
        if (!response.ok) throw new Error(`status ${response.status}`);
        const { message } = answer.parse(await response.json()).choices[0];
        return {
          content: message.content ?? null,
          toolCalls: (message.tool_calls ?? []).map((call) => ({ id: call.id, ...call.function })),
        };
      } catch (error) {
        console.warn('Assistant request failed:', error instanceof z.ZodError ? 'bad reply' : String(error));
        throw new HttpError(502, 'The assistant could not be reached. Please try again, or use the form.');
      }
    },
  };
}
