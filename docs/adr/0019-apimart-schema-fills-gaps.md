# On APIMart, the Parameter Guide wins and APIMart's schema only fills its gaps

ADR 0004 and ADR 0010 have the Provider's own description of a Model win over the built-in Parameter Guide, and name APIMart's `GET /v1/models/{model}/schema` as one such description. A live probe of all 60 of APIMart's image models in December 2026 showed that answer is mostly not about the Model. 47 of them get one identical generic schema: `size` and `quality` as bare strings, no `resolution`, no prices, and fields such as `video_urls` and `mask_url` that most of them ignore. Midjourney's even names `/v1/images/generations`, where APIMart serves it on `/v1/midjourney/generations`. The other 13 get a schema of their own, rich for Kling v4, MiniMax H3, HunyuanImage, Muse and Grok Imagine, which litevision has no Parameter Guide for, and thinner than the guide for Seedream 5.0 and Midjourney, which it has. litevision had never read any of it, because it parsed an older documented shape (`parameters.input_schema`); the live answer has `input_schema` at the top level.

On APIMart, the Parameter Guide therefore wins wherever it covers the model id, and litevision does not ask APIMart for a schema at all. For a model id the guide does not cover, `list_models` and a rejected option show APIMart's schema, generic or not, since it still names the fields APIMart takes. Venice's description still wins over the built-in guide, as in ADR 0010.

## Considered Options

- **Let the schema win unless it is APIMart's generic one**: rejected because telling the generic schema apart means matching its shape, which breaks when APIMart edits it, and because the model-specific ones litevision has a guide for are thinner than the guide.
- **Stop asking APIMart for a schema**: rejected because Models litevision has no guide for would get only a docs link, where APIMart describes several of them in detail.
- **Show both, side by side**: rejected because the generic schema would sit beside every guide and contradict it, for instance by leaving out `resolution`.

## Consequences

A model-specific schema APIMart adds later for a model id the guide covers stays unseen until someone updates the guide, which ages as ADR 0010 already accepts. A guide-less Model may show the generic schema, which lists fields it ignores; the docs link beside it is the better source for those.
