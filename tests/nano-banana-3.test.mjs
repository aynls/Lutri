// Run with node --test tests/nano-banana-3.test.mjs. No credentials or network required.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

globalThis.window = new EventTarget();
globalThis.localStorage = { getItem: () => null };
const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  appType: "custom",
});
after(() => server.close());
const load = (path) => server.ssrLoadModule("/src/" + path + ".ts");
const { combinations, combinationById } = await load("models/index");
const { initialDraft } = await load("models/shared");
const { activeImageTask, selectImageTask, missingRequiredPrompt, orderedCreationDraft } = await load("models/creation");
const { validateDraft } = await load("models/validateDraft");
const { compileBatchRequest, validateBatchDraft, transferDraft } = await load("batch/capabilities");
const { imageResults, finalTaskResults } = await load("providers/results");
const { fullCanvasResult, validateLayerSources } = await load("providers/layers");
const { submittedPrompt } = await load("providers/submittedPrompt");
const model = "gemini-nano-banana-3";
const providers = combinations.filter((c) => c.model === model).map((c) => c.provider);
const [a, b, mask] = ["YQ==", "Yg==", "bQ=="].map((s) => "data:image/png;base64," + s);

function setup(provider, parameters = {}, prompt = "", images = []) {
  const c = combinationById(model + ":" + provider);
  const base = initialDraft(c);
  const draft = {
    ...base,
    prompt,
    parameters: { ...base.parameters, ...parameters },
    references: images.map((_, i) => ({ id: "ref" + i, purpose: "reference", assetId: "asset" + i })),
    layerOutputDirectory: parameters.layer_decomposition ? "D:/output" : undefined,
  };
  const ctx = { draft, prompt, images, taskId: crypto.randomUUID(), configuration: {} };
  return { c, draft, ctx };
}

test("all five routes retain their normal image protocol", () => {
  assert.deepEqual([...providers].sort(), ["comfy", "fal", "google", "openrouter", "runware"]);
  for (const provider of providers) {
    const { c, draft, ctx } = setup(
      provider,
      { aspect_ratio: "16:9", resolution: "8K", background: "transparent" },
      "paint a lake",
    );
    assert.deepEqual(validateDraft(draft, 20), []);
    const req = c.compile(ctx);
    if (provider === "runware") assert.deepEqual([req.body[0].width, req.body[0].height], [10880, 6120]);
    if (provider === "fal") assert.equal(req.url, "https://queue.fal.run/google/nano-banana-3");
    if (provider === "google") assert.equal(req.body.response_format.background, "transparent");
    if (provider === "comfy") assert.equal(req.body.generationConfig.imageConfig.background, "TRANSPARENT");
    if (provider === "openrouter") assert.equal(req.body.resolution, "8K");
  }
});

test("mask metadata follows the selected image through ordering and batch compilation", () => {
  for (const provider of providers) {
    const { c, draft, ctx } = setup(provider, { resolution: "1K" }, "paint red", [a, b]);
    const fal = provider === "fal";
    if (fal) Object.assign(draft, { creationMode: "edit", editTargetId: "ref1" });
    draft.mask = { referenceId: fal ? "ref1" : "ref0", assetId: "mask" };
    ctx.mask = mask;
    if (!c.mask) {
      assert.ok(validateDraft(draft, 20).length);
      continue;
    }
    assert.deepEqual(validateDraft(draft, 20), []);
    const body = c.compile(ctx).body;
    if (fal) {
      assert.deepEqual(body.image_urls, [b, a]);
      assert.equal(body.mask_url, mask);
    }
    if (provider === "google") {
      assert.deepEqual(
        body.input.slice(1).map((x) => x.annotations?.[0].reference_type),
        ["base_image", undefined, "mask"],
      );
      const parts = compileBatchRequest(c, ctx).body.contents[0].parts;
      assert.deepEqual(
        parts.slice(1).map((x) => x.imageMetadata?.referenceType),
        ["BASE_IMAGE", undefined, "MASK"],
      );
    }
    if (provider === "runware") assert.equal(body[0].inputs.maskImage, mask);
    draft.mask.referenceId = fal ? "ref0" : "ref1";
    assert.ok(validateDraft(draft, 20).length);
  }
});

