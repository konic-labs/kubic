# Updating

> `kubic update`: install the latest published Kubic over the one you run.
> Back to the [command index](commands.md).

```sh
kubic update           # install the latest version
kubic update --check   # only say whether one is out
```

`kubic update` asks npm for the latest published version. When it is newer than
the running one, npm installs it in the same place, and Kubic prints both
versions and a link to the release notes. It never installs an older version:
on a pre-release it says so and changes nothing. A session that is open keeps
the version it started with until you start it again.

| Flag | Meaning |
| --- | --- |
| `--check` | Say whether a newer version is out and what installs it. Nothing changes. Exits 0 either way. |

npm does the work, with your npm settings: a registry mirror, a proxy and npm's
own integrity checks apply as they did for `npm install -g kubic`. A project's
`.npmrc` is not read. Kubic only asks when you run this command: nothing checks
for updates in the background.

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

- [Support policy](../support-policy.md): which versions get fixes.
- [Release trust](../release-trust.md): how to verify a release.
