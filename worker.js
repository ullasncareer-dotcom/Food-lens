const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const MACROS = ["calories", "protein_g", "carbs_g", "fat_g", "fibre_g"];

function extractText(result) {
  if (typeof result === "string") return result;
  const content = result?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (typeof result?.response === "string") return result.response;
  if (typeof result?.description === "string") return result.description;
  if (typeof result?.output_text === "string") return result.output_text;
  return "";
}

function extractJson(text) {
  const cleaned = String(text)
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();

  // First try the complete response.
  try {
    const direct = JSON.parse(cleaned);
    if (direct && Array.isArray(direct.items)) return direct;
  } catch {}

  // Then locate a complete JSON object if the model added surrounding text.
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else {
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(cleaned.slice(start, i + 1));
            if (parsed && Array.isArray(parsed.items)) return parsed;
          } catch {}
          return null;
        }
      }
    }
  }
  return null;
}

function sumItems(items) {
  return items.reduce((sum, item) => {
    for (const key of MACROS) sum[key] += Number(item[key]) || 0;
    return sum;
  }, { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/analyse" && request.method === "POST") {
      try {
        if (!env.AI) {
          return Response.json({ error: "Cloudflare Workers AI binding (AI) is missing. Check the Worker AI binding." }, { status: 503 });
        }

        const form = await request.formData();
        const photo = form.get("photo");
        if (!(photo instanceof File)) return Response.json({ error: "Please upload a food photo." }, { status: 400 });
        if (!photo.type.startsWith("image/")) return Response.json({ error: "Please upload an image." }, { status: 400 });
        if (photo.size > 8 * 1024 * 1024) return Response.json({ error: "Please use an image smaller than 8 MB." }, { status: 413 });

        const bytes = new Uint8Array(await photo.arrayBuffer());
        const prompt = `Analyse this photograph of an Indian meal. Identify each distinct visible food component and estimate its serving size in grams or a familiar household measure. Likely components may include rice, curry/sambar, vegetable sides, and dry sides; only include what is actually visible. For each item estimate calories, protein_g, carbs_g, fat_g, and fibre_g. Use numeric values only for nutrition fields. Return ONLY compact valid JSON, with no markdown, no preamble, and no text after it, matching this schema:
{"items":[{"name":"food name","portion":"estimated serving","calories":0,"protein_g":0,"carbs_g":0,"fat_g":0,"fibre_g":0}],"total":{"calories":0,"protein_g":0,"carbs_g":0,"fat_g":0,"fibre_g":0},"notes":"Portions and nutrition are approximate."}
Include one item per visible component. Do not combine separate side dishes. The total must be the sum of the item values. Keep names and notes concise so the JSON is complete.`;

        // Keep the known-working raw image-byte input. The larger token budget
        // gives multi-item meals enough room to finish the JSON response.
        const result = await env.AI.run(MODEL, {
          image: [...bytes],
          prompt,
          max_tokens: 1600,
          temperature: 0.1
        });

        const modelText = extractText(result);
        const data = extractJson(modelText);
        if (!data) {
          return Response.json({
            error: "The vision model reply was incomplete or not valid JSON.",
            model_reply: modelText.slice(0, 1800) || JSON.stringify(result).slice(0, 1800)
          }, { status: 502 });
        }

        if (!Array.isArray(data.items)) data.items = [];
        data.items = data.items.map(item => {
          const normalized = {
            name: String(item.name || "Food item"),
            portion: String(item.portion || "Estimated serving"),
          };
          for (const key of MACROS) normalized[key] = Number(item[key]) || 0;
          return normalized;
        });
        data.total = sumItems(data.items);
        data.notes = String(data.notes || "Portions and nutrition are estimates.");
        return Response.json(data, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return Response.json({ error: error?.message || "Unable to analyse this image." }, { status: 500 });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
