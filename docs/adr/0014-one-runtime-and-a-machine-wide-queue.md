# One Runtime per machine, and a machine-wide queue for local Jobs

A local GPU holds one Model at a time, and sd-server loads the Model each Job names when that Job starts. Each Agent session runs its own litevision process, so if every process started its own Runtime, two Models would fill the GPU, and two processes sharing one Runtime would make it reload a Model whenever their Jobs alternated between Models. litevision therefore runs one Runtime per machine and queues local Jobs across every process on it.

- The first local Job starts the Runtime litevision installed, on `127.0.0.1` and a free port, and records it in `~/.litevision/runtime.json`. Other processes use it from there. The process that started it stops it when it exits; a Job another process had running then fails, and the next Job starts a new Runtime. A Runtime whose process outlived its litevision is adopted by the next one to use it. The `local` Provider therefore has no base URL, and an `sd-server` the User runs themselves is not used.
- Each local Job puts a file in `~/.litevision/queue/` and runs only once it holds the turn, which it keeps until the Job ends. The turn goes to the oldest Job on the Model the Runtime last ran, else to the oldest Job, so Jobs on one Model run together. Files left by a process that died are removed by whoever finds them.
- Removing a Job's queue file cancels it, so `cancel_job` works from any session: a waiting Job never starts, and a running one is cancelled on the Runtime, which stops at its next step and keeps the Model loaded.
- litevision starts the Runtime with `--weight-residency-ttl 600`, so after ten minutes without a Job it unloads its Model's weights itself; the Runtime keeps running.

This differs from ADR 0012, which rejected a Job queue because Jobs arrived from the client one at a time. That still holds for cloud Jobs, which never queue.

## Considered Options

- **A Runtime per process**: rejected because two sessions would load two Models into one GPU.
- **Let sd-server queue the Jobs**: rejected because, though it switches Models between the Jobs it has queued, it runs them in the order they arrive, so Jobs from sessions on different Models would each reload a Model instead of running together.
- **A queue inside one litevision process**: rejected because Jobs from other sessions would still collide on the Runtime.
- **Also reach an `sd-server` the User runs, at the Provider's base URL**: rejected because its address would sit in the configuration, unused, whenever litevision's own Runtime is installed, and a second Runtime on one GPU is what this decision avoids.
