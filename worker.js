const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const MACROS = ["calories", "protein_g", "carbs_g", "fat_g", "fibre_g"];

function extractModelText(result) {
  if (typeof result === "string") return { text: result, finishReason: null };
  const choice = result?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === "string") {
    return { text: content, finishReason: choice?.finish_reason ?? null };
  }
  for (const key of ["response", "description", "output_text"]) {
    if (typeof result?.[key] === "string") return { text: result[key], finishReason: null };
  }
  return { text: "", finishReason: choice?.finish_reason ?? null };
}

function parseCompleteJson(text) {
  const cleaned = String(text).replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
  try {
    const value = JSON.parse(cleaned);
    return value && Array.isArray(value.items) ? value : null;
  } catch {}

  const start = cleaned.indexOf("{");
  if (start < 0) return { error: "no_json", preview: cleaned.slice(0, 500) };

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
            const value = JSON.parse(cleaned.slice(start, i + 1));
            if (value && Array.isArray(value.items)) return value;
            return { error: "missing_items", preview: cleaned.slice(0, 500) };
          } catch {
            return { error: "invalid_json", preview: cleaned.slice(0, 500) };
          }
        }
      }
    }
  }
  return { error: "truncated", preview: cleaned.slice(-700) };
}

function totalItems(items) {
  return items.reduce((sum, item) => {
    for (const key of MACROS) sum[key] += Number(item[key]) || 0;
    return sum;
  }, { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });
}

function errorResponse(message, status, code, details) {
  return Response.json({ error: message, code, details }, { status, headers: { "Cache-Control": "no-store" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/analyse" && request.method === "POST") {
      try {
        if (!env.AI) {
          return errorResponse("Food Lens cannot reach its AI model because the Worker AI binding is missing. Check that the binding is named AI.", 503, "AI_BINDING_MISSING");
        }

        const form = await request.formData();
        const photo = form.get("photo");
        if (!(photo instanceof File)) return errorResponse("No photo was received. Please choose or take a food photo and try again.", 400, "PHOTO_MISSING");
        if (!photo.type.startsWith("image/")) return errorResponse("The selected file is not an image. Please choose a JPG, PNG, or WebP photo.", 400, "NOT_AN_IMAGE");
        if (photo.size > 8 * 1024 * 1024) return errorResponse("This photo is larger than 8 MB. Please choose a smaller image.", 413, "PHOTO_TOO_LARGE");

        const bytes = new Uint8Array(await photo.arrayBuffer());
        const prompt = `Identify the distinct foods visible in this meal photo. Estimate each visible item separately, including a practical portion size. For each item estimate calories, protein_g, carbs_g, fat_g, fibre_g. Use numbers for nutrition. Be concise. Return ONLY compact valid JSON, with no markdown:
{"items":[{"name":"food","portion":"approx. 150 g","calories":200,"protein_g":5,"carbs_g":30,"fat_g":6,"fibre_g":4}],"notes":"Estimates; ingredients and portions are approximate."}
Do not include a total; the application calculates totals. Do not invent foods that are not visible. Include the main rice, curry and each clearly separate side dish as separate items.`;

        const result = await env.AI.run(MODEL, {
          image: [...bytes],
          prompt,
          max_tokens: 1800,
          temperature: 0.1
        });

        const { text, finishReason } = extractModelText(result);
        const parsed = parseCompleteJson(text);

        if (!parsed || parsed.error) {
          const preview = parsed?.preview || text.slice(0, 700) || JSON.stringify(result).slice(0, 700);
          if (!text) {
            return errorResponse("The AI service responded, but returned no readable text for this photo. Please retry once; if it repeats, the model response format needs investigation.", 502, "EMPTY_MODEL_RESPONSE", { finish_reason: finishReason });
          }
          if (parsed?.error === "truncated" || finishReason === "length") {
            return errorResponse("The AI recognised the request but its answer was cut off before the nutrition JSON was complete. This is a response-length limit, not a problem with your photo. Try again; if it repeats, we need to reduce the number of items per response.", 502, "MODEL_OUTPUT_TRUNCATED", { finish_reason: finishReason, model_reply_ending: preview });
          }
          if (parsed?.error === "no_json") {
            return errorResponse("The AI replied, but did not follow the required JSON format. The photo reached the model; its reply could not be converted into nutrition rows.", 502, "MODEL_FORMAT_MISMATCH", { finish_reason: finishReason, model_reply: preview });
          }
          if (parsed?.error === "missing_items") {
            return errorResponse("The AI returned JSON, but it did not contain the required items list. No nutrition results were displayed to avoid guessing.", 502, "MODEL_ITEMS_MISSING", { model_reply: preview });
          }
          return errorResponse("The AI started a nutrition JSON response, but the JSON was malformed. No nutrition values were displayed because they could not be read reliably.", 502, "MODEL_JSON_MALFORMED", { finish_reason: finishReason, model_reply: preview });
        }

        if (!Array.isArray(parsed.items) || parsed.items.length === 0) {
          return errorResponse("The AI returned valid JSON but did not identify any food items in the photo. Try a clearer, closer photo with the plate filling more of the frame.", 422, "NO_FOOD_ITEMS");
        }

        const items = parsed.items.map(item => {
          const normalized = { name: String(item.name || "Food item"), portion: String(item.portion || "Portion not estimated") };
          for (const key of MACROS) normalized[key] = Number(item[key]) || 0;
          return normalized;
        });
        return Response.json({
          items,
          total: totalItems(items),
          notes: String(parsed.notes || "Portions and nutrition values are estimates.")
        }, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return errorResponse("Food Lens could not complete the analysis because the AI request failed: " + (error?.message || "unknown server error"), 500, "AI_REQUEST_FAILED");
      }
    }
    return env.ASSETS.fetch(request);
  }
};
