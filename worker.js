const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";

function extractText(result) {
  if (typeof result === "string") return result;
  // Workers AI chat-completion response: choices[0].message.content
  const content = result?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (typeof result?.response === "string") return result.response;
  if (typeof result?.description === "string") return result.description;
  if (typeof result?.output_text === "string") return result.output_text;
  return "";
}

function parseNutrition(text) {
  const cleaned = String(text).replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/analyse" && request.method === "POST") {
      try {
        if (!env.AI) return Response.json({ error: "Cloudflare Workers AI binding (AI) is missing. Check the Worker AI binding." }, { status: 503 });
        const form = await request.formData();
        const photo = form.get("photo");
        if (!(photo instanceof File)) return Response.json({ error: "Please upload a food photo." }, { status: 400 });
        if (!photo.type.startsWith("image/")) return Response.json({ error: "Please upload an image." }, { status: 400 });
        if (photo.size > 8 * 1024 * 1024) return Response.json({ error: "Please use an image smaller than 8 MB." }, { status: 413 });

        const bytes = new Uint8Array(await photo.arrayBuffer());
        const prompt = `Identify the visible food and estimate its edible portion and nutrition. Return ONLY valid JSON, no markdown, in this exact format: {"items":[{"name":"Banana","portion":"1 medium banana (about 118 g)","calories":105,"protein_g":1.3,"carbs_g":27,"fat_g":0.4,"fibre_g":3.1}],"total":{"calories":105,"protein_g":1.3,"carbs_g":27,"fat_g":0.4,"fibre_g":3.1},"notes":"Estimates only."}. The example is format guidance, not the answer. Include only visible foods. Estimate realistic portions. Totals must add up from items.`;
        const result = await env.AI.run(MODEL, { image: [...bytes], prompt, max_tokens: 700, temperature: 0.1 });
        const modelText = extractText(result);
        const data = parseNutrition(modelText);
        if (!data || !Array.isArray(data.items)) {
          return Response.json({ error: "Model response could not be parsed as nutrition JSON.", model_reply: modelText || JSON.stringify(result).slice(0, 1200) }, { status: 502 });
        }
        if (!data.total) {
          data.total = data.items.reduce((s, item) => {
            for (const k of ["calories", "protein_g", "carbs_g", "fat_g", "fibre_g"]) s[k] += Number(item[k]) || 0;
            return s;
          }, { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });
        }
        return Response.json(data, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return Response.json({ error: error?.message || "Unable to analyse this image." }, { status: 500 });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
