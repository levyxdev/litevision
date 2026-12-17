# apimodels.app as a litevision Provider

Research note, checked 2026-12-17. Question: should litevision add apimodels.app (APIMODELS) as a Provider, starting from <https://apimodels.app/zh/models?type=image>, and can an existing Protocol adapter serve it?

Everything below comes from apimodels.app's own pages, its OpenAPI spec, or responses I got from its API without a key. I had no Credential, so anything that needs a key is marked **unverified**.

## Short answer

APIMODELS is an aggregator in the same mould as APIMart. Image Jobs go through one asynchronous task API: submit, get a task id, poll. Its envelope differs from APIMart's in every field, so the `apimart` adapter cannot be reused as it is. The `openai-images` adapter works only in a narrow sync mode that the Agent would have to trigger by hand. A new `apimodels` Protocol adapter, modelled on `src/protocols/apimart.ts`, is the right fit. Its public, keyless model list and its OpenAPI spec make that adapter easier to write than APIMart's was.

## 1. What apimodels.app is

| Fact | Value | Source |
| --- | --- | --- |
| Operator | PIXLUME LLC, a Wyoming (USA) LLC, 30 N Gould St Ste R, Sheridan, WY 82801 | <https://apimodels.app/terms> §1, <https://apimodels.app/about>, <https://apimodels.app/privacy> |
| What it is | "a unified AI model API aggregation service: a single endpoint and API key to call third‑party image, video, large‑language and audio models". It is a relay: inputs go "to an upstream provider that runs the model: the model's maker or another API provider serving the same model" | terms §1, privacy §3 |
| Launched / scale (self-reported) | launched 2026-01-18; "190+ active … models", "6,000+ registered creators" | <https://apimodels.app/about> |
| Base URL | `https://api.apimodels.app/v1` (recommended, request bodies up to 100 MB). `https://apimodels.app/api/v1` is the same API but caps bodies at about 4.5 MB (413) | <https://apimodels.app/docs.md> "Base URL"; <https://apimodels.app/llms.txt> "Getting started" |
| Auth | `Authorization: Bearer <key>`. The OpenAPI spec also accepts `x-api-key` and `x-goog-api-key` | docs.md "Authentication"; <https://api.apimodels.app/openapi.json> `components.securitySchemes` |
| Key format | Not documented; keys are created at `/console/api-keys`. **Unverified** | docs.md |
| Billing | Pay as you go from a prepaid USD balance. Failed tasks are not charged. A task reserves `reservedCredits` when it is created and settles to `credits` when it completes. $0.20 free trial credit (one new account per IP). Stripe, Alipay (CNY), PayPal and USDT are mentioned | docs.md "Pay per Use"; <https://apimodels.app/docs/image.md> "Create Task Response"; terms §4; privacy §2; <https://apimodels.app/pricing> FAQ |
| Regions | Sold as reachable from anywhere, China included ("you do not need to handle each provider's regional access"). Front end on Cloudflare; the API origin answered through Cloudflare (`server: cloudflare`, ray `…-IAD`) | pricing FAQ; response headers of `GET https://api.apimodels.app/v1/models` |
| Brand warning | `apimodel.store` (singular) is an impersonation site, not affiliated | <https://apimodels.app/about#official-domain>, llms.txt |
| Agent-facing docs | `llms.txt`, `llms-full.txt` (all docs as one Markdown file), a `.md` version of every docs page, and an OpenAPI 3 spec | <https://apimodels.app/llms.txt>, <https://api.apimodels.app/openapi.json> |

## 2. Models

### Image

`GET https://api.apimodels.app/v1/models` answered without a key on 2026-12-17. It listed **213 models: 50 image**, 68 video, 62 chat, 30 audio, 2 embedding and 1 "decision". The web catalog at `/zh/models?type=image` showed "图像 47" (image 47) and "视频 62" (video 62) at the same time, so the page and the API differ slightly. Every image model has `endpoint: "/v1/images/generations"` and `async: true`. The `?type=` query is ignored by the API, which always returns the full list, so the client must filter on `modality`.