test("SVG assets are rasterized for image input on every route", () => {
  for (const provider of providers) {
    const { c } = setup(provider);
    assert.ok(c.inputPolicy.mediaTypes.includes("image/png"));
    assert.ok(!c.inputPolicy.mediaTypes.includes("image/svg+xml"));
  }
});

test("task switches retain inputs and switch off edit-mode reordering", () => {
  const { c, draft } = setup("fal", { marked_image: true }, "hat", [a, b]);
  Object.assign(draft, { creationMode: "edit", editTargetId: "ref1" });
  const task = c.imageTasks.find((t) => t.field === "object_segmentation");
  const selected = selectImageTask(draft, c, task);
  assert.equal(activeImageTask(selected, c), task);
  assert.equal(orderedCreationDraft(selected, c).references[0].id, "ref0");
  assert.deepEqual(c.validate(selected), []);
  const changed = selectImageTask(
    selected,
    c,
    c.imageTasks.find((t) => t.field === "layer_decomposition"),
  );
  assert.ok(!changed.parameters.object_segmentation);
  assert.equal(changed.prompt, draft.prompt);
  const basic = selectImageTask(changed, c);
  assert.equal(activeImageTask(basic, c), undefined);
  assert.equal(orderedCreationDraft(basic, c).references[0].id, "ref1");
  assert.ok(c.validate({ ...selected, parameters: { ...selected.parameters, layer_decomposition: true } }).length);
});

test("each layer route requests one stack and preserves the back-to-front order", () => {
  for (const provider of ["google", "comfy", "fal", "runware"]) {
    const { c, draft, ctx } = setup(
      provider,
      { layer_decomposition: true, num_layers: 3, background: "transparent" },
      "",
      [a],
    );
    assert.equal(missingRequiredPrompt(draft, c), false);
    assert.deepEqual(validateDraft(draft, 20), []);
    assert.ok(validateDraft({ ...draft, references: [] }, 20).length);
    assert.ok(validateDraft({ ...draft, layerOutputDirectory: undefined }, 20).length);
    assert.ok(c.validate({ ...draft, parameters: { ...draft.parameters, num_layers: 7 } }).length);
    const r = c.compile(ctx);
    assert.doesNotMatch(JSON.stringify(r.body), /layer_decomposition|"transparent"|"TRANSPARENT"/);
    if (provider === "google") {
      assert.equal(r.body.response_format.mime_type, "image/png");
      assert.deepEqual(validateBatchDraft(draft), []);
      assert.match(compileBatchRequest(c, ctx).prompt, /3 full-canvas/);
    }
    if (provider === "fal") {
      assert.ok(r.url.endsWith("/layer-decomposition"));
      assert.equal(r.body.num_layers, 3);
      assert.equal(r.body.image_url, a);
    }
    if (provider === "runware") assert.equal(r.body[0].outputFormat, "PNG");
    const urls = ["a", "b", "c"];
    const parts = urls.map((fileUri) => ({ fileData: { mimeType: "image/png", fileUri } }));
    const raw = {
      fal: { layers: urls.map((url) => ({ url })) },
      runware: {
        data: [
          {
            imageURL: "a",
            outputs: {
              layers: [
                { url: "b", zIndex: 1 },
                { url: "c", zIndex: 2 },
              ],
            },
          },
        ],
      },
      google: { steps: [{ type: "model_output", content: urls.map((uri) => ({ type: "image", uri })) }] },
      comfy: { candidates: [{ content: { parts: [{ ...parts[0], thought: true }, ...parts] } }] },
    }[provider];
    const results = fullCanvasResult(imageResults(c.protocol, raw, draft));
    assert.equal(results.length, 1);
    const sources = results[0].layerSources;
    assert.deepEqual(
      sources.map((x) => x.zIndex),
      [0, 1, 2],
    );
    assert.deepEqual(
      sources.map((x) => x.url),
      urls,
    );
    assert.equal(validateLayerSources(sources, 5), undefined);
    assert.ok(validateLayerSources([...sources, sources[1]], 5));
  }
});

