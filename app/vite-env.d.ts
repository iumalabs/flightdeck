// Injected by vite.config.ts's `define` at build time from the root VERSION file — see that
// file's comment for why (issues/25).
declare const __APP_VERSION__: string;

// Injected the same way from the root CHANGELOG.md (issue #268), see app/lib/changelog.ts.
declare const __RELEASE_NOTES__: import("./lib/changelog.ts").ReleaseNote[];
