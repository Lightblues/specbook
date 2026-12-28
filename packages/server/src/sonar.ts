// Scout gathers through sonar (web_search); Specbook never scrapes on its own.

export interface SonarHit {
  title: string;
  link: string;
  snippet: string;
  date?: string;
}

export interface Sonar {
  search(q: string, num: number): Promise<SonarHit[]>;
}

export function sonarClient(opts: { baseUrl: string; apiKey: string; timeoutMs?: number }): Sonar {
  return {
    async search(q, num) {
      const res = await fetch(`${opts.baseUrl.replace(/\/$/, "")}/call/web_search`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}`, "x-sonar-client": "specbook" },
        body: JSON.stringify({ q, num }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
      });
      if (!res.ok) throw new Error(`sonar web_search failed: HTTP ${res.status}`);
      const body = (await res.json()) as { data?: { results?: SonarHit[] } };
      return (body.data?.results ?? []).map((r) => ({ title: r.title, link: r.link, snippet: r.snippet, date: r.date }));
    },
  };
}
