// Товарка: чат с Claude. Работает как функция Supabase (Edge Function).
// Нужны секреты в Supabase: ANTHROPIC_API_KEY (ключ из Anthropic Console)
// и OWNER_EMAIL (почта, которой разрешён чат). Остальным функция отказывает.
import Anthropic from "npm:@anthropic-ai/sdk@1.14.0";
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const MODEL = "claude-haiku-5-5";
const CATS = ["Одежда", "Обувь", "Сумки", "Другое"];
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// поля вещи в базе
const FIELDS: Record<string, { type: string; description?: string; enum?: string[] }> = {
  name: { type: "string" },
  brand: { type: "string" },
  cat: { type: "string", enum: CATS },
  lot: { type: "boolean", description: "true, если это лот из нескольких вещей" },
  buy_price: { type: "number", description: "цена вещи без доставки, zł" },
  delivery: { type: "number", description: "доставка, zł" },
  buy_date: { type: "string", description: "YYYY-MM-DD" },
  arrive_date: { type: "string", description: "YYYY-MM-DD, когда вещь приехала" },
  plan_min: { type: "number", description: "план продажи от, zł" },
  plan_max: { type: "number", description: "план продажи до, zł" },
  sell_price: { type: "number", description: "фактическая цена продажи, zł" },
  sell_date: { type: "string", description: "YYYY-MM-DD" },
};
const pick = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k in FIELDS));

const tools: Anthropic.Tool[] = [
  {
    name: "add_item",
    description: "Добавить купленную вещь или лот.",
    input_schema: { type: "object", properties: FIELDS, required: ["name", "buy_price"] },
  },
  {
    name: "update_item",
    description: "Изменить вещь по id: отметить приезд (arrive_date), продажу (sell_price, sell_date) или поправить поля.",
    input_schema: { type: "object", properties: { id: { type: "string" }, ...FIELDS }, required: ["id"] },
  },
  {
    name: "delete_item",
    description: "Удалить вещь по id. Только если пользователь прямо попросил удалить.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  const auth = req.headers.get("Authorization") ?? "";
  const key = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, key, { global: { headers: { Authorization: auth } } });
  const { data: { user } } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
  const owner = (Deno.env.get("OWNER_EMAIL") ?? "").trim().toLowerCase();
  const allowed = !!user?.email && !!owner && user.email.toLowerCase() === owner;

  const body = await req.json().catch(() => ({}));
  if (body.ping) return json({ allowed });
  if (!allowed) return json({ error: "Чат доступен только владельцу" }, 403);

  const history: Anthropic.MessageParam[] = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m: { role?: string; content?: unknown }) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content)
    .slice(-20);
  while (history.length && history[0].role !== "user") history.shift();
  if (!history.length || history[history.length - 1].role !== "user") return json({ error: "Пустое сообщение" }, 400);

  const today = typeof body.today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.today) ? body.today : new Date().toISOString().slice(0, 10);
  const { data: items, error } = await sb.from("items").select("*").order("buy_date", { ascending: false });
  if (error) return json({ error: "Не получилось прочитать вещи: " + error.message }, 500);

  const system = `Ты Claude внутри приложения «Товарка» для учёта ресейла одежды. Владелец перепродаёт в основном одежду (Nike, Carhartt, Stone Island, Alo Yoga, Supreme), 10–20 вещей в месяц. Все деньги в злотых (zł). Сегодня ${today}.
Правила:
- Учитываем только покупку, приезд и продажу.
- Цену вещи и доставку записывай раздельно: buy_price и delivery.
- Лот записывай одной вещью с lot=true. Продажу лота записывай целиком.
- Когда пользователь пишет о покупке, приезде или продаже, сразу вызывай add_item или update_item. «Вчера» и похожие слова переводи в YYYY-MM-DD от сегодняшней даты. Если дата покупки не названа, ставь сегодняшнюю. Если не сказано, что вещь ещё едет, ставь arrive_date = дате покупки.
- Планируемую цену продажи пиши в plan_min и plan_max.
- Категория только одна из: ${CATS.join(", ")}.
- Для продажи или приезда найди вещь в списке ниже. Если подходит несколько или ни одной, спроси, какая.
- Советы и цифры давай только по этому списку, считай аккуратно.
- Отвечай по-русски, коротко и просто, как другу. Обычный текст без Markdown.
Вещи (JSON): ${JSON.stringify(items)}`;

  const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") });
  const messages: Anthropic.MessageParam[] = [...history];
  const done: string[] = [];

  async function run(name: string, input: Record<string, unknown>): Promise<string> {
    if (name === "add_item") {
      const { data, error } = await sb.from("items").insert(pick(input)).select().single();
      if (error) throw new Error(error.message);
      done.push(`Записал: ${data.name}`);
      return JSON.stringify({ ok: true, id: data.id });
    }
    if (name === "update_item") {
      const { data, error } = await sb.from("items").update(pick(input)).eq("id", String(input.id)).select().single();
      if (error) throw new Error(error.message);
      done.push(`Обновил: ${data.name}`);
      return JSON.stringify({ ok: true });
    }
    if (name === "delete_item") {
      const { error } = await sb.from("items").delete().eq("id", String(input.id));
      if (error) throw new Error(error.message);
      done.push("Удалил вещь");
      return JSON.stringify({ ok: true });
    }
    throw new Error("неизвестный инструмент");
  }

  try {
    for (let step = 0; step < 6; step++) {
      const response = await client.messages.create({
        model: MODEL,
        max_tokens: 4096,
        system,
        tools,
        messages,
        output_config: { effort: "low" },
      });
      if (response.stop_reason === "refusal") return json({ reply: "Не могу с этим помочь.", done });
      if (response.stop_reason !== "tool_use") {
        const reply = response.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
        return json({ reply: reply || (done.length ? "Готово!" : "…"), done });
      }
      messages.push({ role: "assistant", content: response.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const b of response.content) {
        if (b.type !== "tool_use") continue;
        try {
          results.push({ type: "tool_result", tool_use_id: b.id, content: await run(b.name, b.input as Record<string, unknown>) });
        } catch (e) {
          results.push({ type: "tool_result", tool_use_id: b.id, content: "Ошибка: " + (e as Error).message, is_error: true });
        }
      }
      messages.push({ role: "user", content: results });
    }
    return json({ reply: "Слишком много шагов, попробуй написать проще.", done });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return json({ error: "Слишком много сообщений подряд, подожди минуту." }, 429);
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "Ключ Anthropic не подходит. Проверь секрет ANTHROPIC_API_KEY." }, 500);
    if (e instanceof Anthropic.APIError) return json({ error: "Claude не ответил: " + e.message }, 502);
    return json({ error: "Ошибка: " + (e as Error).message }, 500);
  }
});