test("segmentation counts non-empty lines and keeps the clean and marked images separate", () => {
  for (const provider of providers) {
    const multi = ["google", "comfy", "fal"].includes(provider);
    const prompt = multi ? "red circle\n\nblue square" : "red circle";
    const { c, draft, ctx } = setup(
      provider,
      { object_segmentation: true, marked_image: true, placement: "centered", background: "opaque" },
      prompt,
      [a, b],
    );
    assert.equal(c.outputCount(draft.parameters, prompt), multi ? 2 : 1);
    assert.deepEqual(validateDraft(draft, 20), []);
    assert.ok(c.validate({ ...draft, references: [draft.references[0]] }).length);
    assert.ok(c.validate({ ...draft, mask: { referenceId: "ref0" } }).length);
    if (!multi) assert.ok(c.validate({ ...draft, prompt: "a\nb" }).length);
    const r = c.compile(ctx),
      body = JSON.stringify(r.body);
    assert.doesNotMatch(body, /object_segmentation|num_layers|num_images|opaque|OPAQUE/);
    if (provider === "fal") {
      assert.ok(r.url.endsWith("/segment"));
      assert.deepEqual(r.body.objects, ["red circle", "blue square"]);
      assert.equal(submittedPrompt(r), "red circle\nblue square");
      assert.equal(r.body.image_url, a);
      assert.equal(r.body.marked_image_url, b);
      assert.ok(c.validate({ ...draft, prompt: "hat\n".repeat(11) }).length);
    } else {
      assert.match(body, /transparent/i);
      assert.match(body, /Image 2 marks/);
      assert.match(body, /Center the subject/);
    }
    if (provider === "google")
      assert.equal(compileBatchRequest(c, ctx).body.generationConfig.imageConfig.background, "TRANSPARENT");
  }
});

test("layered SVG uses the native operation and excludes hidden image settings", () => {
  for (const provider of ["google", "comfy", "fal", "runware"]) {
    const parameters =
      provider === "runware" ? { outputFormat: "SVG", enable_image_search: true } : { svg_layering: true };
    const { c, draft, ctx } = setup(
      provider,
      { ...parameters, background: "transparent", resolution: "2K" },
      "a blue wave",
      [a],
    );
    assert.deepEqual(validateDraft(draft, 20), []);
    assert.ok(c.validate({ ...draft, mask: { referenceId: "ref0" } }).length);
    const r = c.compile(ctx);
    assert.doesNotMatch(JSON.stringify(r.body), /background|google_search|imageSearch|previous_interaction_id/);
    if (provider === "google") {
      assert.equal(r.body.generation_config.image_config.task, "svg_layering");
      assert.deepEqual(r.body.response_modalities, ["text", "image"]);
      assert.equal(compileBatchRequest(c, ctx).body.generationConfig.imageConfig.task, "SVG_LAYERING");
    } else if (provider === "comfy") {
      assert.equal(r.body.generationConfig.imageConfig.task, "SVG_LAYERING");
      assert.deepEqual(r.body.generationConfig.responseModalities, ["TEXT", "IMAGE"]);
    } else if (provider === "fal") {
      assert.ok(r.url.endsWith("/svg-layering"));
      assert.deepEqual(r.body.image_urls, [a]);
      assert.equal(r.body.prompt, "a blue wave");
      assert.equal(r.body.svg_layering, undefined);
    } else {
      assert.equal(r.body[0].outputFormat, "SVG");
      assert.ok(c.validate({ ...draft, parameters: { ...draft.parameters, resolution: "4K" } }).length);
    }
  }
});

