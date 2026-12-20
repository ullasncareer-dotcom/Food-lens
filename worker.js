const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";

function extractText(result) {
  if (typeof result === "string") return result;
  if (result && typeof result.response === "string") return result.response;
  if (result && typeof result.description === "string") return result.description;
  if (result && typeof result.output_text === "string") return result.output_text;
  return "";
}

function extractJson(text) {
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
        if (!env.AI) return Response.json({ error: "Cloudflare Workers AI binding (AI) is missing. Check the AI binding on this Worker." }, { status: 503 });
        const form = await request.formData();
        const photo = form.get("photo");
        if (!(photo instanceof File)) return Response.json({ error: "Please upload a food photo." }, { status: 400 });
        if (!photo.type.startsWith("image/")) return Response.json({ error: "The uploaded file must be an image." }, { status: 400 });
        if (photo.size > 8 * 1024 * 1024) return Response.json({ error: "Please use an image smaller than 8 MB." }, { status: 413 });

        const bytes = new Uint8Array(await photo.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const imageDataUrl = `data:${photo.type || "image/jpeg"};base64,${btoa(binary)}`;

        const prompt = `Look carefully at this food photograph. Identify each visible food item. Estimate its edible portion and nutrition. For every item provide calories, protein_g, carbs_g, fat_g, and fibre_g as numbers. Use typical Indian food preparation assumptions where appropriate. Do not invent hidden ingredients. Return ONLY one valid JSON object, with no markdown and no explanation outside JSON, in exactly this structure:
{"items":[{"name":"Banana","portion":"1 medium banana (about 118 g)","calories":105,"protein_g":1.3,"carbs_g":27,"fat_g":0.4,"fibre_g":3.1}],"total":{"calories":105,"protein_g":1.3,"carbs_g":27,"fat_g":0.4,"fibre_g":3.1},"notes":"Portion and nutrition are estimates."}
The example is only a format example, not the answer. Include only items actually visible. The total must equal the sum of the item values. If the image contains one banana, return one banana item.`;

        // Cloudflare's documented vision input accepts an image data URL.
        const result = await env.AI.run(MODEL, { prompt, image: imageDataUrl, max_tokens: 900, temperature: 0.2 });
        const modelText = extractText(result);
        const parsed = extractJson(modelText);
        if (!parsed || !Array.isArray(parsed.items)) {
          const diagnostic = modelText ? modelText.slice(0, 450) : JSON.stringify(result).slice(0, 450);
          return Response.json({ error: "The model ran, but its reply was not valid nutrition JSON. Model reply: " + (diagnostic || "(empty response)") }, { status: 502 });
        }
        if (!parsed.total || typeof parsed.total !== "object") {
          parsed.total = parsed.items.reduce((sum, item) => {
            for (const key of ["calories", "protein_g", "carbs_g", "fat_g", "fibre_g"]) sum[key] += Number(item[key]) || 0;
            return sum;
          }, { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });
        }
        return Response.json(parsed, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return Response.json({ error: error?.message || "Unable to analyse this image." }, { status: 500 });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
