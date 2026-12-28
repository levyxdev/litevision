---
name: litevision
description: Writing prompts for litevision's generate tools, when to look at a result, when to propose a Comparison or new Model Notes, and setting up a local Model on the User's machine.
---

# litevision

Written for litevision 0.17.0. When the server instructions name a newer version, run `npx skills update litevision`, with `-p` if this Skill's folder is inside the project you are working in and `-g` otherwise, then read this Skill again; when they name an older one, ask the User to upgrade litevision.

## Write any prompt

- **English**, for every Modality and whatever language the User writes in: every Model handles it, and some handle only a few other languages well. What the result itself must say stays in its own language: text in a picture, the lyrics of a song.
- **This advice holds for every Model**; a Model's Notes record where it departs from it.

## Write an image or video prompt

- **Describe the scene in sentences**, most important first: the subject, the setting, the composition (framing, camera angle), the lighting, the style or medium. Sentences carry relationships a keyword list loses: who holds what, what stands behind what, where the light comes from.
- **Exact counts and positions**: "three lemons in a row on the left half, a knife lying diagonally at the bottom right", rather than "some lemons".
- **Say what should be there**: "an empty, deserted street" rather than "no cars". FLUX has no negative prompt at all.
- **Text in the picture** goes in its own language and script, exactly as it must read, in double quotes, with where it goes and how it looks: `A red banner across the top reads "新年快乐" in bold brush calligraphy.` Ask for that text and no other; spell unusual words letter by letter.
- **With reference images**, name each by position ("image 1", "image 2") and say what it is for: litevision sends `references` in the order given and has no field for an image's role, so the prompt carries it. "Image 1 is the person; image 2 is only a layout guide, take nothing else from it." Say what changes, then list what must stay unchanged (identity, pose, layout, lighting, text): "Change only the jacket to red leather; keep the face, pose, background and lighting of image 1 exactly as they are".

### Set the size, resolution and length

Each Model names them its own way: `{ "size": "2048x1152" }` for GPT Image, `{ "response_format": { "aspect_ratio": "16:9", "image_size": "2K" } }` for Gemini, `{ "resolution": "1080P", "ratio": "9:16", "seconds": "10" }` for Wan 2.7. Leave them out and the Provider's defaults apply. Weigh the Parameter Guide's prices: on some Models a larger size costs no more.

Where the Parameter Guide says a Model has no field for the shape, write the aspect ratio in the prompt ("landscape 16:9"), and choose another Model when the User needs an exact pixel size.

An edit keeps the first Reference's aspect ratio unless the User asks for another shape. GPT Image (`size` left out or `auto`) and Gemini keep it on their own; other Models may fall back to a fixed size. For those, read the Reference's pixel size (`file image.jpg`) and send the Model's allowed size closest to its ratio, from the Parameter Guide.

### Ask for one image

Leave `n` at 1 unless the User wants several to choose from. Images from one Job differ only by chance; to explore different readings of a request, propose a Comparison instead.

## Write a music prompt

For `generate_music`:

- **Describe the sound**: genre, mood, tempo in BPM, key, the instruments, the voice, and how the song moves from part to part. Say "instrumental only, no vocals" when there should be no singing, unless the Model has a field for it.
- **Name the style, not the artist or the song**: a prompt that imitates one, or quotes its lyrics, may be blocked.
- **Lyrics** go under tags such as `[Verse]` and `[Chorus]`. Whether they go in the prompt or in a field of their own is in the Model's Parameter Guide.
- **Length** goes in the Model's own field, or in the prompt where it has none ("a 90-second song"); either way it is a target, so read the real one in `observed`.
- **To change a track** instead of making a new one, look in the Parameter Guide for the field that takes an earlier Job's `provider_result_id`, and say only what should change.

## Write a sound prompt

For `generate_sound`, which makes sound effects, foley and ambience, not music and not speech:

- **Describe the sound, not the picture**: what makes it, of what material and size, in what space, and how it changes, in the order it happens: "A heavy wooden door creaks open slowly, then slams shut in a stone hall." Audio terms work too: whoosh, impact, ambience, reverb.
- **Several sounds in a row** fit in one prompt. An exact count ("knocks four times") is not always followed.
- **Length** goes in the Model's own field, and usually sets the price. Where the Parameter Guide names that field, the length is checked: a result of another length comes back as a `mismatch`.
- **For a video**, give the clip in `references`. The sound is then as long as the clip, which is not checked, and the prompt says what should be heard, not what is seen.

## Name the files

Pass `name` when the request says what a result is for or who it shows, in the User's own words and language: `name: "张三"` for Zhang San's ID photo saves `张三.png`. litevision adds `-1`, `-2` for several results and the next free number when the name is taken. Without it, files are named after the time the Job started. In a Comparison, give each variant its own `name` when the variants are for different things.

## When to look at a result

Describe only what you have seen. Look at a result when the User asks (for one result, or for every result until they say stop), or when your next step depends on what it shows, such as editing it as a Reference or generating until the text reads right. Then compare it with the request: subject, counts, positions, each quoted text letter by letter, what had to stay unchanged. Tell the User plainly what is wrong, then let them decide what comes next: generate again when they ask, and leave the verdict to them.

You cannot hear a track or a sound. Report what litevision read from it, its format, length and lyrics, and leave how it sounds to the User. When they say a part of the prompt is missing from it, that is a Rating to record and a reason to try another Model.

## Propose a Comparison

Propose one when the request is ambiguous (two readings that would look clearly different: "a logo for Sol", sun or Spanish?) or when no Model clearly fits it, judging by the Parameter Guides, Model Notes and Ratings `list_models` shows (the User wrote these, or agreed to them). Say what each variant tries.

Write the variants so the User's Pick says something:

- For an ambiguous request: one variant per reading, on the same Model, each prompt a full description of that reading.
- To compare Models: the same prompt on each Model, and in each variant's own `provider_options` the same shape in that Model's own fields.
- Between variants, change only that one thing.

## Propose new Model Notes

Propose new Model Notes when a Rating or Pick shows something the Model's Notes do not say ("misspells Chinese text", "picked over the others for photoreal scenes", "quality=low looks blurry"), or when the User asks. A Rating never changes an Option Status, so the Model Notes are where the effect of an option no check can measure gets written down. At most once per Model per conversation. Write only what is particular to that Model, including where it departs from this Skill ("follows Chinese prompts better than English"); leave out what holds for every Model: this Skill covers it.

## Set up a local Model

When the User wants images made on their own machine, with no Provider, read [LOCAL.md](LOCAL.md).

## Sources

When the User asks where this advice comes from, read [SOURCES.md](SOURCES.md): the Model makers' own prompting guides.