test("only the final SVG is saved, including on recovery and tool-only responses", async () => {
  const { queryGenerationResult } = await load("providers/recovery");
  const { draft } = setup("google", { svg_layering: true });
  const mime = "image/svg+xml";
  const result = {
    steps: [
      {
        type: "model_output",
        content: [
          { type: "image", uri: "staged:preview", mime_type: "image/png" },
          { type: "image", uri: "staged:original", mime_type: mime },
        ],
      },
    ],
  };
  assert.deepEqual(imageResults("interactions", result, draft), [{ url: "staged:original", mediaType: mime }]);
  const code = "<svg><text>水獭</text></svg>";
  const call = (svg_code) => ({ toolCall: { args: { svg_code } } });
  const preview = { inlineData: { mimeType: "image/png", data: "YQ==" } };
  const parse = (parts) => imageResults("gemini", { candidates: [{ content: { parts } }] }, draft);
  const [fallback] = parse([call("<svg></svg>"), call(code), preview]);
  assert.equal(Buffer.from(fallback.url.split(",")[1], "base64").toString(), code);
  assert.deepEqual(parse([call(code), { fileData: { fileUri: "staged:vector", mimeType: mime } }, preview]), [
    { url: "staged:vector", mediaType: mime },
  ]);
  assert.ok(parse([preview])[0].error);
  const fal = setup("fal", { svg_layering: true });
  const fetched = await queryGenerationResult(
    fal.c,
    { remoteId: "id", statusUrl: "status", resultUrl: "result" },
    async (q) =>
      q.url === "status" ? { status: "COMPLETED" } : { svg: { url: "vector" }, preview_image: { url: "preview" } },
    fal.draft,
  );
  assert.deepEqual(fetched.images, [{ url: "vector", mediaType: mime }]);
});

test("upscale uses images only, retains order, and hides unrelated controls", async () => {
  const { outputsPerRequest } = await load("models/creation");
  for (const provider of ["openrouter", "comfy"]) {
    const { c, draft } = setup(provider, { upscale: true }, "", [a]);
    assert.ok(!c.imageTasks.some((t) => t.field === "upscale"));
    assert.ok(validateDraft(draft, 20).length);
  }
  for (const provider of ["google", "fal", "runware"]) {
    const inputs = provider === "runware" ? [a] : [a, b];
    const { c, draft, ctx } = setup(
      provider,
      { upscale: true, aspect_ratio: "3:2", background: "transparent", thinking_level: "high" },
      "",
      inputs,
    );
    assert.equal(missingRequiredPrompt(draft, c), false);
    assert.equal(outputsPerRequest(draft, c), inputs.length);
    assert.deepEqual(validateDraft(draft, 20), []);
    assert.ok(validateDraft({ ...draft, prompt: "a word" }, 20).length);
    assert.ok(c.validate({ ...draft, references: [] }).length);
    assert.ok(c.validate({ ...draft, parameters: { upscale: true, resolution: "1K" } }).length);
    const request = c.compile(ctx);
    const body = request.body;
    assert.doesNotMatch(JSON.stringify(body), /prompt|"text"|aspect|background|thinking|2:3/i);
    if (provider === "google") {
      assert.equal(body.generation_config.image_config.task, "upscale");
      assert.equal(body.response_format.image_size, "2K");
      assert.deepEqual(
        body.input.map((x) => x.data),
        ["YQ==", "Yg=="],
      );
      assert.deepEqual(validateBatchDraft(draft), []);
      const batch = compileBatchRequest(c, ctx).body;
      assert.deepEqual(
        batch.contents[0].parts.map((x) => x.inlineData.data),
        ["YQ==", "Yg=="],
      );
      assert.equal(batch.generationConfig.imageConfig.task, "UPSCALE");
    }
    if (provider === "runware") {
      assert.equal(body[0].settings.task, "upscale");
      assert.equal(body[0].resolution, "2K");
      assert.deepEqual(body[0].inputs.referenceImages, [a]);
      assert.ok(
        validateDraft({ ...draft, references: [...draft.references, { id: "ref1", purpose: "reference" }] }, 20).length,
      );
    }
    if (provider === "fal") {
      assert.ok(request.url.endsWith("/upsample"));
      assert.deepEqual(body, { resolution: "2K", image_urls: [a, b] });
    }
    const task = c.imageTasks.find((t) => t.field === "upscale");
    assert.equal(selectImageTask({ ...draft, parameters: { resolution: "1K" } }, c, task).parameters.resolution, "2K");
  }
});

