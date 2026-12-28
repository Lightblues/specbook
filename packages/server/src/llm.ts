// Model calls for Agora agents go through OmniRoute's OpenAI-compatible endpoint (CBI channel).

export interface LlmResult {
  text: string;
  model: string;
  tokens: number | null;
  /** Router-reported cost (x-omniroute-response-cost), when present. */
  costUsd?: number | null;
  /** Router request id (x-omniroute-request-id), for finding the call in OmniRoute / etho. */
  requestId?: string | null;
}

export interface LlmImage {
  /** e.g. image/png */
  mediaType: string;
  base64: string;
}

export interface LlmInput {
  model: string;
  system: string;
  user: string;
  maxTokens?: number;
  /** Attached after the user text as OpenAI-style image_url parts (data URLs). */
  images?: LlmImage[];
  signal?: AbortSignal;
}

export interface Llm {
  complete(input: LlmInput): Promise<LlmResult>;
}

/** A model id without a provider prefix is routed through the CBI node (`cbi/<model>`). */
export function routedModel(model: string): string {
  return model.includes("/") ? model : `cbi/${model}`;
}

export function omniRouterLlm(opts: { baseUrl: string; apiKey: string; timeoutMs?: number }): Llm {
  return {
    async complete({ model, system, user, maxTokens = 2000, images, signal }) {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? 180_000);
      const content = images?.length
        ? [
            { type: "text", text: user },
            ...images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mediaType};base64,${i.base64}` } })),
          ]
        : user;
      const res = await fetch(`${opts.baseUrl.replace(/\/$/, "")}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}`, "x-client": "specbook" },
        body: JSON.stringify({
          model: routedModel(model),
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: system },
            { role: "user", content },
          ],
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) throw new Error(`model call failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as {
        model?: string;
        choices?: { message?: { content?: string } }[];
        usage?: { total_tokens?: number };
      };
      const text = body.choices?.[0]?.message?.content ?? "";
      if (!text.trim()) throw new Error("model returned an empty reply");
      const costHeader = res.headers.get("x-omniroute-response-cost");
      const cost = costHeader !== null && costHeader !== "" ? Number(costHeader) : NaN;
      return {
        text,
        model: body.model ?? routedModel(model),
        tokens: body.usage?.total_tokens ?? null,
        costUsd: Number.isFinite(cost) ? cost : null,
        requestId: res.headers.get("x-omniroute-request-id"),
      };
    },
  };
}
