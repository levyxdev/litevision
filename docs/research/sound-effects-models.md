# Sound-effect generation models

Research note, checked 2026-12-28. Question: are there large generative models that make sound effects (SFX, foley, ambience; not music, not speech), which of them can a program call, which can run on the User's own machine, and what would litevision need to reach them?

Everything below comes from the owner's own pages: API docs, pricing pages, terms, Hugging Face model cards, GitHub READMEs and LICENSE files. Every page was read on 2026-12-28. I signed up for nothing, called no paid API and downloaded no weights, so anything that needs a key or a run is marked **unverified**. Prices are list prices in USD unless a currency is named. "10 s clip" prices are my arithmetic from the stated rate.

## Short answer

Yes. Sound effects are a product category of their own now, with dedicated models on both sides.

The options that matter most:

1. **ElevenLabs Sound Effects v3** (`eleven_text_to_sound_v3`). The reference text-to-SFX API: one synchronous call, 0.5–30 s, seamless loops, $0.12 per minute, commercial use on any paid plan. It is also the model most aggregators resell, including Venice and APIMODELS, which litevision already has as Providers.
2. **Stable Audio 3 Small-SFX** (open weights, Stability AI). The local answer: a 433M-parameter SFX-only model, up to 120 s of 44.1 kHz stereo, that Stability itself ships an MLX route for and measures on an 8 GB M1 (a 10 s clip in about 1 s, 1.6 GB of RAM). Free for commercial use under $1M annual revenue; trained on licensed and Creative Commons audio.
3. **Mirelo SFX 2.1**. The reference video-to-SFX API: sound timed to footage up to 10 minutes, 48 kHz stereo, up to 4 variations, speech preserved. About ten times ElevenLabs' price per second.
4. **MOSS-SoundEffect v2.0** (open weights, OpenMOSS). The only current SFX model found under a plain Apache-2.0 licence: text to 48 kHz audio up to 30 s. Heavier than Stable Audio 3 Small (14 GB peak on a Mac in a community port) and its training data is not stated.
5. **Stable Audio 3.0 API** (Stability AI). $0.08 flat per generation for up to 380 s of 44.1 kHz stereo, music or sound. Worth knowing mostly because the price does not grow with length.

Google and OpenAI have no sound-effect endpoint: Veo makes sound effects only inside a video, Lyria is music, and OpenAI's docs list speech only. Most open video-to-audio research models (MMAudio, ThinkSound, PrismAudio, AudioX, TangoFlux, AudioGen, AudioLDM 2) are non-commercial.

## 1. Comparison

### APIs

| Model | Takes → makes | Length | Call | Price | 10 s clip | Output rights |
| --- | --- | --- | --- | --- | --- | --- |
| ElevenLabs SFX v3 | text → 1 file; MP3 44.1 kHz or WAV 48 kHz; `loop` | 0.5–30 s | sync `POST /v1/sound-generation` | $0.12/min | $0.02 | commercial on paid plans; not for resale as standalone sounds |
| Stability Stable Audio 3.0 | text or audio → 1 file; MP3/WAV 44.1 kHz stereo | 1–380 s | async, 202 then poll | $0.08 per generation | $0.08 | commercial; licensed training data |
| Stability Stable Audio 2.5 | same | 1–190 s | sync | $0.08 per generation | $0.08 | same |
| Mirelo SFX 2.1 | text or video → 1–4 files; WAV/MP3 48 kHz stereo or mono | text 0.1–600 s; video 1–600 s | `?wait=` up to 25 s, else poll | 20 credits/s stereo, 15 mono, per variation | $0.20 at $1.00 per 1,000 credits | commercial on a paid plan or bought credits |
| Kling Text to Audio | text (≤200 chars) → MP3 + WAV | 3–10 s | async task | $0.035 per call | $0.035 | commercial use "not restricted" |
| Kling Video to Audio | video 3–20 s (+ SFX and BGM prompts) → audio | video length | async task | $0.035 per call | $0.035 | same |
| Sonilo v1.1 | text → 1 file; WAV/MP3/AAC/FLAC | 0.5–180 s | async task | $0.0018/s | $0.018 | commercial for API output |
| Sonilo v1.1 video | video ≤480 s → audio | video length | async task | $0.009/s | $0.09 | same |
| ByteDance Seed Audio 1.5 | text, audio, image, video → speech + music + SFX in one track | ≤6 min | BytePlus ModelArk | ¥1/min text, ¥6/min with video (Volcengine) | about ¥0.17 | not read |
| Suno Sounds (through relays) | text → one-shot or loop, with BPM and key | not stated | APIMart task | about $0.0096 per generation on APIMart | $0.0096 | **unverified** through a relay |
| Adobe Firefly Generate Sound Effects | text, voice timing, video → 4 variations, 48 kHz | ≤30 s | web app only; no API found | 10 generative credits | n/a | commercial; licensed and public-domain training data |

### Open weights