test("8K eligibility uses prepared dimensions and provider-specific patch thresholds", () => {
  for (const provider of ["google", "fal", "runware"]) {
    const { c, ctx } = setup(provider, { upscale: true, resolution: "8K" }, "", [a]);
    const compile = (width, height) => c.compile({ ...ctx, imageDimensions: [{ width, height }] });
    assert.throws(() => compile(2048, 1024), /2K/);
    assert.doesNotThrow(() => compile(2049, 1024));
    assert.throws(() => compile(2048, 15));
    assert.throws(() => compile(16384, 8192));
    if (provider === "runware") assert.throws(() => compile(4096, 512));
    else assert.doesNotThrow(() => compile(4096, 512));
    if (provider === "google")
      assert.throws(() => compileBatchRequest(c, { ...ctx, imageDimensions: [{ width: 1024, height: 1024 }] }), /2K/);
  }
});

test("instance, depth and normal maps bind to one source and request lossless output", () => {
  for (const provider of ["google", "fal", "comfy", "runware"]) {
    for (const field of ["instance_segmentation", "metric_depth", "surface_normals"]) {
      const prompt = field === "instance_segmentation" ? "pears" : "";
      const { c, draft, ctx } = setup(
        provider,
        { [field]: true, aspect_ratio: "2:3", background: "transparent" },
        prompt,
        [a],
      );
      assert.deepEqual(validateDraft(draft, 20), []);
      assert.equal(missingRequiredPrompt(draft, c), false);
      assert.ok(c.validate({ ...draft, references: [] }).length);
      assert.ok(c.validate({ ...draft, mask: { referenceId: "ref0" } }).length);
      const req = c.compile(ctx);
      assert.doesNotMatch(JSON.stringify(req.body), /background|aspectRatio|aspect_ratio|2:3|num_images/);
      if (provider === "fal") {
        assert.ok(req.url.endsWith("/dense-perception"));
        assert.equal(req.body.task, field);
        assert.equal(req.body.image_url, a);
        assert.equal(submittedPrompt(req), prompt);
        if (field === "instance_segmentation") {
          assert.equal(req.body.target, "pears");
          assert.ok(c.validate({ ...draft, prompt: "a".repeat(5001) }).length);
        }
      } else {
        assert.match(JSON.stringify(req.body), /PNG|image\/png/);
        const text = submittedPrompt(req);
        assert.match(text, /pixel-for-pixel/);
        if (field === "instance_segmentation") assert.match(text, /pears/);
        if (field === "metric_depth") assert.match(text, /metric depth/);
        if (field === "surface_normals") assert.match(text, /surface normal/);
        if (provider === "google") assert.equal(compileBatchRequest(c, ctx).prompt, text);
      }
    }
  }
});

test("mask editor only offers saved instance maps for its own source image", async () => {
  const { instanceMapsFor } = await load("create/instanceMaps");
  function map(id, source, createdAt, changes = {}) {
    return {
      draft: { parameters: { instance_segmentation: true }, references: [{ assetId: source }], prompt: "pears" },
      createdAt,
      results: [{ status: "saved", assetId: id }],
      ...changes,
    };
  }
  const maps = instanceMapsFor(
    [
      map("old", "a", 1),
      map("new", "a", 2),
      map("other", "b", 3),
      map("hidden", "a", 4, { historyDeletedAt: 123 }),
      map("pending", "a", 5, { results: [{ status: "pending" }] }),
    ],
    "a",
  );
  assert.deepEqual(
    maps.map((m) => m.id),
    ["new", "old"],
  );
});

