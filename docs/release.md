# Releasing the SDKs

Nothing is published yet. Both SDKs build and pass their package checks; these are the steps to run once the public
name is chosen.

## The names live in two lines

- **TypeScript:** `"name"` in `packages/sdk/package.json` (now `@agenttrail/sdk`). A scoped name needs the npm
  organisation (here `agenttrail`) to exist under your account first.
- **Python:** `name` in `packages/sdk-python/pyproject.toml` (now `agenttrail`). The import name stays `agenttrail`
  unless you also rename the `src/agenttrail` folder.

Design partners install the two built files by name, as the public quickstart (`apps/site/quickstart.html`) shows:
`agenttrail-sdk-<version>.tgz` (`npm pack ./packages/sdk/dist`) and `agenttrail-<version>-py3-none-any.whl`
(`uv build`). A rename changes those file names, so it also means updating that page; CI checks both names.

The collector imports the TypeScript SDK by its package name (`@agenttrail/sdk` in `apps/collector`), so a TS rename
also changes that import and the collector's dependency line.

Versions: `"version"` in `packages/sdk/package.json`, and `__version__` in
`packages/sdk-python/src/agenttrail/__init__.py` (the pyproject reads it from there).

## TypeScript (npm)

Inside this repository the workspace imports `packages/sdk/src` directly, so tests, the collector and the Docker image
need no build. `npm run build` writes the publishable package to `packages/sdk/dist/`: compiled ESM, `.d.ts` files,
README, LICENSE and a `package.json` made from the source one (exports, types, engines, repository). The source
`package.json` is marked private, so publishing from the wrong folder fails.

```sh
npm ci
npm test
npm run pack:check -w packages/sdk          # builds dist/ and lists the tarball: 11 files, all from dist/
npm login
npm publish ./packages/sdk/dist --access public
```

## Python (PyPI)

```sh
cd packages/sdk-python
rm -rf dist
uv build                                     # or: .venv/Scripts/python.exe -m build
uvx twine check --strict dist/*
uvx twine upload dist/*                      # user __token__, password = a PyPI API token
```

On this laptop Windows Application Control blocks the compiled module `twine check` loads, so run that one step in
a container instead:

```sh
docker run --rm -v "$PWD/dist:/dist:ro" python:3.12-slim \
  sh -c "pip install -q twine && twine check --strict /dist/*"
```

To try the upload first, use TestPyPI: `uvx twine upload --repository testpypi dist/*`, then
`pip install -i https://test.pypi.org/simple/ agenttrail`.

## CI

`.github/workflows/ci.yml` runs on every push and pull request. It runs the JS tests on Node 24 and checks the npm
package contents. It runs the Python tests on 3.10 and 3.12, each with mcp 1.x and 2.x. It also builds the Python
package and runs `twine check`. It publishes nothing.
