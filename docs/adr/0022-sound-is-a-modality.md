# Sound is a fourth Modality, with a video among its References and a checked length

Sound-effect models are their own kind now (`docs/research/sound-effects-models.md`), and APIMODELS sells several on the account a User already has. litevision takes them in as ADR 0020 took in music: a Modality of its own, `sound`, with `generate_sound`, a default sound Model, and a sound side on the Protocols that have one. Sound is what is neither music nor speech: sound effects, foley and ambience. As ADR 0010 has it, everything but the prompt and the References is the Model's own field in `provider_options`.

A sound Job is saved like a music Job: as many files as the Provider makes, and no `n`. Two things differ.

- **The length is checked.** A music Model takes a length as a target; a sound Model takes it as a parameter and bills by it. Where the Model's Parameter Guide names the field, the saved file's length is checked against it like a video's, and the field gets an Option Status.
- **A video is a Reference.** Several Models make the sound for a clip. The video goes in `references` beside audio files and images, and the adapter sends each in the field its Model reads it from.

One refusal comes before the request, where ADR 0010 has none. A Reference of a kind the Model has no field for is refused before anything is uploaded, and so is a second video where the field holds one link. ADR 0010 leaves counts and sizes to the Provider because litevision can send the request and the Provider's answer says what to fix. Here there is no request to send: the file has no field to go in, and uploading it would hand the User's file to the Provider to no purpose. How many links a list takes is still the Provider's to say, and a model id the adapter has no entry for is sent every kind.

## Considered Options

- **Sound effects through `generate_music`**: rejected. A music Job has lyrics, no checked length and no video Reference; a default music Model would then be a song Model or a door-slam Model, and `list_models` could not tell an Agent which.
- **One `generate_audio`**: rejected in ADR 0020, and for the same reason: each kind is a different request.
- **Translated `duration` and `loop` parameters**: rejected as in ADR 0010. The length is `duration_seconds` on ElevenLabs, a string `duration` on Kling and the video's own on the Models that follow one.
- **Taking the Modality from APIMODELS' model list**: not possible. It marks every sound, speech and transcription model `audio`, so the adapter names the sound models it knows, as APIMart's does for music.

## Consequences

Only the `apimodels` Protocol has a sound side so far. Venice and APIMart sell sound-effect models too, on endpoints litevision does not speak yet.

The adapter names four of APIMODELS' six routes to a sound effect. The two it leaves out:

- **`seed-audio-1.5`** makes dialogue with music and sound around it, and APIMODELS' docs say sound effects alone are unsupported. It is not a sound Model: it waits for a `speech` Modality. Its sibling `seed-audio-1.5-video-to-audio` is one, because the sound for a clip is what it is for, though it also speaks a line quoted in the prompt.
- **`suno-v5`** is a music model that makes a sound effect when the request carries a `sound` field in place of a prompt. A Model has one Modality, and the `apimodels` Protocol has no music side, so it waits for that.

A User can still add either id as a sound Model by hand. It then has no Parameter Guide, and neither has been tried.