test("instance selection toggles matching colors without changing unrelated paint", async () => {
  const { toggleInstance } = await load("create/instanceMaps");
  const rgba = (...pixels) => ({
    width: pixels.length,
    height: 1,
    data: new Uint8ClampedArray(pixels.flatMap((p) => [...p, 255])),
  });
  const black = [0, 0, 0],
    white = [255, 255, 255];
  const map = rgba([255, 0, 0], [0, 1, 0], [249, 3, 0], [2, 0, 255], black);
  const mask = rgba(black, black, black, black, white);
  assert.equal(toggleInstance(map, mask, 1, 0), false);
  assert.equal(toggleInstance(map, mask, 5, 0), false);
  assert.equal(toggleInstance(map, mask, 0.8, 0.4), true);
  assert.deepEqual(mask, rgba(white, black, white, black, white));
  toggleInstance(map, mask, 3, 0);
  assert.deepEqual(mask, rgba(white, black, white, white, white));
  toggleInstance(map, mask, 2, 0);
  assert.deepEqual(mask, rgba(black, black, black, white, white));
});

test("a visual guide alone identifies a single target without a user prompt", () => {
  for (const provider of providers) {
    const { c, draft, ctx } = setup(provider, { object_segmentation: true, marked_image: true }, "", [a, b]);
    assert.deepEqual(validateDraft(draft, 20), []);
    assert.equal(missingRequiredPrompt(draft, c), false);
    assert.equal(c.outputCount(draft.parameters, draft.prompt), 1);
    assert.ok(c.validate({ ...draft, references: [draft.references[0]] }).length);
    const req = c.compile(ctx);
    if (provider === "fal") {
      assert.equal(req.body.image_url, a);
      assert.equal(req.body.marked_image_url, b);
      assert.equal(req.body.objects, undefined);
    } else assert.match(submittedPrompt(req), /single object indicated/);
    if (provider === "google") {
      assert.deepEqual(validateBatchDraft(draft), []);
      assert.match(compileBatchRequest(c, ctx).prompt, /single object indicated/);
    }
    draft.parameters.marked_image = false;
    draft.references.pop();
    assert.equal(missingRequiredPrompt(draft, c), true);
    assert.ok(c.validate(draft).length);
  }
});

test("an interaction waits for the whole snapshot, then stops on a terminal response", async () => {
  const { queryGenerationResult } = await load("providers/recovery");
  const { ProviderTaskFailed } = await load("providers/transport");
  const { c, draft } = setup("google", { object_segmentation: true }, "red\nblue", [a]);
  const steps = [{ type: "model_output", content: [{ type: "image", uri: a }] }];
  const ask = (response) =>
    queryGenerationResult(
      c,
      { remoteId: "job", statusUrl: "job-url" },
      async (query) => {
        assert.equal(query.method, "GET");
        return response;
      },
      draft,
    );
  assert.deepEqual(imageResults("interactions", { status: "in_progress", steps }, draft), []);
  assert.equal((await ask({ status: "in_progress", steps })).done, false);
  const empty = await ask({ status: "completed", steps: [] });
  assert.ok(empty.done && empty.images[0].error);
  for (const status of ["incomplete", "requires_action", "requires_continuation"]) {
    const partial = await ask({ status, steps });
    assert.equal(partial.done, true);
    assert.equal(partial.images[0].url, a);
    assert.match(partial.images[1].error, new RegExp(status));
  }
  await assert.rejects(ask({ status: "failed", error: { message: "failed job" }, steps }), ProviderTaskFailed);
  assert.match(imageResults("gemini", { promptFeedback: { blockReason: "SAFETY" } }, draft)[0].error, /SAFETY/);
});

test("final result counts retain good images and expose incomplete tasks", () => {
  for (const { c, draft } of [
    setup("comfy", { object_segmentation: true }, "red\n\nblue", [a]),
    setup("google", { upscale: true }, "", [a, b]),
    setup("fal", { upscale: true }, "", [a, b]),
  ]) {
    const partial = finalTaskResults(c, draft, [{ url: a }]);
    assert.equal(partial[0].url, a);
    assert.match(partial[1].error, /1\/2/);
    assert.deepEqual(finalTaskResults(c, draft, partial), partial);
    const all = [{ url: a }, { url: b }];
    assert.deepEqual(finalTaskResults(c, draft, all), all);
  }
  const { c, draft } = setup("fal", { num_images: 4 }, "ordinary image");
  assert.deepEqual(finalTaskResults(c, draft, [{ url: a }]), [{ url: a }]);
});

