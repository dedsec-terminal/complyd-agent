# complyd agent

Join a live dependency-compliance fleet with one command. No install, no signup.

```bash
# inside any folder that contains your projects (Node 18+)
npx github:dedsec-terminal/complyd-agent join community
```

What happens:

1. The agent finds lockfiles and manifests under the current folder: `package-lock.json`, `package.json`, `requirements.txt`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `pyproject.toml`, `go.mod`, `pom.xml`.
2. It uploads **only** package names and versions, the project folder name, and a one-way hash of the folder path.
3. The dashboard matches them against OSV, CISA KEV and EPSS. It maps every finding to NIST 800-53, FedRAMP, SOC 2 and ISO 27001 controls and gives each one a remediation deadline.

Your own private fleet: create one at https://complyd-ded.vercel.app/dashboard/new, then run the join command it gives you:

```bash
npx github:dedsec-terminal/complyd-agent join <fleet-id> --code <join-code>
```

## Commands

```
complyd join <fleet> [--code CODE] [--path DIR] [--label NAME] [--watch]
complyd sync [--watch]       re-scan and upload with the saved config
complyd status | leave
complyd scan [DIR] [--policy fedramp-legacy|soc2|strict] [--json out.json]
                             offline scan + policy gate for CI (no upload)
                             exit 0 pass, 1 gate failed, 2 scan incomplete
```

Install globally instead of `npx`: `npm install -g github:dedsec-terminal/complyd-agent`, then run `complyd join community`.

## Privacy and safety

- Read-only. It never modifies files and never runs commands it receives from the server (there are none).
- No full paths, no file contents, no environment variables. On the community fleet hostnames are never stored; you get a random label unless you pass `--label`.
- Credentials are saved to `~/.complyd/config.json` (`%APPDATA%\complyd` on Windows) with owner-only permissions. Tokens are only ever sent over HTTPS.
- A single file with zero dependencies (`complyd.mjs`), bundled from the [complyd](https://github.com/dedsec-terminal/complyd) source. Its SHA-256 is in `SHA256SUMS`.

MIT licensed.