| Model | Takes → makes | Length | Weights licence | Commercial use | Apple Silicon |
| --- | --- | --- | --- | --- | --- |
| Stable Audio 3 Small-SFX | text or audio → 44.1 kHz stereo | 120 s | Stability AI Community | yes under $1M annual revenue | yes, first-party MLX and CoreML; 1.6 GB on an M1 |
| Stable Audio 3 Medium | text or audio → 44.1 kHz stereo, music and sound | 380 s | Stability AI Community | same | yes, first-party MLX; 3.8 GB on an M1 |
| Stable Audio Open 1.0 / Small | text → 44.1 kHz stereo | 47 s / 11 s | Stability AI Community | same | not checked; superseded |
| MOSS-SoundEffect v2.0 | text (EN, ZH) → 48 kHz | 30 s | Apache-2.0 | yes | community MLX port; 14.2 GB peak on an M5 Max |
| HunyuanVideo-Foley | video + text → 48 kHz | not stated | Tencent Hunyuan Community | yes, but not in the EU, UK or South Korea | community MLX port; 8.6 GB peak on an M3 Max |
| MMAudio | video and/or text → audio | 8 s trained | CC BY-NC 4.0 | no | not documented; Ubuntu only |
| ThinkSound / PrismAudio | video + text → audio | not stated | Apache-2.0 / MIT tag, README forbids commercial use | no | not documented |
| AudioX | text, video, image, audio → audio | not stated | CC BY-NC 4.0 | no | not documented |
| TangoFlux | text → 44.1 kHz | 30 s | non-commercial research | no | not documented |
| AudioGen (AudioCraft) | text → 16 kHz | trained on 10 s | CC BY-NC 4.0 | no | not documented; 2023 |
| AudioLDM 2 | text → audio | not checked | CC BY-NC-SA 4.0 | no | not documented; repo idle since 2024 |

## 2. Commercial APIs

### ElevenLabs Sound Effects

| Fact | Value | Source |
| --- | --- | --- |
| Endpoint | `POST https://api.elevenlabs.io/v1/sound-generation`, JSON body, header `xi-api-key`. The response is the audio file itself: one synchronous call, one file | <https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert.md> |
| Body | `text` (required), `duration_seconds` (0.5–30; left out, the model picks a length from the prompt), `loop` (default false), `prompt_influence` (0–1, default 0.3), `model_id` | same |
| Models | `eleven_text_to_sound_v3` (SFX v3) and `eleven_text_to_sound_v2`. v2 is still the **default** and is deprecated: "will be removed on March 1, 2027". A request that omits `model_id` gets v2 | <https://elevenlabs.io/docs/overview/capabilities/sound-effects.md>, <https://elevenlabs.io/docs/overview/models.md> ("Deprecated models", "SFX v3") |
| Output | `output_format` query, default `mp3_44100_128`; also Opus, PCM, WAV (8–48 kHz), μ-law and A-law. MP3 at 192 kbps needs Creator or above; PCM and WAV at 44.1 kHz need Pro or above. The capabilities page says "MP3 for all effects; WAV at 48 kHz for non-looping effects" | API reference; capabilities page "Key facts" |
| Length | 30 s maximum. The API reference gives 0.5 s as the minimum; the capabilities page says 0.1 s | both pages |
| Price | $0.12 per minute, the same on every plan; plans include a number of generations (Free 8, Starter 150, Creator 605, Pro 3,000). The capabilities page counts it as 40 credits per second when a duration is given | <https://elevenlabs.io/pricing/api>; capabilities page |
| Concurrency | 4 sound-effect generations at once on Free and Starter, 6 on Creator and Pro, 8 on Scale and Business | models page "Concurrency and priority" |
| Rights | Free users "may only use the Services for non-commercial purposes" and must attribute; paid plans include a commercial licence that survives the subscription. Output may be built into films, games, ads and apps, but may not be sold or distributed "on a standalone basis" or as part of a sound library | <https://elevenlabs.io/terms-of-use> §1(c); <https://elevenlabs.io/docs/help-center/legal/can-i-publish-the-content-i-generate-on-the-platform>; <https://elevenlabs.io/creative-terms> Exhibit 4 §2 |
| Training data | The 2024 launch post says the model was fine-tuned on Shutterstock's library of licensed audio. Nothing found on what v3 was trained on | <https://elevenlabs.io/blog/sound-effects-are-here> |
| Video to SFX | None in the API: the Sound Effects API index lists the one endpoint | <https://elevenlabs.io/docs/api-reference/text-to-sound-effects/llms.txt> |

v3 against v2, in ElevenLabs' words: it follows multi-part prompts more closely, handles vocal and musical sounds better, and clips less on high-pitched sounds; exact repetition counts ("triangle hit 4 times") are not always followed.

### Stability AI: Stable Audio 3.0 and 2.5