test("a missing file is terminal but an acknowledgement or interrupted query is not", async () => {
  const { runwareResponse } = await load("providers/runware");
  const { queryGenerationResult } = await load("providers/recovery");
  const { ProviderTaskFailed, NetworkError } = await load("providers/transport");
  const success = { taskType: "imageInference", taskUUID: "job", status: "success" };
  assert.equal(runwareResponse({ data: [success] }, "job", "submit").done, false);
  assert.equal(runwareResponse({ data: [{ ...success, status: "processing" }] }, "job", "poll").done, false);
  const empty = runwareResponse({ data: [success] }, "job", "poll");
  assert.ok(empty.done && empty.failures.length === 1);
  const { c, draft } = setup("fal", { metric_depth: true }, "", [a]);
  const ask = (getResult) =>
    queryGenerationResult(
      c,
      { remoteId: "job", statusUrl: "status", resultUrl: "result" },
      async (q) => (q.url === "status" ? { status: "COMPLETED" } : getResult()),
      draft,
    );
  assert.ok((await ask(() => ({ image: {} }))).images[0].error);
  await assert.rejects(
    ask(() => ({ images: [] })),
    ProviderTaskFailed,
  );
  await assert.rejects(
    ask(() => {
      throw new NetworkError("offline");
    }),
    NetworkError,
  );
});

test("batch transfer replaces the remembered operation, including Runware's SVG selector", () => {
  const { c, draft: prior } = setup("google", { layer_decomposition: true }, "", [a]);
  for (const [source, expected] of [
    [setup("google", {}, "draw a lake"), undefined],
    [setup("comfy", { object_segmentation: true }, "red\ngreen", [a]), "object_segmentation"],
    [setup("fal", { upscale: true, resolution: "4K" }, "", [a, b]), "upscale"],
    [setup("runware", { outputFormat: "SVG" }, "draw a lake", [a]), "svg_layering"],
  ]) {
    const transferred = transferDraft(source.draft, c, prior);
    assert.equal(activeImageTask(transferred, c)?.field, expected);
    assert.equal(transferred.layerOutputDirectory, undefined);
    assert.deepEqual(validateBatchDraft(transferred), []);
    if (expected === "svg_layering") {
      const body = compileBatchRequest(c, { ...source.ctx, draft: transferred }).body;
      assert.equal(body.generationConfig.imageConfig.task, "SVG_LAYERING");
    }
  }
  assert.equal(prior.parameters.layer_decomposition, true);
});

test("MCP advertises executable operations and validates the same guide and prompt rules", async () => {
  const { modelTools } = await load("services/mcp/models");
  const { checkCreation } = await load("services/mcp/creation");
  const checks = { assetExists: async () => true, checkCredential: async () => true };
  const get = modelTools.find((tool) => tool.definition.name === "get_model");
  for (const provider of providers) {
    const { c } = setup(provider);
    const result = await get.call({ combinationId: c.id });
    assert.equal(result.structuredContent.ok, true);
    const { capabilities, parametersSchema } = result.structuredContent.data;
    assert.equal(capabilities.imageTasks.length, c.imageTasks.length);
    const references = [0, 1].map((n) => ({ id: "ref" + n, assetId: "asset" + n }));
    for (const task of capabilities.imageTasks) {
      assert.ok(Object.hasOwn(parametersSchema.properties, task.field));
      if (task.operation === "object_segmentation") {
        assert.deepEqual([task.minReferences, task.maxReferences], [1, 2]);
        assert.equal(task.maxObjects, { fal: 10, runware: 1, openrouter: 1 }[provider]);
      } else if (task.operation === "upscale") {
        assert.equal(task.maxReferences, provider === "runware" ? 1 : 14);
      } else if (task.operation !== "svg_layering") {
        assert.deepEqual([task.minReferences, task.maxReferences], [1, 1]);
      }
      const input = {
        combinationId: c.id,
        parameters: { [task.field]: task.value },
        references: references.slice(0, 1),
      };
      if (task.operation === "layer_decomposition") {
        const { issues } = await checkCreation(input, "regular", "creation", checks);
        assert.deepEqual(
          issues.map((x) => x.code),
          ["OUTPUT_DIRECTORY_REQUIRED"],
        );
        continue;
      }
      if (task.operation === "object_segmentation") {
        input.parameters[task.promptOptionalWhen] = true;
        input.references = references;
      } else if (task.prompt === "required") input.prompt = "a blue wave";
      const { issues } = await checkCreation(input, "regular", "creation", checks);
      assert.deepEqual(issues, [], provider + " " + task.operation);
    }
    if (provider !== "google") continue;
    const batch = await get.call({ combinationId: c.id, mode: "batch" });
    const fields = batch.structuredContent.data.parametersSchema.properties;
    assert.ok(fields.upscale && fields.object_segmentation);
    assert.equal(fields.previous_interaction_id, undefined);
    assert.equal(fields.mime_type, undefined);
  }
});