Model ids and list prices in USD per image, from the `pricing` field of that response. Tiers are as the API names them.

| Upstream family | Model ids | Price per image |
| --- | --- | --- |
| OpenAI GPT Image 2 | `gpt-image-2` (async, `aspect_ratio` + `resolution`), `gpt-image-2-all` (OpenAI-SDK sync channel, quality matrix), `gpt-image-2-lite` | 0.025 / 0.03 / 0.05 (1K/2K/4K); `-all` 0.01–0.23; `-lite` flat 0.01 |
| OpenAI GPT Image 2.5 / 2.6 | `gpt-image-2.5-flare` (alias `gpt-image-2.5`), `gpt-image-2.5-sunburst`, `gpt-image-2.6-flare` (alias `gpt-image-2.6`), `gpt-image-2.6-sunburst` | 2.5: 0.01–0.47 by resolution × quality; 2.6: `see_docs` (per image from 0.01, some modes per token) |
| Google Gemini / "Nano Banana" | `gemini-2.5-flash-image`, `gemini-3-pro-image`, `gemini-3-pro-image-preview`, `gemini-3-pro-image-gemini`, `gemini-3.1-flash-image`, `gemini-3.1-flash-image-gemini`, `gemini-3.1-flash-image-preview`, `gemini-3.1-flash-lite-image`, `nano-banana-2-1`, `nano-banana-3` (aliases `gemini-nano-banana-3`, `nanobanana-3`), `nanobanana-2-beta` | 0.02–0.08; `nano-banana-3` 0.02 (0.5K/1K) to 0.10 (8K) |
| ByteDance Seedream | `doubao-seedream-4-5-251128`, `doubao-seedream-5-0-260128`, `doubao-seedream-5-0-flash`, `doubao-seedream-5-0-pro`, `doubao-seedream-5-5`, `seedream-5.0-pro-spicy` | 0.025–0.10 |
| Kling (Kuaishou) | `kling-image-4.0`, `kling-image-4.0-long`, `kling-image-o1`, `kling-v3-image`, `kling-v2-new` (V3 Omni), `kling-v2-1`, `kling-multi-image`, `kling-expand` | 0.0336–0.157; long image 0.2355–0.5966 |
| Qwen (Alibaba) | `qwen3-image`, `qwen3-image-pro`, `qwen-image-2.1`, `qwen-image-edit-spicy` | 0.016–0.075 |
| FLUX | `flux-2-klein-4b` | `see_docs` (from 0.006, per the image docs) |
| xAI Grok Imagine | `grok-imagine-image`, `grok-imagine-image-2`, `grok-imagine-image-pro` | 0.03–0.12 |
| MiniMax | `minimax-h3-image`, `minimax-h3-image-highspeed` | 0.03–0.18 |
| Microsoft MAI | `mai-image-2.7`, `mai-image-2.7-flash` | `see_docs` (per token, about 0.05 / 0.015 per 1K image) |
| Others | `muse-image` (Meta), `sparkpix-image`, `sparkpix-image-edit`, `z-image-spicy`, `z-image-spicy-pro`, `real-esrgan` (upscaler) | 0.005–0.03 |

Sources: the `GET /v1/models` response; the table "All Image Models & Pricing" in <https://apimodels.app/docs/image.md>; the per-model docs linked from each entry's `docs_url`.

### Video

Video exists and is large: 68 models in `/v1/models` with `endpoint: "/v1/video/generations"`. They include Kling 2.x–4.5, Seedance 2.x, Veo 3.1 Lite, PixVerse V7, Grok Imagine Video, HappyWan/Wan, MiniMax H3, LTX and Vidu. Video uses the same task contract on `/v1/video/generations` (llms.txt "Endpoints"; openapi.json `VideoGenerationRequest`). Under ADR 0005, video would become the video half of the same Protocol, not a second Protocol.

## 3. Wire format

### Image: one async task API (default)

From <https://api.apimodels.app/openapi.json> (`POST`/`GET /v1/images/generations`, `ImageGenerationRequest`, `TaskCreatedEnvelope`, `TaskStatus`) and <https://apimodels.app/docs/image.md>:

