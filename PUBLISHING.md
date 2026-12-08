# Publishing Pod Watch

The [Orca plugin directory](https://orca.dev/plugins) has no form and no review queue. It lists the
newest `vX.Y.Z` tag of a public GitHub repository that carries the `orca-plugin` topic, pinned to
that tag's commit and file hash. **Adding the topic and pushing a tag publishes.** Pushes without a
new tag change nothing in the listing.

Sources: [Add your plugin](https://orca.dev/plugins/add), and in
[stablyai/orca](https://github.com/stablyai/orca/tree/main/docs/reference):
`plugin-authoring.md`, `plugin-manifest.md` and `plugin-listing-policy.md` (read 2026-12-08).

Each step says whether it has been **run** for this repository or is **not verified**: taken from
the documents only.

## 1. Check the release

| Step | Command | Status |
|---|---|---|
| Tests | `npm test` | run |
| Built pages are current | `npm run build`, then `git status` shows no change | run |
| Orca's validator | `orca plugin validate .` | run; passes |
| The directory's own check | `pnpm validate:plugin path/to/pod-watch` from a checkout of stablyai/orca | not verified |

The manifest keeps `publisher`. Orca's manifest reference calls the field deprecated and says
`validate:plugin` warns about it, while the "Add your plugin" page and the listing policy ask for it
to be the repository owner (`kimnt93`). `orca plugin validate` printed no warning.

Also check by hand:

- The repository is public, not a fork and not archived, and has a `LICENSE` file.
- It holds no executables, native modules, archives or symlinks. Images are fine.
- `cover` is 16:10 and at least 800×500 (at most 1 MB). Up to 6 `screenshots`, each at least
  1280×800 (at most 1.5 MB). All have `alt` text.
- Every image shows demo data only (`node scripts/demo.js`). Never commit a screenshot of a real
  setup.
- Nothing is paid, obfuscated or tracking, and no name or logo suggests Orca or another company made
  it.

## 2. Set the version

For the first release the version is already `1.0.0`. For a later one, set the new number in
`orca-plugin.json` and `package.json`, then:

```sh
npm test && orca plugin validate .
git commit -am "chore: release X.Y.Z"
git push origin main
```

## 3. Tag it (publishes once the topic is set)

Not verified.

```sh
git tag -a vX.Y.Z -m vX.Y.Z
git push origin vX.Y.Z
```

The tag must point at the commit whose manifest says that version. Do not move or reuse a tag; make
a new version.

## 4. Add the topic (first release only)

Not verified.

```sh
gh repo edit kimnt93/pod-watch --add-topic orca-plugin
```

## 5. Check the listing

Not verified. Open <https://orca.dev/plugins/kimnt93/pod-watch>. The documents say listing usually
takes under an hour, and that the page says what to fix if the plugin is left out. Expect the labels
"Community · unreviewed" and "Full access".

`orca plugin release-entry .` prints the version, commit, content hash and access that a release
of the current commit carries (run). It is only needed for a self-hosted plugin catalog.

## 6. Release an update

Not verified. Repeat steps 1 to 3 with a higher version, then check the listing.

What users see, according to the documents:

- `orca plugin update kimnt93.pod-watch` moves an install from a version tag to the newest tag.
- An update from the same repository that asks for nothing new installs without a new approval,
  **code changes included**: it runs with the full access the user already granted. Adding a
  capability, panel, command or event, or raising the execution level, makes Orca ask again.

## Withdrawing a release

The documents read here do not say how an author withdraws a release. Removing the `orca-plugin`
topic is an assumption that has not been verified. They do say that a harmful plugin can be reported
with **Report this plugin** on its page, which removes it and can disable installed copies.