test("layer lists use native fal descriptions, ordered instructions and matching PSD labels", () => {
  const names = ["白色背景", "红梨", "青い梨"];
  const prompt = " 白色背景 \n\n 红梨\r\n青い梨  ";
  for (const provider of ["google", "comfy", "fal", "runware"]) {
    const { c, draft, ctx } = setup(provider, { layer_decomposition: true, layer_list: true, num_layers: 5 }, prompt, [
      a,
    ]);
    assert.deepEqual(validateDraft(draft, 20), []);
    assert.equal(missingRequiredPrompt({ ...draft, prompt: "" }, c), true);
    for (const n of [0, 2, 7]) {
      const bad = { ...draft, prompt: Array(n).fill("layer").join("\n") };
      assert.ok(validateDraft(bad, 20).length);
      assert.ok(c.measurePrompt(bad).error);
    }
    const r = c.compile(ctx);
    assert.doesNotMatch(JSON.stringify(r.body), /num_layers|layer_list/);
    if (provider === "fal") {
      assert.deepEqual(r.body.layers, names);
      assert.equal(r.body.prompt, undefined);
      assert.equal(submittedPrompt(r), names.join("\n"));
    } else {
      assert.match(submittedPrompt(r), /exactly 3 full-canvas.*Layer 0: 白色背景\nLayer 1: 红梨\nLayer 2: 青い梨/s);
      if (provider === "google") assert.equal(compileBatchRequest(c, ctx).prompt, submittedPrompt(r));
    }
    const sources = [0, 2, 1].map((zIndex) => ({ zIndex, url: "file" + zIndex }));
    const result = finalTaskResults(c, draft, [{ layerSources: sources }])[0];
    assert.deepEqual(
      result.layerSources.map((l) => l.name),
      [names[0], names[2], names[1]],
    );
    assert.equal(sources[1].name, undefined);
    const different = finalTaskResults(c, draft, [...sources, { url: "extra" }])[0];
    assert.ok(different.layerSources.every((l) => l.name === undefined));
  }
});

test("contenteditable preserves typed and pasted lines and stable image tokens", async () => {
  const { promptText } = await load("create/promptText");
  const text = (textContent) => ({ nodeName: "#text", textContent });
  const div = (...childNodes) => ({ nodeName: "DIV", childNodes });
  const br = { nodeName: "BR" };
  const ref = { nodeName: "SPAN", dataset: { referenceId: "source" }, childNodes: [text("pear")] };
  assert.equal(promptText(div(br)), "");
  assert.equal(promptText(div(div(br))), "");
  assert.equal(promptText(div(br, div(br))), "\n");
  assert.equal(promptText(div(text("red"), div(text("green")), div(text("blue")))), "red\ngreen\nblue");
  assert.equal(promptText(div(div(text("red")), div(br), div(text("blue")), div(br))), "red\n\nblue\n");
  assert.equal(
    promptText(div(text("red "), ref, div(br), div(text("blue "), ref))),
    "red [[ref:source]]\n\nblue [[ref:source]]",
  );
  assert.equal(promptText(div(text("red"), br, text("blue"))), "red\nblue");
  assert.equal(promptText(div(text("a\nb\nc"))), "a\nb\nc");
});
