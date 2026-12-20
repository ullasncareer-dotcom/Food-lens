const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
let modelAgreementSubmitted = false;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/analyse" && request.method === "POST") {
      try {
        if (!env.AI) return Response.json({error:"Cloudflare AI binding is not configured yet."},{status:503});
        const form = await request.formData();
        const photo = form.get("photo");
        if (!(photo instanceof File)) return Response.json({error:"Please upload a food photo."},{status:400});
        if (!photo.type.startsWith("image/")) return Response.json({error:"The uploaded file must be an image."},{status:400});
        if (photo.size > 8 * 1024 * 1024) return Response.json({error:"Please use an image smaller than 8 MB."},{status:413});

        // Cloudflare requires the Meta model licence to be accepted once.
        // Submit the documented agreement prompt before the first analysis.
        if (!modelAgreementSubmitted) {
          await env.AI.run(MODEL, { prompt: "agree" });
          modelAgreementSubmitted = true;
        }

        const bytes = new Uint8Array(await photo.arrayBuffer());
        const prompt = `Identify the visible food and drinks in this meal photograph. Estimate edible portion size and nutrition for each item. For Indian dishes, use reasonable typical recipe assumptions, but do not claim to know hidden ingredients. Return only valid JSON, no markdown, in this exact shape:
{"items":[{"name":"food name","portion":"estimated portion, e.g. 1 medium katori (150 g)","calories":0,"protein_g":0,"carbs_g":0,"fat_g":0,"fibre_g":0}],"total":{"calories":0,"protein_g":0,"carbs_g":0,"fat_g":0,"fibre_g":0},"notes":"brief uncertainty/assumptions"}
Use numeric values. Include only visible items. If uncertain, say so. Total should be the sum of items. Nutrition is an estimate, not a precise measurement.`;
        const answer = await env.AI.run(MODEL, {
          image: [...bytes],
          prompt,
          max_tokens: 900
        });
        let text = answer?.response || answer?.description || answer?.output_text || "";
        text = String(text).replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,"").trim();
        const start = text.indexOf("{"), end = text.lastIndexOf("}");
        if (start < 0 || end <= start) throw new Error("The vision model did not return structured nutrition data. Please try another photo.");
        const parsed = JSON.parse(text.slice(start,end+1));
        if (!Array.isArray(parsed.items)) throw new Error("The model response was missing the food items.");
        return Response.json(parsed, {headers:{"Cache-Control":"no-store"}});
      } catch (error) {
        return Response.json({error:error.message || "Unable to analyse this image."},{status:500});
      }
    }
    return env.ASSETS.fetch(request);
  }
};