Not an SFX-only model: one model family for music, stems, samples and sound effects. The prompting guide has a "Samples and sound effects" section (<https://docs.stability.ai/guides/prompting.md>).

| Fact | Value | Source |
| --- | --- | --- |
| Stable Audio 3.0 | `POST https://api.stability.ai/v2beta/audio/stable-audio/text-to-audio`, `multipart/form-data`, `Authorization: Bearer`. Answers `202 {"id"}`; poll `GET /v2beta/audio/results/{id}`, which answers 202 while running and 200 with the audio. Fields: `prompt`, `model` (`stable-audio-3`), `duration` (1–380, default 190), `steps` (4–8), `cfg_scale` (1–25), `seed`, `output_format` (`mp3` or `wav`), `fine_tunes`. Sibling endpoints `audio-to-audio` and `inpaint` | <https://docs.stability.ai/api-reference/stable-audio/text-to-audio.md> |
| Stable Audio 2.5 | `POST /v2beta/audio/stable-audio-2/text-to-audio`, synchronous. `duration` 1–190. `model` is `stable-audio-2.5` or `stable-audio-2` | <https://docs.stability.ai/api-reference/stable-audio-2/text-to-audio.md> |
| Output | 44.1 kHz stereo, one file per request; `accept: audio/*` for the file or `application/json` for base64 | same pages |
| Price | 1 credit = $0.01. 3.0 and 2.5: 8 credits per successful generation whatever the length. 2.0: 20 credits at the default 50 steps. Failed generations are free. 25 free credits at signup | <https://docs.stability.ai/pricing.md>; <https://platform.stability.ai/llms.txt> |
| Rate limit | 150 requests per 10 s, then 429 and a 60 s block | <https://docs.stability.ai/faq.md> |
| Rights | Commercial use of API output: "Yes, as long as the output doesn't violate anyone's copyright" | faq.md |
| Training data | Licensed data from the AudioSparx library; 3.0 and 2.5 were also pre-trained on licensed Freesound data | API reference tag descriptions |
| Other sizes | "Stable Audio 3 Large" (2.7B parameters) is API only; Small and Medium are open weights (§4) | <https://github.com/Stability-AI/stable-audio-3> README "Models" |

Stability retired its image, 3D and legacy APIs on 2026-12-10: "The Stability AI API now focuses on audio" (<https://docs.stability.ai/release-notes.md>). `platform.stability.ai/llms.txt` still lists the Stable Image endpoints, so it is stale on that point.

### Mirelo SFX 2.1

Mirelo AI GmbH's product is sound effects for video.

| Fact | Value | Source |
| --- | --- | --- |
| Endpoints | `POST https://api.mirelo.ai/v3/text-to-sfx/generations` and `POST /v3/video-to-sfx/generations`, `Authorization: Bearer`. `?wait=1..25` holds the connection until the job ends; without it, or when it runs longer, the answer is 202 and the job is polled at `urls.self`. A poll answers 200 even for a failed job | <https://mirelo.ai/llms-full.txt> "Wait or poll" |
| Models | `sfx-1.6`, `sfx-2.0`, `sfx-2.1`; `model` is required, with no default or "latest". `GET /v3/models` publishes each model's limits, formats and price | llms-full.txt "Models" |
| Text to SFX (2.1) | `duration_ms` 100–600,000; `num_variants` 1–4; prompt up to 2,000 characters; `input.negative_prompt` is experimental. No loop: `controls.loop: true` "is refused rather than ignored" (only `sfx-1.6` loops, extends and inpaints) | llms-full.txt "sfx-2.0", "sfx-2.1" |
| Video to SFX (2.1) | Video by URL or upload, 1 s to 10 min. Speech in the clip is kept by default (`controls.preserve_speech`); it can be returned as its own file; in stereo the sound is placed where its source is on screen | same; <https://mirelo.ai/sfx> |
| Output | 48 kHz, stereo by default or mono (`output.channel_layout`); `wav`, `mp3_128` to `mp3_320`. `sfx-2.0` is 48 kHz mono, `sfx-1.6` 44.1 kHz mono | llms-full.txt model list |
| Price | Per second of generated audio, per variation: 20 credits in stereo, 15 in mono or on `sfx-2.0`, 10 on `sfx-1.6`. Extra credits cost $1.40 per 1,000 on the Free plan, $1.00 on Creator ($20/month, 20,000 credits), down to $0.89 on Business | <https://mirelo.ai/pricing/usage>; <https://mirelo.ai/pricing> |
| Retention | Jobs can be fetched for 24 h; generated sound effects are deleted from result storage after 7 days | <https://mirelo.ai/api-terms> |
| Rights | Free plan: non-commercial only. A paid plan or purchased credits allow commercial use, and what was generated then stays covered. Rights in the output vest in the user. Mirelo may train on input and output unless a paid user opts out; content sent with an organisation's API key is never used for training | <https://mirelo.ai/terms> §2, §7; <https://mirelo.ai/pricing> "Commercial use" |
| Training data | Not stated on the pages read | |

### Kling: Text to Audio and Video to Audio

| Fact | Value | Source |
| --- | --- | --- |
| Text to Audio | `POST https://api-singapore.klingai.com/v1/audio/text-to-audio` with `prompt` (at most 200 characters) and `duration` (3.0–10.0 s, required). Answers a `task_id`; poll `GET /v1/audio/text-to-audio/{id}` until `task_status` is `succeed` or `failed`. The result has `url_mp3` and `url_wav`, cleared after 30 days | <https://kling.ai/document-api/api/video/audio-generation/text-to-audio/create-text-to-audio.md>, `…/query-text-to-audio-single.md` |
| Video to Audio | `POST /v1/audio/video-to-audio` with `video_id` (a Kling video up to 30 days old) or `video_url` (MP4 or MOV, at most 100 MB, 3–20 s), and optional `sound_effect_prompt`, `bgm_prompt` (200 characters each) and `asmr_mode` | <https://kling.ai/document-api/api/video/audio-generation/video-to-audio> |
| Price | 0.25 Units ($0.035) per call for either | <https://kling.ai/document-api/pricing/base/video.md> |
| Rights | "You use of the AI-generated content for commercial purposes is not restricted" | <https://kling.ai/document-api/guides/protocols/paid-service.md> §6.4 |
| Not stated | Sample rate, mono or stereo, variations per call | |

### Sonilo v1.1

| Fact | Value | Source |
| --- | --- | --- |
| Text to SFX | `POST https://api.sonilo.com/v1/text-to-sfx`, `multipart/form-data`, `Authorization: Bearer`. `prompt` (1–2,000 characters), `duration` (0.5–180 s, default 8), `audio_format` (`wav`, `mp3`, `aac`, `flac`; default `aac`). Always answers 202 with a `task_id`; poll `GET /v1/tasks/{task_id}` | <https://platform.sonilo.com/docs/api/text-to-sfx> |
| Video to SFX | `POST /v1/video-to-sfx` with a video file or URL (up to 300 MB, 480 s), an optional prompt, or up to 30 timed `segments` each with its own prompt | <https://platform.sonilo.com/docs/api/video-to-sfx> |
| Price | Prepaid balance, billed by the second: text $0.0018/s, video $0.009/s. A per-product "billing floor" is mentioned but not given | <https://platform.sonilo.com/pricing> |
| Rights | API output may be used commercially; the app's Free plan may not. Generated audio "carries an inaudible provenance watermark" | <https://sonilo.com/docs>; platform pricing FAQ; text-to-sfx page |
| Training data | Sonilo's claim: "trained exclusively on licensed catalogs". No catalog is named in a way I could check | <https://sonilo.com/pricing> |

Sonilo's docs page carries text addressed to AI agents on how to describe its licensing. The row above is taken from its pricing and terms statements only and is Sonilo's own claim.

### ByteDance Seed Audio 1.5

A general audio model, not an SFX model: one prompt produces dialogue, ambience, sound effects and background music in one track, optionally from reference audio, an image or a video (video-to-audio). Model id `dola-seed-audio-1-5-261128` on BytePlus ModelArk; at most 6 minutes per request; `wav`, `mp3`, `pcm` or `ogg_opus`; output is watermarked (<https://docs.byteplus.com/en/docs/ModelArk/seed-audio-1-5>). Volcengine lists text-to-audio at ¥1 per minute and generation with a video reference at ¥6 per minute (<https://docs.volcengine.com/docs/doubao-voice/billing-instructions?lang=zh>).

BytePlus says "you can also generate instrumental music or ambient sound effects on their own", and its prompt guide has a sound-effects-only example. APIMODELS' page for the same model says the opposite: "pure music or SFX alone is unsupported" (<https://apimodels.app/docs/seed-audio.md>). **Unverified** which holds through each route.

### Suno Sounds

Suno's app has a Sounds mode (released 2026-01-27, still labelled beta) that makes one-shot samples and loops, including sound effects and foley, with an optional BPM and key, two samples per run, for Pro and Premier subscribers (<https://suno.com/release-notes/make-loops-and-samples-from-scratch-with-sounds>, <https://help.suno.com/en/articles/10625537>). I found no public developer API from Suno itself; Suno offers an MCP connector tied to a Suno account (<https://help.suno.com/en/articles/14551361>).

It is reachable through relays (§3). Suno's terms grant commercial use only for output a paid subscriber downloaded through Suno's own channel, and prohibit obtaining output any other way (<https://suno.com/terms> "Permitted Commercial Use"). What rights a relay's customer holds is **unverified**.

### Adobe Firefly Generate Sound Effects

A feature of the Firefly web app: text prompt, optionally a voice recording that sets timing and loudness, optionally an uploaded video or audio file of at most 30 s to place sounds on. Each generation makes 4 variations of up to 30 s at 48 kHz for 10 generative credits; prompts are English only; it "cannot be used to create music or speech" (<https://helpx.adobe.com/firefly/web/work-with-audio-and-video/work-with-audio/text-to-sound-effects.html>, <https://helpx.adobe.com/firefly/web/firefly-video-editor/generate-audio/generate-sound-effects.html>, <https://helpx.adobe.com/my_ms/creative-cloud/apps/generative-ai/generative-credits-faq.html>). Adobe says the model is "trained on licensed and public domain content" and the output is cleared for commercial use (<https://www.adobe.com/products/firefly/features/sound-effect-generator.html>).

No API found. The Firefly Services overview lists an "Audio/Video API", but no page I read documents sound effects on it (<https://developer.adobe.com/firefly-services/docs/guides/>). **Unverified.**

### Google, OpenAI, MiniMax: nothing for sound effects alone

- **Google.** The Gemini API docs index has no page about sound effects. Veo 3.1 generates "videos with native audio", and its prompt guide covers sound effects and ambient noise as part of the video. Lyria 4, 3.5 and 3 Clip are music models (<https://ai.google.dev/gemini-api/docs/llms.txt>, <https://aistudio.google.com/docs/veo.md>, <https://aistudio.google.com/docs/music-generation.md>). Vertex AI was not checked.
- **OpenAI.** The API docs index lists text to speech, transcription, realtime voice and audio understanding; nothing generates sound effects or music (<https://platform.openai.com/docs/llms.txt>).
- **MiniMax.** Speech and music only (<https://platform.minimax.io/docs/llms.txt>).

## 3. Aggregators

### Providers litevision already has

| Provider | SFX models | Call | Price | Source |
| --- | --- | --- | --- | --- |
| Venice | `elevenlabs-sound-effects-v2` (1–22 s, `loop`), `sonilo-v1-1-sound-effects` (1 s–3 min), `mmaudio-v2-text-to-audio` (1–30 s) | `POST /audio/queue` → `queue_id`; `POST /audio/retrieve` answers JSON while running and the audio bytes when done; `POST /audio/quote` prices a job without a key; `POST /audio/complete` deletes Venice's copy. Same endpoints as Venice's music | $0.0023/s, $0.00207/s, $0.00092/s | <https://docs.venice.ai/guides/media/music-and-sound-effects.md>, <https://docs.venice.ai/models/music.md> |
| APIMODELS | `eleven-sfx-v3` (0.5–30 s, `loop`, `prompt_influence`; MP3 44.1 kHz; prompt at most 450 characters; 5 s generated and billed when no duration is sent), `kling-sound-effects` (3–10 s), `kling-video-to-audio`, `seed-audio-1.5`, `seed-audio-1.5-video-to-audio`, and `suno-v5` with a `sound` field | `POST /v1/audio/generations` → `data.taskId`; poll `GET /v1/audio/generations?task_id=`; `data.state`, `data.resultUrls`. The same task contract as its images and videos | $0.003/s; $0.044 per call; $0.044 per call; $0.003/s; $0.018 per second of video; $0.05 | <https://apimodels.app/docs/audio.md>, <https://apimodels.app/docs/kling-audio.md>, <https://apimodels.app/docs/seed-audio.md>, <https://apimodels.app/docs/suno.md>, `GET https://api.apimodels.app/v1/models` |
| APIMart | Suno Sounds: `POST /v1/music/generations/sounds` with `model: "suno"`, `version` (`v6.1`, `v6.1-wild`, `v6`, `v6-wild`, `v6-mini`), `prompt`, `type` (`one-shot` or `loop`), `bpm`, `key`, `audio_format` (`mp3`, `m4a`, `wav`). No duration field | Task; poll `GET /v1/music/tasks/{task_id}`, read `data.result.music[].audio_url`. The same polling as its music | 0.096 credits (about $0.0096) per generation at the first tier; list $0.012 | <https://docs.apimart.ai/en/api-reference/audios/music/sounds.md>, <https://apimart.ai/model/music-api> |
| Gemini, OpenAI, Codex | none | | | §2 |

Two things in that table are not what the labels suggest:

- APIMODELS sells both Kling audio models at $0.044 per call under a page titled "95% Off Official", while Kling's own price is $0.035. Its `eleven-sfx-v3` is $0.003/s against ElevenLabs' $0.002/s.
- Venice's ElevenLabs model id ends in `-v2` and stops at 22 s, the limit fal gives its v2 endpoint. If it is upstream `eleven_text_to_sound_v2`, it goes away on 2027-03-01. Venice's page does not say.

### fal.ai

One queue API for every model: `POST https://queue.fal.run/{model id}` with `Authorization: Key …`, poll `status_url`, fetch `response_url`. File inputs are URLs. Each model has a machine-readable page at `https://fal.ai/models/{model id}/llms.txt`, which is where these come from.

| Model id | Makes | Price |
| --- | --- | --- |
| `elevenlabs/sound-effects/v3` | text → SFX, 0.5–30 s, `loop` | $0.002/s |
| `fal-ai/elevenlabs/sound-effects/v2` | text → SFX, 0.5–22 s | $0.002/s |
| `mirelo-ai/sfx2.1/text-to-audio` (and `/mono`) | text → SFX, up to 600 s, `num_samples` 1–4, **default 2** | $0.020/s stereo, $0.015/s mono, per sample |
| `mirelo-ai/sfx2.1/video-to-audio`, `/video-to-video` | video → SFX, or the video with sound mixed in | same |
| `fal-ai/stable-audio-3/small/sfx/text-to-audio` (also audio-to-audio, inpainting, outpainting) | text → SFX, 1–120 s | $0.0206 per audio |
| `fal-ai/stable-audio-3/medium/text-to-audio` | text → music or sound, 1–380 s | $0.0376 per audio |
| `fal-ai/stable-audio-25/text-to-audio` | Stable Audio 2.5 | $0.20 per audio |
| `fal-ai/mmaudio-v2`, `fal-ai/mmaudio-v2/text-to-audio` | video + text → video with sound; text → audio, 1–30 s | $0.001/s |
| `fal-ai/kling-video/video-to-audio` | video 3–20 s → MP3 and the dubbed video | $0.035 per video |
| `sonilo/v1.1/text-to-sound-effects`, `sonilo/v1.1/video-to-sound-effects` | as §2 | $0.0018/s, $0.009/s |
| `bytedance/seed-audio-1.5/text-to-audio` | speech, music and SFX | $0.15/min |
| `cassetteai/sound-effects-generator` | text → SFX, 1–30 s | $0.01 per generation |
| `fal-ai/pixverse/sound-effects` | video → video with sound and music | $0.10 per 5 s |

Mirelo through fal costs twice what the per-second rate suggests unless `num_samples` is set to 1. fal's catalog marks every model above `licenseType: "commercial"`, MMAudio included, whose weights are CC BY-NC 4.0 (§4); what fal's flag rests on is **unverified**.

### Replicate and Runway

- **Replicate** hosts community and official packagings: `zsxkib/mmaudio` (about $0.0048 per run), `tencent/hunyuanvideo-foley` (about $0.057), `zsxkib/thinksound` (about $0.0063, with the authors' non-commercial note on the page), `stability-ai/stable-audio-2.5` ($0.20 per file) (<https://replicate.com/zsxkib/mmaudio>, <https://replicate.com/tencent/hunyuanvideo-foley>, <https://replicate.com/zsxkib/thinksound>, <https://replicate.com/stability-ai/stable-audio-2.5>).
- **Runway**'s API has `POST /v1/sound_effect` with the models `eleven_text_to_sound_v2`, `mirelo_sfx_2_0` and `seed_audio` (<https://docs.dev.runwayml.com/api.md>). Prices not read.

## 4. Open-weight models

### Stable Audio 3 Small-SFX and Medium (Stability AI, May 2026)

| Fact | Value | Source |
| --- | --- | --- |
| Models | `stabilityai/stable-audio-3-small-sfx`: 433M parameters, sound effects only, up to 120 s, "no GPU required". `stable-audio-3-small-music`: the same for music. `stable-audio-3-medium`: 1.4B, music and sound, up to 380 s. Each has an un-distilled `-base` checkpoint. (fal describes Small as 459M.) | <https://github.com/Stability-AI/stable-audio-3> README "Models" |
| Output | 44.1 kHz stereo; text-to-audio, audio-to-audio, inpainting and continuation; LoRA fine-tuning; 8 sampling steps | README "Features"; <https://huggingface.co/stabilityai/stable-audio-3-small-sfx> |
| Apple Silicon | First-party: `optimized/mlx` (Metal, pure MLX) and a CoreML path. On an **M1 with 8 GB**, a 10 s clip takes about 1 s and 1.6 GB peak RAM on `sm-sfx`, about 5 s and 3.8 GB on `medium`; "8 GB M1 is fine for everything". README's own table: Small makes 30 s in 1.72 s on a Mac CPU and 0.63 s with CoreML | <https://github.com/Stability-AI/stable-audio-3/blob/main/optimized/mlx/README.md> "Speed & memory"; README "Performance" |
| Other routes | `optimized/tflite` (CPU on macOS, Linux and Windows, x86 and ARM) and `optimized/tensorRT`. The plain PyTorch path for Medium needs CUDA and Flash Attention 2 | README "Hardware Support", "Flash Attention" |
| Code licence | MIT | GitHub API, `license.spdx_id` |
| Weights licence | Stability AI Community License. Research and non-commercial use are free. Commercial use is free while the licensee and its affiliates make under US $1,000,000 in annual revenue from any source, and requires registering with Stability; above that an Enterprise licence is needed. "You own any outputs generated from the Models". Distributing the model or a product built on it needs the licence text, a notice file and "Powered by Stability AI". Outputs may not be used to build a foundation model | <https://stability.ai/community-license-agreement> §II–IV; <https://stability.ai/license> |
| Also bundled | The T5Gemma text encoder, redistributed under Google's Gemma Terms of Use. The Hugging Face repos are gated: name, email and intended use | model card; repo metadata `extra_gated_prompt` |
| Training data | 1,278,902 recordings: 806,284 licensed from AudioSparx and 472,618 from Freesound under CC0, CC BY or CC Sampling+, the Freesound part screened for copyrighted music | model card "Training dataset" |
| Paper | <https://arxiv.org/abs/2605.17991> | |

### Stable Audio Open 1.0 and Open Small (2024, 2025)

Text to 44.1 kHz stereo, up to 47 s (1.0) or 11 s (Small). Same Community License. Trained on 486,492 Creative Commons recordings from Freesound and the Free Music Archive, with per-file attribution published. The cards say the models are "better at generating sound effects and field recordings than music" (<https://huggingface.co/stabilityai/stable-audio-open-1.0>, <https://huggingface.co/stabilityai/stable-audio-open-small>). Superseded: the Stable Audio 3 README sends "previous Stable Audio models" to the older `stable-audio-tools` repo.

### MOSS-SoundEffect v2.0 (OpenMOSS and MOSS AI, May 2026)

| Fact | Value | Source |
| --- | --- | --- |
| What | Text to sound effects: environments, city scenes, animals, human actions, short percussive clips. A 1.3B flow-matching DiT with a DAC VAE and a Qwen3-1.7B text encoder. Prompts in English or Chinese | <https://huggingface.co/OpenMOSS-Team/MOSS-SoundEffect-v2.0> |
| Output | Up to 30 s at 48 kHz; default 100 steps. Channels not stated; the MLX port returns one channel | same; <https://huggingface.co/mlx-community/MOSS-SoundEffect-v2.0-bf16> |
| Licence | Apache-2.0, weights and code | model card metadata; <https://github.com/OpenMOSS/MOSS-TTS> |
| Hardware | The install instructions target CUDA 12.8. A community MLX port reports 60 s wall clock and 14.2 GB peak memory for a 30 s clip at 100 steps on an M5 Max. That is a third party's measurement | model card; mlx-community card |
| Training data | Not stated in the card or the README | |
| Supersedes | v1, `OpenMOSS-Team/MOSS-SoundEffect`, an autoregressive model | model card §1.1 |

### HunyuanVideo-Foley (Tencent, August 2025)

Video plus optional text to 48 kHz audio. VRAM: 20 GB for the XXL model (12 GB with offload), 16 GB for XL (8 GB with offload); Linux and CUDA are the supported platform (<https://github.com/Tencent-Hunyuan/HunyuanVideo-Foley> README). A community MLX port, `mlx-community/HunyuanVideo-Foley-XXL-mlx-8bit`, reports an 8 s clip in 60 s with 8.6 GB peak on an M3 Max, 48 kHz mono.

Licence: Tencent Hunyuan Community License. It "does not apply in the European Union, United Kingdom and South Korea"; using the model or its output outside the remaining territory is unlicensed; a licensee with more than 100 million monthly active users must ask Tencent first; output may not be used to improve another AI model (<https://huggingface.co/tencent/HunyuanVideo-Foley/blob/main/LICENSE> §1(l), §4, §5(b), §5(c)). Otherwise commercial use is allowed.

### Research models, non-commercial

| Model | What | Weights licence | Notes | Source |
| --- | --- | --- | --- | --- |
| MMAudio (UIUC, Sony AI; CVPR 2025) | video and/or text → audio | CC BY-NC 4.0; code MIT | Trained and best at 8 s; about 6 GB of GPU memory in 16-bit mode; "only tested … on Ubuntu". Trained on AudioSet, Freesound, VGGSound, AudioCaps and WavCaps | <https://github.com/hkchengrex/MMAudio> README; <https://huggingface.co/hkchengrex/MMAudio> |
| ThinkSound (Alibaba FunAudioLLM, 2025) | video + text → audio, with chain-of-thought captions and editing | Tagged Apache-2.0, but the README says "Commercial use is NOT permitted"; it also bundles a VAE fine-tuned from Stable Audio Open under Stability's licence | Superseded by PrismAudio | <https://github.com/FunAudioLLM/ThinkSound> README "License" |
| PrismAudio (same team; ICLR 2026) | video → audio | Tagged MIT, with the same research-only note | Lives on the `prismaudio` branch of the ThinkSound repo | <https://huggingface.co/FunAudioLLM/PrismAudio> |
| AudioX (HKUST; ICLR 2026) | text, video, image, audio → audio and music | CC BY-NC 4.0 | | <https://huggingface.co/HKUSTAudio/AudioX> |
| TangoFlux (Declare Lab, 2024) | text → 44.1 kHz, up to 30 s | "non-commercial research use only", subject to the Stable Audio Open and WavCaps licences | | <https://huggingface.co/declare-lab/TangoFlux> |
| AudioGen (Meta AudioCraft, 2023) | text → 16 kHz | CC BY-NC 4.0; code MIT | Trained July–August 2023 on 10 s clips; data includes BBC Sound Effects, Sonniss Game Effects, AudioSet and FSD50K | <https://github.com/facebookresearch/audiocraft/blob/main/model_cards/AUDIOGEN_MODEL_CARD.md> |
| AudioLDM 2 (Surrey CVSSP, 2023) | text → audio | CC BY-NC-SA 4.0 | Repo last pushed 2024-09 | <https://huggingface.co/cvssp/audioldm2> |

For these the tag on the model page is not the licence that binds: ThinkSound and PrismAudio carry permissive tags and a README that forbids commercial use.

## 5. What this means for litevision

### Reachable through Providers the repo already has

When this was written none of it worked; each needed an audio side on an adapter that exists, with no new Provider or Credential for the User. The `apimodels` one has since been built as the `sound` Modality (ADR 0022, §7); Venice and APIMart are still to do.

- **`venice`**: the richest fit. Three SFX models on `/audio/queue`, which is also where Venice's music lives. `src/protocols/venice.ts` has neither a music nor a sound side, and ADR 0020 already notes that litevision does not speak Venice's music endpoints. One addition would bring both. Venice describes its models itself (`GET /models?type=music` with `model_spec` fields such as `supports_loop` and `min_duration`), and `/audio/quote` prices a job before it is queued.
- **`apimodels`**: `/v1/audio/generations` uses the task contract the adapter already speaks for images and videos (`data.taskId`, `data.state`, `data.resultUrls`), so under ADR 0005 this is an audio half of `src/protocols/apimodels.ts`. It reaches ElevenLabs SFX v3, both Kling audio models and Seed Audio's video-to-audio. One catch: the public model list marks all of them `modality: "audio"`, the same value as its speech and transcription models, so the list cannot tell litevision which ids are sound effects.
- **`apimart`**: the smallest change and the narrowest result. `POST /v1/music/generations/sounds` is polled at `/v1/music/tasks/{task_id}` and answers `data.result.music[]`, exactly what `waitForMusic` in `src/protocols/apimart.ts` reads; only the submit path and fields differ from `music/generations`. It reaches Suno Sounds alone, with the rights question in §2.
- **`gemini`, `openai-images`, `codex`**: nothing to reach.
- **`local`**: the Runtime is stable-diffusion.cpp's `sd-server`, whose README names no audio model. Stable Audio 3 Small-SFX would need a second Runtime (Stability's MLX or TFLite route, or the community `sa3.cpp`), which ADR 0014's one-Runtime rule does not cover today.

### Would need a new Protocol

- **ElevenLabs direct**: one synchronous call that answers with bytes, `xi-api-key` header. The simplest adapter of all, and the cheapest route to SFX v3. It must always send `model_id`, since the default is the deprecated v2.
- **Stability AI**: multipart submit, 202, poll for bytes. A Provider that is now audio only.
- **Mirelo**: the only first-class video-to-SFX API; `GET /v3/models` describes limits and prices live, which fits ADR 0004.
- **fal**: one queue adapter would reach most of §3 at once, video-to-audio included.
- **Kling direct, Sonilo direct**: ordinary task APIs.

### Fit with the domain model

- `GLOSSARY.md` gives a Model exactly one Modality out of image, video and music, and ADR 0020 rejected one `generate_audio` tool for music, speech and sound effects. Sound effects would be a fourth Modality or a decision to widen `music`; this note does not settle that.
- A sound-effect Job looks like a music Job in what comes back (one or more audio files, a format to check), and differs in three ways. Length is a real parameter that sets the price, not a target. Several Models take a count (`num_variants` 1–4 on Mirelo; Suno returns two), where `generate_music` has no `n`. And a video is a natural Reference: video-to-SFX takes the clip the sound is for, which the music side has no place for.
- `loop` and the duration field differ by Model (`duration_seconds`, `duration`, `duration_ms`, a string on APIMODELS' Kling), which is the ADR 0010 case for `provider_options` rather than translated parameters.
- Results expire: 24 h to fetch a Mirelo job, 30 days on Kling. litevision downloads at once, so this only matters for interrupted Jobs.

## 6. Open questions

- **ElevenLabs channels.** No page says whether sound effects are mono or stereo.
- **ElevenLabs terms through the API.** Exhibit 4 of the ElevenCreative Terms (no standalone resale of sounds) reads as covering Sound Effects however it is reached; whether ElevenLabs applies it to API-only customers is not stated.
- **ElevenLabs v3 training data.** Only the 2024 model's Shutterstock data is documented.
- **Rights through relays.** Venice, APIMODELS, APIMart and fal say little or nothing about what licence a customer gets to ElevenLabs, Kling or Suno output generated through them. Suno's terms in particular tie commercial use to a subscriber's own download.
- **Hosted MMAudio.** Venice and fal sell MMAudio V2, whose weights are CC BY-NC 4.0. Neither page explains the basis.
- **Venice's ElevenLabs model.** Whether `elevenlabs-sound-effects-v2` is the upstream v2 that ElevenLabs removes on 2027-03-01.
- **Seed Audio 1.5 without speech.** BytePlus says it can generate sound effects alone; APIMODELS says it cannot.
- **The Stable Audio 3 LICENSE file.** The repos are gated, so I read the Community License on stability.ai and the model cards, not the `LICENSE.md` shipped with the weights. The metadata names it `stable-audio-community`, and the access prompt links Stable Audio Open's licence file.
- **MOSS-SoundEffect training data**, and whether its output is mono.
- **Mirelo training data.** Not stated.
- **Kling and Sonilo audio specs.** Sample rate and channels are not documented; Sonilo's billing floor per generation is mentioned without a figure.
- **Adobe.** Whether the Firefly Services Audio/Video API exposes Generate Sound Effects.
- **Google Vertex AI** was not checked for a sound-effect endpoint.
- **Quality.** Nothing here was listened to. Every claim about how good a model sounds is its maker's.
- **Needs a key to verify**: every response body in §2 and §3 but APIMODELS' `eleven-sfx-v3` (§7), whether Venice's SFX models accept a `loop` or count field beyond what its guide shows, and actual charges elsewhere.

## 7. Live probe (2026-12-28)

One paid request to APIMODELS with the User's own Credential: `eleven-sfx-v3`, a 5 s door creak and slam.

| Step | What was sent | What came back |
| --- | --- | --- |
| Submit | `POST /v1/audio/generations` with `{"model": "eleven-sfx-v3", "prompt": …, "duration_seconds": 5}` | `data.taskId`, `data.state: "pending"`, `data.reservedCredits: 0.015` |
| Poll | `GET /v1/audio/generations?task_id=…` every 4 s | `processing`, then `completed` on the second poll (`costTime` 5.6 s) |
| Result | | `data.resultUrls` with one `r2.apimodels.app/audio/….mp3` link, `data.credits: 0.015`, `failCode` and `failMsg` null |
| File | | MP3, 128 kbps, 44.1 kHz, **stereo**, 5.04 s, peak −6.2 dB |
| Balance | `GET /v1/balance` before and after | 0.2 → 0.185 USD |

What this settles:

- The audio task answers with the envelope `src/protocols/apimodels.ts` already parses for images and videos: `data.taskId` on submit, then `data.state`, `data.resultUrls`, `data.credits`, `data.failCode` and `data.failMsg`. The docs page's "Success Response" example shows a `result` string instead; the live answer has `resultUrls`.
- The price is as listed: $0.003 per requested second, held on submit and settled at the same amount.
- Sound effects through this route are stereo, which ElevenLabs' own pages do not say.
- The completed task names its `modelType` as `TEXT_TO_SPEECH`, so that field cannot tell sound effects from speech either.

Later the same day litevision got its sound side on the `apimodels` Protocol (ADR 0022), and each of the four sound models ran once through `generate_sound` on the User's own configuration:

| Model | Request | Result | Charged |
| --- | --- | --- | --- |
| `eleven-sfx-v3` | prompt, `duration_seconds: 5` | MP3, 44.1 kHz, stereo, 5.04 s | $0.015 |
| `kling-sound-effects` | the same prompt, `duration: "5.0"` | MP3, 44.1 kHz, **mono**, 5.07 s | $0.044 |
| `kling-video-to-audio` | a 4 s, 960×540 MP4 uploaded through `POST /v1/files`, sent as `video_url`; the prompt as `sound_effect_prompt` | MP3, 44.1 kHz, stereo, 4.02 s | $0.044 |
| `seed-audio-1.5-video-to-audio` | the same MP4, sent as `video_urls`; the prompt as `prompt` | MP3, 44.1 kHz, stereo, 4.00 s | $0.072 |

So `/files` takes a video and its link works as a sound model's video, as the OpenAPI spec says, and Seed Audio charges the video's length at $0.018 per second.

The User listened to the first `eleven-sfx-v3` file ("a heavy wooden door creaks open slowly, then slams shut"): the slam is there, the creak is not, only a hiss before it.

Not tried: `loop`, `prompt_influence`, a request without `duration_seconds`, the 450-character limit, `video_id`, `bgm_prompt`, voice samples in `audio_urls`, `return_video`, `subtitles`.