- **Submit**: `POST /v1/images/generations` with a JSON body. The body takes `model` (id or alias, case-insensitive) and `prompt`; every other field passes through to the model (`additionalProperties: true`). Shared fields are `aspect_ratio`, `resolution` (`1K`/`2K`/`4K`, which sets the price tier), `size`, `n` (1–9 "for models that support it"), `quality`, `output_format`, `mask` and `callback_url`.
- **Answer**: `{"code":200,"msg":"success","data":{"taskId":"…","state":"pending","model":"…","reservedCredits":0.03,"currency":"USD"}}`.
- **Poll**: `GET /v1/images/generations?task_id=<taskId>`. The video and audio GET paths are interchangeable with it. The docs recommend polling every 2–3 s (image docs) or 3–10 s (OpenAPI). `data.state` is `pending`, `processing`, `completed` or `failed`.
- **Completed**: `data.resultUrls: string[]`, plus `data.images: [{url,width,height}]` (measured size, for tasks since 2026-10-25), `data.credits` (USD charged), `costTime` and `usage` (for token-billed models). `resultJson` is a JSON string carrying model-specific extras such as layers.
- **Failed**: `data.failCode` takes one of `CONTENT_MODERATION`, `INVALID_INPUT`, `INSUFFICIENT_BALANCE`, `UPSTREAM_BUSY`, `UPSTREAM_FAILED`, `TIMEOUT`, `INTERNAL_ERROR` or `OTHER`. The task also carries `data.failMsg` and `data.retryable`; the code-to-retryable mapping is in `FailCode` in openapi.json and in docs.md "Generation Failure Codes".
- **HTTP errors** on the task endpoints use the envelope `{"code":<status>,"msg":"…"}` (`EnvelopeError`). Statuses are 400 (the message "says which field" for a per-model check), 401, 402 (states the amounts needed and available), 403 (task belongs to another account), 404, **410 retired model** (with `replacement`/`alternatives`), 413, 500 and 503 ("not run, nothing charged. Retry"). Observed without a key: `POST /v1/images/generations` → `401 {"code":401,"msg":"Invalid or missing API key"}`; `GET /v1/images/generations?task_id=abc` gave the same.
- **De-duplication**: "An identical request (same user, model and input) repeated within 5 seconds returns the existing taskId instead of creating a second task" (openapi.json `info.description`). This matters for litevision; see §5.
- **Webhook**: `callback_url` must be a public URL, and private or localhost addresses are rejected with 400. litevision runs on the User's machine, so it would poll.
- **No cancel endpoint** is documented. The OpenAPI paths have none, and `POST /v1/images/generations/{id}/cancel` and `/v1/tasks/{id}` both returned `404 unknown_endpoint`.

### References

`image` (URL, data URI or raw base64), `image_url`, `image_base64` + `image_mime_type`, `image_urls` / `images` (merged), and `mask` / `mask_url` / `mask_base64`. "The model decides which inputs it accepts" (openapi `createImage` description). The per-model docs disagree on the encoding:

