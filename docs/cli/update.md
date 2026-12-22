# Updating

> `kubic update`: install the latest published Kubic over the one you run, and
> fetch the newest model lists. Back to the [command index](commands.md).

```sh
kubic update            # install the latest version, then fetch the model lists
kubic update --check    # only say whether a newer version is out
kubic update --models   # only fetch the model lists
```

`kubic update` asks npm for the latest published version. When it is newer than
the running one, npm installs it in the same place, and Kubic prints both
versions and a link to the release notes. It never installs an older version:
on a pre-release it says so and changes nothing. A session that is open keeps
the version it started with until you start it again.

| Flag | Meaning |
| --- | --- |
| `--check` | Say whether a newer version is out and what installs it. Nothing changes. Exits 0 either way. |
| `--models` | Fetch the [model lists](#model-lists) and leave Kubic as it is. Exits 1 when a list could not be fetched. |

npm does the work, with your npm settings: a registry mirror, a proxy and npm's
own integrity checks apply as they did for `npm install -g kubic`. A project's
`.npmrc` is not read. Kubic only asks when you run this command: nothing checks
for updates in the background.

## Model lists

Each Kubic release has a built-in list of every provider's models, with their
prices and limits. Providers add models between releases, so `kubic update`
also fetches the newest list of each built-in provider that is ready to use
(the ones `kubic models` shows as usable) and names what is new:

```text
kubic 0.4.0 is the latest version
anthropic: 2 new models, claude-opus-5-6, claude-sonnet-5-6
no new models: groq
```

- The lists come from `pi.dev`, where [Pi](https://pi.dev), the library Kubic
  talks to providers with, publishes them. The request names the provider and
  the Pi version. It carries no key, and Kubic makes it only when you run
  `kubic update`.
- They are stored in `~/.kubic/models/lists.json`. Delete the file to go back to
  the built-in lists. A Kubic with another Pi version, or with newer built-in
  lists, ignores it.
- A list adds models and corrects prices and limits. It cannot change where
  requests go, their headers, or which other model may answer: a model with an
  address or an API that its provider does not use is left out, and routing
  settings come only from the built-in list. Models for images and other work
  Kubic does not do are left out too.
- No model disappears, and the default model stays the same until a Kubic
  release changes it. To use a new one, choose it: `kubic run --model anthropic/claude-opus-5-6`, `/model` in the terminal
  UI, or `[model]` in the [configuration](configuration.md).
- Providers from your own `models.json` have the models you list there.

When Kubic itself was updated but a list could not be fetched, the command warns
and exits 0. Kubic then keeps the list it had.

## When it cannot update

Kubic updates an install made with `npm install -g kubic`. For any other it
prints the command that does it, and exits 1:

| Install | Update it with |
| --- | --- |
| pnpm | `pnpm add -g kubic@latest` |
| bun | `bun add -g kubic@latest` |
| yarn | `yarn global add kubic@latest` |
| volta | `volta install kubic@latest` |
| A project's own dependency | `npm install kubic@latest`, in that project |
| A checkout of the repository | `git pull && npm ci && npm run build` |

When npm fails, Kubic prints npm's own message and exits 1; the version you had
stays installed. The usual causes:

- **`EACCES`, or a cache with files owned by root.** An earlier `sudo npm
  install` left files you may not change. npm's message names the folder: give
  it back to yourself with `sudo chown -R "$(whoami)" <folder>`. Do not run
  Kubic with `sudo`.
- **`EBADENGINE`.** The new version needs a newer Node.js: update Node first.
- **No connection.** npm could not reach the registry.

## See also

- [Models and providers](models.md): `kubic models` and `models.json`.
- [Support policy](../support-policy.md): which versions get fixes.
- [Release trust](../release-trust.md): how to verify a release.
