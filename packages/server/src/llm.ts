// Model calls for Agora agents go through OmniRoute's OpenAI-compatible endpoint (CBI channel).

export interface LlmResult {
  text: string;
  model: string;
  tokens: number | null;
}

export interface Llm {
  complete(input: { model: string; system: string; user: string; maxTokens?: number }): Promise<LlmResult>;
}

/** A model id without a provider prefix is routed through the CBI node (`cbi/<model>`). */
export function routedModel(model: string): string {
  return model.includes("/") ? model : `cbi/${model}`;
}

export function omniRouterLlm(opts: { baseUrl: string; apiKey: string; timeoutMs?: number }): Llm {
  return {
    async complete({ model, system, user, maxTokens = 2000 }) {
      const res = await fetch(`${opts.baseUrl.replace(/\/$/, "")}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}`, "x-client": "specbook" },
        body: JSON.stringify({
          model: routedModel(model),
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 180_000),
      });
      if (!res.ok) throw new Error(`model call failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as {
        model?: string;
        choices?: { message?: { content?: string } }[];
        usage?: { total_tokens?: number };
      };
      const text = body.choices?.[0]?.message?.content ?? "";
      if (!text.trim()) throw new Error("model returned an empty reply");
      return { text, model: body.model ?? routedModel(model), tokens: body.usage?.total_tokens ?? null };
    },
  };
}