- `gpt-image-2` takes URLs, data URIs or bare base64, up to 16 images of 10 MB each (<https://apimodels.app/docs/gpt-image-2.md> Notes).
- Seedream takes a URL or base64/data URI (<https://apimodels.app/docs/doubao-seedream.md>).
- `nano-banana-3` takes `image_urls` as a URL or data URI, up to 14 (<https://apimodels.app/docs/nano-banana-3.md>).
- The Gemini image family documents URLs only (<https://apimodels.app/docs/gemini-image.md>).
- FLUX.2 Klein takes `image_urls` URLs, up to 3 (<https://apimodels.app/docs/flux-2-klein-4b.md>).

The uniform choice is the same one APIMart forced: upload first. `POST /v1/files` with multipart field `file` returns `{"data":{"publicUrl":"…"}}`. Images are limited to 10 MB, and the files are "temporary storage for task inputs" (openapi `uploadFile`, `DirectUploadEnvelope`).

### Count and shape fields differ by model

- `n` is the common count field, but `nano-banana-3` uses `num_images` (1–4, `n` accepted as an alias).
- `muse-image` must be 1, and `grok-imagine` takes only 1.
- The `gpt-image-2` (async) and Gemini-family pages list no count field at all.

Sources: the `n`/`num_images` rows in <https://apimodels.app/llms-full.txt>.

Shape fields:

- Most models use `aspect_ratio` + `resolution`.
- Seedream 5.0 uses **`size` for the tier** (`1K`/`2K`) and `resolution` only for 4.5.
- `gpt-image-2-all` / 2.5 / 2.6 accept an exact `size: "WxH"`.

Source: the parameter tables of the per-model docs above.

### OpenAI-compatible sync mode (secondary)

`POST /v1/images/generations` "answers synchronously in the OpenAI Images shape when `size` is a `WxH` string … or the client is the OpenAI SDK / Vercel AI SDK, and no `callback_url` is sent. `async: true` forces a task" (openapi `info.description`). `POST /v1/images/edits` takes OpenAI's multipart `images.edit()` shape (<https://apimodels.app/docs/gpt-image-2-all.md>, <https://apimodels.app/docs/gpt-image-2-6.md>); unauthenticated it answered `401 {"error":{"message":"Invalid or missing API key","type":"authentication_error"}}`, which is the OpenAI error shape. Two caveats:

- After about 95 s the server sends HTTP 200 early and pads with spaces. A later failure then arrives as **a 200 body** `{"error":{code,message,task_id}}` with no `data` (gpt-image-2-all docs, "Sync mode: waiting and timeouts").
- The docs show the multipart field as `image` only. Whether `image[]` (what litevision sends for several references) is accepted is **unverified**.

### Gemini-native

`/v1beta/models/{model}:generateContent` exists for LLMs (llms.txt "Endpoints"). Nothing documents image models on it. litevision's `gemini` adapter speaks the Interactions API (`POST {base}/interactions`, `src/protocols/gemini.ts:100`), and `POST https://api.apimodels.app/v1beta/interactions` returned an nginx 404. So the Gemini models on APIMODELS are reachable only through the task API.

## 4. Live model list (ADR 0004)

- `GET /v1/models` and `GET /v1/models/{id-or-alias}` are **public, with no key** (openapi `security: []`; observed 200). Each entry has `id`, `modality` (`image`/`video`/…), `endpoint`, `aliases`, `async`, `docs_url`, `pricing_url` and `pricing {currency, unit, from, tiers[], note}`. An unknown id gave `404 {"error":{"message":"The model 'nope-x' does not exist","type":"invalid_request_error","code":"model_not_found"}}`.
- **No parameter schema** is published per model. `GET /v1/models/gpt-image-2/schema` gave `404 unknown_endpoint`, and the spec says per-model parameters "are documented at each model's `docs_url`". `fetchModelInfo` therefore has nothing to return as `parameterSchema` (`src/protocols/protocol.ts:152`). litevision would rely on a built-in Parameter Guide plus the model's `docs_url`.
- What the list does give: the Modality of every id, which fits `ModelIdsResult.modalities` (`src/protocols/protocol.ts:148`), and a docs link per Model (`docs_url`), which `docsUrl()` could use if it were cached.
- Because the list is public, it **cannot test a Credential**. An authenticated check is needed for "test connection": `GET /v1/balance` (401 without a key, observed; documented at <https://apimodels.app/docs/account.md>).

## 5. Fit with litevision

### Reuse unchanged? No

**`apimart`** (`src/protocols/apimart.ts`) has the right behaviour (async tasks, polling, upload-then-link references, resume from task ids, partial results), but every wire detail differs:

| Concern | `apimart` today | apimodels.app |
| --- | --- | --- |
| Submit answer | `data[0].task_id` (`apimart.ts:37-39`, `:154`) | `data.taskId` |
| Poll URL | `GET {base}/tasks/{id}?language=en` (`apimart.ts:160`) | `GET {base}/images/generations?task_id={id}` |
| Status field / values | `data.status`: completed / failed / cancelled / pending / processing (`apimart.ts:41-60`, `:168-186`) | `data.state`: pending / processing / completed / failed; no cancelled |
| Result | `data.result.images[].url` (string or array), `svg_url` (`apimart.ts:45-56`) | `data.resultUrls[]`, `data.images[{url,width,height}]`, extras in `resultJson` (a string) |
| Task failure | `data.error {code,message,type}` (`apimart.ts:58`, `:175-183`) | `data.failCode`, `failMsg`, `retryable` |
| HTTP error body | `{error:{code,message,type}}` (`apimart.ts:29-35`, `:104-113`) | `{code,msg}` on the task endpoints; `{error:{message,type,code}}` on `/models` and `/images/edits` |
| Cost | `data.cost` (`apimart.ts:44`) | `data.credits` (USD) |
| Reference upload | `POST /uploads/images` → `{url}` (`apimart.ts:115-136`) | `POST /files` → `{data:{publicUrl}}` |
| Model list | `GET /models?expand=category&category=image`, needs a key (`apimart.ts:230-248`) | `GET /models`, public, filter on `modality` |
| Model schema | `GET /models/{id}/schema` (`apimart.ts:251-262`) | none |
| Test connection | model list with the key (`apimart.ts:299-303`) | must use `GET /balance` (the list is public) |
| `n` per task | table of which models batch (`apimart.ts:78-96`); otherwise **n identical parallel tasks** (`:286`) | identical requests within 5 s are **merged into one task**, so n identical parallel submissions would probably return one image |
| Sync fallback | none | a `WxH` `size` in `provider_options` silently switches to the sync OpenAI shape unless `async: true` is sent |

**`openai-images`** (`src/protocols/openai-images.ts`) works only when the Agent always passes `size: "WxH"`. Without it, the task envelope fails `successSchema` (`openai-images.ts:18-20`) and the Job errors with "could not be read as OpenAI images" (`:93-96`). Even with `size` set, it does not serve the Gemini, Seedream, Kling or FLUX families, whose own fields are `aspect_ratio`/`resolution`, and nothing documents what sync mode does with them. Further problems:

- A failure after 95 s is a 200 with an `error` body, which the adapter would report as unreadable.
- References go multipart as `image[]` (`openai-images.ts:49-55`), which is unverified here.
- It has no `resume`, so an interrupted long render is lost.

It is fine as a stop-gap for `gpt-image-2-all` / `gpt-image-2.5-*` / `gpt-image-2.6-*` today. The User adds a Provider with base URL `https://api.apimodels.app/v1`, picks Protocol `openai-images`, and sets Standing Options `{ "size": "1024x1024" }`. This is **unverified without a key**.

**`gemini`**: not applicable (no Interactions API, see §3).

### A new `apimodels` adapter

Work, following the APIMart precedent:

1. **`src/protocols/apimodels.ts`**: a copy of the APIMart structure with the schemas above. It sets `model`, `prompt` and `image_urls` (from `POST /files` uploads) and always sends `async: true`. `reservedOptions` would be `model`, `prompt`, `image_urls`, `async` and `callback_url`. A resume handle `{ taskIds }`. Error mapping:
   - HTTP errors: `httpProviderError` with `codes: []`, `message: msg`, `options`.
   - Task failures: `classifyProviderError({ status: 0, codes: [failCode], message: failMsg })`. The existing patterns already map `CONTENT_MODERATION` to refusal and `INSUFFICIENT_BALANCE` to balance (`src/protocols/errors.ts:51-56`). Optionally map `UPSTREAM_BUSY` to `rate_limit` and `INVALID_INPUT` with a named option to `rejected_option`.
   - Retries: `sendToProvider` already retries 502/503/504 on submit and 5xx/429 on polls (`src/protocols/send.ts:46-48`), which matches the "503 not run, nothing charged" contract.

   `requestFields.image` would be `{ shape: ["aspect_ratio"], resolution: "resolution" }`, with family overrides in the guide; Seedream's `size` holds a tier, not a shape. There is no `cancel` and no `fetchModelInfo` (no schema), unless `ProviderModelInfo` grows a docs-URL or price field. `listModelIds` reads the public list and fills `modalities`. `testConnection` calls `GET /balance`.

   The `n` strategy needs a key to settle (see Risks). Send `n` (or `num_images`) where the docs give a range, and use one task per image elsewhere only if de-duplication is shown not to merge them.
2. **`src/protocols/guides/apimodels.ts`**: Parameter Guide entries per family, with `checked` dates and `sources` pointing at `https://apimodels.app/docs/<page>`. At minimum: GPT Image 2 (async), GPT Image 2.5/2.6, Nano Banana 3, the Gemini image family, Seedream 5.x, and Kling Image 4.0. The `tierSizes` tables from the gpt-image-2 page can be reused. APIMart's guide (`src/protocols/guides/apimart.ts`) cannot be shared, because the same upstream models take different field names here (APIMart puts the ratio in `size`; APIMODELS uses `aspect_ratio`).
3. **Register** in `src/protocols/index.ts:12-19`, add a preset `{ id: "apimodels", label: "APIMODELS", baseUrl: "https://api.apimodels.app/v1", protocol: "apimodels" }` in `src/settings/providers.ts:34-40` (this also feeds the settings page's protocol picker, `src/settings/page.ts:340-348`), and add a row to the Protocol table in `README.md:49-56`.
4. **Tests** in `test/apimodels.test.ts` through `startHarness` (`test/harness.ts`), mirroring `test/apimart.test.ts`. Fixtures go under `test/fixtures/apimodels/`:
   - `models.json`: a trimmed live capture, since it is public.
   - `submitted.json`, `task-pending.json`, `task-processing.json`, `task-completed.json`, `task-failed-moderation.json`: hand-written from the OpenAPI schemas and the docs examples.
   - Error envelopes `invalid-api-key.json` (the observed 401), `insufficient-balance.json` (402), `invalid-input.json` (400 naming a field), `retired-model.json` (410).
   - `upload.json` for `/files`.

   Document their sources in `test/fixtures/README.md`. Cases to cover: text-to-image; references uploaded then linked; `n` handling; partial result; a task failure per `failCode` class; resume after restart; `size: "WxH"` in `provider_options` still yields a task (`async: true` sent); the settings list with modalities; test connection via `/balance`.
5. **Video half (later, ADR 0005)**: `submitVideo` / `resumeVideo` on `/v1/video/generations`, with first and last frames uploaded to `/files` and sent as `first_frame_url` / `last_frame_url` (openapi `VideoGenerationRequest`).

Rough size: about 300 lines of adapter, 150–250 lines of guide, about 400 lines of tests plus fixtures. That is comparable to the APIMart work, and somewhat easier because there is an OpenAPI spec and a keyless model list.

## 6. Risks and open questions

- **De-duplication versus one task per image.** The 5-second identical-request merge (openapi `info.description`) means litevision's APIMart pattern of firing n identical tasks would probably return one image for models without a count field. Verify with a key; possible workarounds are `n` where supported, a per-task `seed`, or staggering.
- **Silent sync switch.** A `WxH` `size` from the Agent or the Standing Options turns the call synchronous unless `async: true` is sent (openapi `ImageGenerationRequest.size`/`async`). The adapter must reserve and force it.
- **Result retention**: 30 days on `r2.apimodels.app` (image.md "Important Notes"; privacy §5), much longer than APIMart's 24 h. litevision downloads at once anyway.
- **Data retention**: request parameters, prompts and input links included, are kept with the account with no automatic deletion; archives are kept for 1 year. Uploaded files are deleted after 30 days, and media fetched from a link after 3 days (privacy §5). Worth a line in the Parameter Guide notes or the README.
- **Reliability**: self-published success rates over 30 days. 45 of 82 models were at 99.9%; images are mostly 98–99.9%. 68.3% of image jobs that failed on the first attempt were recovered by automatic failover (<https://apimodels.app/reliability>). These are self-reported.
- **Rate limits**: 429 exists (docs.md), but no limits are published for image or video endpoints. **Unverified.**
- **Moderation**: fixed upstream. `moderation` is "accepted but ignored" on GPT Image 2.x (llms-full.txt). Some "spicy" models exist, which is the User's call.
- **ToS**: an "as is" service, liability capped at the last 3 months' payments, prices "may change with upstream costs", and no scraping or reselling of the Platform (terms §4–8). Nothing found that forbids use from a local MCP tool with the User's own key.
- **Churn**: model ids churn (aliases, `410` retired models with a `replacement`), and several prices are `see_docs`. A built-in Parameter Guide will age quickly; the `docs_url` from the live list helps.
- **Needs a key to verify**: the actual submit, poll, upload and error bodies; key format; whether `/files` links are accepted by every image model; `image[]` on `/images/edits`; whether `n` > 1 works on `gpt-image-2` async; `x-apimodels-cost` / `x-apimodels-request-id` headers on image calls; rate limits.

## 7. Live probe (2026-12-17)

Run with a real key against the cheapest models; $0.06 in all. The responses, with the account and key ids replaced, are in `test/fixtures/apimodels/`.

- **Credential check**: `GET /v1/balance` answers `{"code":200,"msg":"success","data":{"balance","total","frozen","currency","spendable"}}`.
- **Submit and poll** match the OpenAPI spec: `data.taskId` on submit, `data.state` `processing` then `completed` with `resultUrls` and, for images, `images[{url,width,height}]` with the measured size. A video's result has `resultUrls` only. Completed tasks carry `credits` (USD charged). They also echo `userId` and, inside the `param` string, `apiKeyId`: neither belongs in litevision's records.
- **De-duplication is real and keys on the normalised input.** Two identical `gpt-image-2-lite` requests sent together got the same `taskId`; so did two that differed only in `seed`, a field `gpt-image-2-lite` does not take, because the stored `param.input` keeps only the fields the model reads. Sending `n` identical tasks at once, as litevision does on APIMart, would return the same image `n` times.
- **`n` is not reliable.** `gpt-image-2-lite` with `n: 2`, documented as 1–10, returned one image and charged $0.01, with no error or shortfall in the answer.
- **References**: an image uploaded with `POST /v1/files` (multipart `file`) and passed as `image_urls` was used: the edit followed it. The stored input renames it to `images`. Upload links contain the account id (`/uploads/<userId>/…`).
- **Video frames**: `minimax-h3-lite` with `first_frame_url` and `last_frame_url` (two uploads), 2 s at 480p, returned an 864×480 MP4 of 2.33 s with an audio track whose first frame is the first upload's colour and last frame the second's. It took about 3 minutes.
- **Errors**: an unknown model is `400 {"code":400,"msg":"Invalid model: … Supported models: …"}` (the list names image models only); an unknown task `404 {"code":404,"msg":"Task not found"}`; too many references for `grok-imagine-video-1.5-lite` a `400` at submission; a request beyond the balance `402` with the amounts needed and held, checked before the parameters (a 99 s duration got the 402, not a 400).
- **A failed task's `retryable` is not about the request.** A reference link that 404s failed as `UPSTREAM_FAILED` with `retryable: true` and nothing charged; resending would fail the same way.
- Responses expose `x-apimodels-request-id` and `x-apimodels-cost` in `Access-Control-Expose-Headers`.

## Recommendation

**Add APIMODELS, with a new `apimodels` Protocol adapter** modelled on `apimart.ts`, plus its own Parameter Guide and a Provider preset at `https://api.apimodels.app/v1`. Do not reuse `apimart`: its envelope, poll path, upload and error shapes all differ. Do not rely on `openai-images` except as a stop-gap for the GPT Image `-all` / 2.5 / 2.6 sync channel with a fixed `WxH` `size`. Images come first; the video half can follow on the same Protocol later (ADR 0005). The adapter must always send `async: true`, list models from the public `/v1/models`, filtering on `modality`, and test the Credential with `/v1/balance`.

The live probe (§7) settled what needed a key: the response bodies are as documented and recorded, `/files` links work as references and as video frames, and de-duplication does merge identical tasks, so the adapter cannot send `n` identical tasks at once.
