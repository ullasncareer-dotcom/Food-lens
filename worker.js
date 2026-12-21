const VISION_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const JSON_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MACROS = ["calories", "protein_g", "carbs_g", "fat_g", "fibre_g"];

function modelText(result) {
  if (typeof result === "string") return result;
  if (typeof result?.response === "string") return result.response;
  if (typeof result?.choices?.[0]?.message?.content === "string") return result.choices[0].message.content;
  if (typeof result?.result === "string") return result.result;
  return "";
}

function jsonFromText(raw) {
  const text = String(raw || "").trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf("{");
  if (start < 0) throw new Error("The nutrition model returned no JSON object.");
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else {
      if (c === '"') quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) return JSON.parse(text.slice(start, i + 1));
    }
  }
  throw new Error("The nutrition model returned incomplete JSON.");
}

function totalItems(items) {
  return items.reduce((sum, item) => {
    for (const key of MACROS) sum[key] += Number(item[key]) || 0;
    return sum;
  }, { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });
}

function fail(message, code, status = 502, details = undefined) {
  return Response.json({ error: message, code, ...(details ? { details } : {}) }, {
    status, headers: { "Cache-Control": "no-store" }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/analyse" && request.method === "POST") {
      try {
        if (!env.AI) return fail("The AI binding is missing. It must be named AI in the Worker settings.", "AI_BINDING_MISSING", 503);

        const form = await request.formData();
        const photo = form.get("photo");
        if (!(photo instanceof File)) return fail("No photo was received. Choose or take a food photo and retry.", "PHOTO_MISSING", 400);
        if (!photo.type.startsWith("image/")) return fail("That file is not an image. Please choose a JPG, PNG or WebP photo.", "NOT_AN_IMAGE", 400);
        if (photo.size > 8 * 1024 * 1024) return fail("The photo is over 8 MB. Choose a smaller image.", "PHOTO_TOO_LARGE", 413);

        const image = [...new Uint8Array(await photo.arrayBuffer())];

        // Stage 1: vision only. This model is not listed by Cloudflare as supporting JSON mode.
        const visionResult = await env.AI.run(VISION_MODEL, {
          image,
          prompt: "Describe the visible foods in this meal photo. List each distinct dish or food separately, including the main staple, curries and side dishes. Mention visible ingredients and approximate portion size where possible. Do not estimate nutrition. Do not add greetings or advice. Use a short plain-text list.",
          max_tokens: 700,
          temperature: 0.1
        });
        const visualDescription = modelText(visionResult).trim();
        if (!visualDescription) {
          return fail("The image model returned an empty description. Please retry once.", "EMPTY_VISION_RESPONSE");
        }

        // Stage 2: convert the vision description into schema-constrained nutrition JSON.
        const schema = {
          type: "object",
          properties: {
            items: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  portion: { type: "string" },
                  calories: { type: "number" },
                  protein_g: { type: "number" },
                  carbs_g: { type: "number" },
                  fat_g: { type: "number" },
                  fibre_g: { type: "number" }
                },
                required: ["name", "portion", "calories", "protein_g", "carbs_g", "fat_g", "fibre_g"]
              }
            },
            notes: { type: "string" }
          },
          required: ["items", "notes"]
        };

        const nutritionResult = await env.AI.run(JSON_MODEL, {
          messages: [
            {
              role: "system",
              content: "You estimate nutrition from a visual food description. Return only data matching the supplied JSON schema. Estimate realistic Indian food portions and nutrition. Do not omit visible distinct dishes. Do not double-count a curry poured over rice: list rice and curry separately when both are identifiable. Use numeric grams and kcal. Estimates are approximate; do not claim precision."
            },
            {
              role: "user",
              content: "Create a separate nutrition row for each distinct food described below. Estimate portion size and calories, protein, carbohydrates, fat and fibre. If an ingredient or quantity is uncertain, make a reasonable conservative estimate and note that estimates are approximate.\n\nVISUAL FOOD DESCRIPTION:\n" + visualDescription
            }
          ],
          response_format: {
            type: "json_schema",
            json_schema: schema
          },
          max_tokens: 1400,
          temperature: 0.1
        });

        const raw = modelText(nutritionResult);
        if (!raw) return fail("The nutrition formatter returned an empty response. Retry the analysis.", "EMPTY_NUTRITION_RESPONSE", 502, { visual_description: visualDescription });
        let parsed;
        try {
          parsed = jsonFromText(raw);
        } catch (e) {
          return fail("Food identification worked, but the nutrition formatter failed to produce usable structured data. Please retry.", "NUTRITION_FORMAT_FAILED", 502, {
            reason: e.message,
            visual_description: visualDescription,
            model_reply: raw.slice(0, 500)
          });
        }

        if (!Array.isArray(parsed.items) || parsed.items.length === 0) {
          return fail("The model did not return any food rows. Please retry with the plate filling more of the photo.", "NO_FOOD_ITEMS", 422, { visual_description: visualDescription });
        }

        const items = parsed.items.slice(0, 12).map(item => {
          const normalized = {
            name: String(item.name || "Food item").slice(0, 80),
            portion: String(item.portion || "Estimated portion").slice(0, 80)
          };
          for (const key of MACROS) {
            const value = Number(item[key]);
            normalized[key] = Number.isFinite(value) && value >= 0 ? Math.round(value * 10) / 10 : 0;
          }
          return normalized;
        });

        return Response.json({
          items,
          total: totalItems(items),
          notes: String(parsed.notes || "Portions and nutrition values are estimates.")
        }, { headers: { "Cache-Control": "no-store" } });

      } catch (error) {
        return fail("Food Lens could not complete the analysis: " + (error?.message || "Unknown AI service error."), "AI_REQUEST_FAILED", 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
