# Music is a third Modality, with its own tool and as many tracks as the Provider makes

Gemini (Lyria) and APIMart (Flow Music, AI Music) generate music on the accounts a User already has. litevision takes music in as ADR 0005 took in video: a Modality of its own, `generate_music`, a default music Model, and a music side on the Protocols that have one. As ADR 0010 has it, everything but the prompt, the References and the response type is the Model's own field in `provider_options`, passed through untouched.

Three things differ from images and video.

- **The number of tracks is the Provider's to decide.** One request may make one track or several, and no field says how many. `generate_music` has no `n`, a Job saves every track that comes back, and a shortfall means only that a track could not be downloaded.
- **Only the file format is checked.** Music has no shape or size, and every Model documents its length as a target rather than a promise, so a length that differs is reported in `observed` and is no mismatch, and changes no Option Status.
- **A Job has words beside its files.** The lyrics the Provider writes and, on Gemini, the id that lets a later request edit the track (`previous_interaction_id`) come back with the paths and are kept in the Job history, since the files hold neither.

A Reference of a music Job may be a sound or an image, read from disk and recognised by its content like any other.

## Considered Options

- **One `generate_audio` for music, speech and sound effects**: rejected because speech is a different request (a text to read, a voice), and litevision has no use for it yet. `music` leaves room for a `speech` Modality later.
- **Translated `lyrics`, `duration` and `instrumental` parameters**: rejected as in ADR 0010. Lyria reads all three from the prompt, Flow Music has a `lyrics` field, and AI Music sings the prompt itself when `custom` is true.
- **Uploading reference sounds for APIMart**: left out. `/music/generations` takes none; covers and extensions are separate endpoints with requests of their own.

## Consequences

Gemini answers a music request in one long call, so a Job whose session ends first is lost, as with Gemini's images; APIMart's are tasks that `get_job` picks up again. Venice and APIMODELS make music too, but litevision does not speak those endpoints yet.
