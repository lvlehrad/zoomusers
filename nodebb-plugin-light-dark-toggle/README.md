# Light / Dark Toggle

Built for NodeBB 4.17.4, Harmony 3.3.18 and MongoDB. Compose mounts the plugin read-only into NodeBB. Keep the site skin at Default and leave the ACP setting to disable user skins **unchecked**, so NodeBB resolves saved preferences before the plugin hides the controls.

## Installing on another instance

Back up MongoDB before activation. In the directory containing docker-compose.yml run

```sh
docker compose up -d --no-deps nodebb
docker compose exec nodebb ./nodebb activate nodebb-plugin-light-dark-toggle
docker compose exec nodebb ./nodebb build js
docker compose restart nodebb
```

The first primary worker to load the plugin migrates explicit user skins in MongoDB. Cyborg, Darkly, Quartz, Slate, Solar, Superhero and Vapor map to Darkly. Other removed values map to Default (NodeBB stores this as `noskin`). Blank or missing choices remain unset. The migration checks the original value before writing, and records completion in `light-dark-toggle:migration:v1`. Read and save hooks continue to normalize removed values.

Guests follow their browser color preference until they choose a mode. The `forum-mode` first-party cookie remembers that choice for one year. Signed-in users use NodeBB account settings independently of this cookie. The original stylesheets remain installed.

## Tests

From this directory run `node --test`. With Playwright and Chrome installed, run `node smoke.cjs` to test light and dark guests on the local forum at port 4567.

## Disable

Run `docker compose exec nodebb ./nodebb reset -p nodebb-plugin-light-dark-toggle`, rebuild JS and restart as above. Disabling restores the original selector. Converted preferences remain in place. Recover original skin values from your backup if needed.
