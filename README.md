# Pi Benchmark Webtool

Run Pi coding benchmarks locally with Docker Compose and an [OpenRouter API key](https://openrouter.ai/settings/keys).

## Start the app

1. Start Docker. In the project folder, copy `.env.example` to `.env` unless it already exists.
2. Set `OPENROUTER_API_KEY` in `.env`. Keep this file private.
3. From the project folder, run

   ```sh
   docker compose up --build --wait
   ```

Open [Pi Benchmark](http://127.0.0.1:4317).

## Run your first benchmark

Provider calls may cost money. Failed executions retry once. Only use trusted tasks and extensions. Pi can run commands and access credentials.

1. **Task sets → New task set → Choose tasks** — Name the set, search for `Two Sum`, click **Add** next to problem #1, then **Create task set**.
2. **Groups → New group** — Name the group, choose an OpenRouter model, keep **Plain Pi** and click **Save group**.
3. **New run** — Select your set and group. Set **Iterations per task** to `1` and check that **Planned executions** shows `1`.
4. Click **Start run**. When it finishes, click **View result**.

Stop the app with `docker compose stop`. Results stay in `data/app`.
